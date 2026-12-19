# EdgeSense-Bench

**EdgeSense-Bench** is a multi-stream edge-AI telemetry benchmark and hardware-sizing workbench for real-time audio-visual anomaly detection. It profiles adaptive edge filtering (sending compact ROS 2-compatible JSON events and alert-only keyframes instead of continuous raw video/audio streams) and evaluates deployment sizing across NVIDIA Jetson Orin modules.

## Epistemic Separation (Empirical vs. Analytical)

EdgeSense-Bench enforces a strict code and API boundary between **measured local telemetry** and **deterministic hardware modeling**:

| Subsystem | Module Path | Epistemic Label | Source of Truth |
| :--- | :--- | :--- | :--- |
| **Empirical Local Profiler** | `backend/app/engine/` | `empirical_local` | Real `time.perf_counter_ns()` stage timings, real OpenCV JPEG decode/encode, real YOLOv8n ONNX Runtime inference, and exact UTF-8 byte counts on the local host. |
| **Analytical Jetson Roofline Estimator** | `backend/app/estimators/` | `ANALYTICAL_ROOFLINE_ESTIMATE` | Deterministic analytical model evaluating NVDEC decode, effective dense INT8/FP16 compute + LPDDR5 bandwidth Roofline (0.30–0.45 utilization), and unified RAM headroom from published NVIDIA Jetson Orin specifications. |

No numbers are synthesized or cross-contaminated between the two subsystems.

## Cross-Modal Fusion State Machine Architecture

Continuous low-cost audio monitoring (16 kHz PCM DSP RMS / spectral flux / ZCR + adaptive Z-score) runs in parallel with low-rate vision sampling in `NORMAL` state. Any audio anomaly, vision hazard/ROI intrusion, or sharpness-detected camera lens occlusion (`vision_trust < 0.30`) immediately transitions the stream to `ALERT`, elevating vision sampling from 3 FPS to 15 FPS for a configurable 0.5 s burst window (`alert_burst_sec = 0.5`) and emitting ROS 2-compatible JSON (`1.0-ros2-compat`, with `in_ram_pii_redacted` privacy boundary, `sensor_trust`, `uncertainty_score`, and `LOCAL_ONLY` / `ESCALATE_SERVER` gating) plus in-RAM PII-redacted alert JPEG keyframes.

```mermaid
flowchart LR
    V["Camera Streams (1-4x 640x640)"] --> DEC["OpenCV Decode + YOLOv8n ONNX + ROI Hazard"]
    A["Mic Streams (1-4x 16 kHz PCM)"] --> DSP["Audio Anomaly Detector (DSP Z-Score / AE)"]

    DEC --> FSM["Cross-Modal Fusion State Machine"]
    DSP --> FSM

    subgraph SM["Per-Stream Fusion States"]
        NORM["NORMAL (Vision 3 FPS, JSON-only)"]
        ALRT["ALERT (Vision 15 FPS, 0.5s Burst + Keyframe)"]
        NORM -->|"Audio spike OR Vision hazard OR Occlusion"| ALRT
        ALRT -->|"Burst timer expires & clear"| NORM
    end

    FSM --> SM
    SM --> PAY["ROS2-Compat JSON Event (1.0-ros2-compat)"]
    SM -->|"ESCALATE_SERVER only"| KF["PII-Redacted Alert JPEG Keyframe"]

    PAY --> BW["Bandwidth Accounting & WS Telemetry (/ws/telemetry)"]
    KF --> BW
    PAY --> ACT["Advisory Action Code (CONTINUE / REDUCE_SPEED / HOLD_TRAJECTORY)"]
```

## Empirical Local Benchmark Results

Measured with `benchmarks/scripts/run_cli_bench.py --streams 1 2 3 4 --duration 32 --precision fp16 --audio-mode dsp --warmup-iters 25` (`seed=42`) and saved to `benchmarks/results/bench_20261219_151511.json` (`latest.json` / `latest.csv`).

- **Execution Provider:** `CUDAExecutionProvider` (FP16 CUDA Graph + persistent IOBinding)
- **Host Accelerator:** `RTX 3050`
- **Model:** `yolov8n_fp16.onnx` (640x640), **Audio Mode:** `dsp`, **Warmup:** 25 unmeasured iterations, **Window:** 32.0 s per configuration

| Streams | Frames | Total FPS | FPS/Str | Decode (ms) | Pre (ms) | Infer (ms) | Fusion (ms) | P50 (ms) | P95 (ms) | P99 (ms) | Overdue | Alerts | Alert Share | KF Sent | KF Bytes | Edge (kbps) | Raw Red. (%) | H.264 Red. (%) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 162 | 5.06 | 5.06 | 1.74 | 1.06 | 19.31 | 0.98 | 15.94 | 56.75 | 63.68 | 0 | 99 | 60.74% | 13 | 561,967 | 163.6 | 99.945% | 90.68% |
| 2 | 290 | 9.06 | 4.53 | 1.69 | 1.06 | 23.34 | 0.87 | 27.37 | 51.91 | 62.37 | 0 | 157 | 53.77% | 21 | 914,092 | 269.0 | 99.954% | 92.34% |
| 3 | 442 | 13.81 | 4.60 | 1.74 | 1.10 | 16.45 | 0.92 | 17.84 | 30.86 | 33.25 | 0 | 236 | 53.03% | 32 | 1,380,676 | 406.2 | 99.954% | 92.29% |
| 4 | 598 | 18.69 | 4.67 | 1.57 | 1.02 | 12.86 | 0.84 | 12.42 | 29.17 | 30.55 | 0 | 317 | 52.66% | 43 | 1,856,381 | 546.0 | 99.954% | 92.23% |

**Per-Stream Fusion State Durations (`NORMAL` / `ALERT` over 32.0 s):**
- **1 stream:** `cam_01` 23.08 s / 8.92 s
- **2 streams:** `cam_01` 23.02 s / 8.98 s · `cam_02` 25.80 s / 6.20 s
- **3 streams:** `cam_01` 22.91 s / 9.09 s · `cam_02` 26.04 s / 5.96 s · `cam_03` 25.99 s / 6.01 s
- **4 streams:** `cam_01` 23.00 s / 9.01 s · `cam_02` 25.91 s / 6.09 s · `cam_03` 25.73 s / 6.28 s · `cam_04` 25.86 s / 6.14 s

**Bandwidth Accounting Basis:**
- **Raw baseline:** Uncompressed `640x640x3` RGB @ 30 FPS (`294.9 Mbps/stream`) + `16 kHz` 16-bit mono PCM (`256 kbps/stream`).
- **H.264 baseline:** Estimated `1.5 Mbps/stream` H.264 video + `256 kbps/stream` raw PCM (`1.756 Mbps/stream`).
- **Filtered edge output:** Measured UTF-8 ROS 2 JSON payload bytes + `ESCALATE_SERVER` PII-redacted JPEG keyframe bytes divided by measured run duration (`163.6` to `546.0 kbps` across 1–4 streams, achieving **99.945%–99.954% reduction vs. raw** and **90.68%–92.34% reduction vs. H.264** with `0` overdue frames).

## Analytical Jetson Hardware Sizing Takeaway

Analytical Roofline sizing (`POST /api/jetson/estimate`) in the default **`industrial_24_7`** deployment mode (fanless IP65 thermal/pipeline derating, 80% safe RAM ceiling, 3.2 GB OS + ROS 2 + DeepStream stack, ~0.45 GB/stream context, and no-NVENC / no-NVDLA contention penalties) for a reference multi-modal workload (`1080p @ 15 FPS`, `4 cameras + 4 mics`, `YOLOv8n 8.7 GFLOPs`, `INT8`, `0.35` effective utilization, `dsp` audio):

| Jetson Module | Decode Max | Compute Max | Memory Max | Max Pairs | Primary Bottleneck | HW NVENC / NVDLA | W / Stream | EUR / Stream | Status |
| :--- |---:|---:|---:|---:| :--- | :--- |---:|---:| :--- |
| **Jetson Orin Nano 8GB** (15 W) | 3 | 14 | 5 | **3** | `DECODE_BOUND` | No / 0 | 5.000 W | €223.00 | Prototype Only |
| **Jetson Orin NX 16GB** (25 W) | 12 | 65 | 19 | **12** | `DECODE_BOUND` | Yes (12x) / 2x | 2.083 W | €141.58 | **Recommended (24/7)** |
| **Jetson AGX Orin 32GB** (40 W) | 14 | 130 | 47 | **14** | `DECODE_BOUND` | Yes (14x) / 2x | 2.857 W | €214.21 | Fanless 24/7 |
| **Jetson AGX Orin 64GB** (60 W) | 16 | 179 | 102 | **16** | `DECODE_BOUND` | Yes (16x) / 2x | 3.750 W | €327.19 | Fanless 24/7 |

*(Un-derated module-level ceilings remain inspectable via `deployment_mode: "theoretical_roofline"` in `POST /api/jetson/estimate` and Dashboard Tab 3.)*

**Key Architectural Findings:**
1. **Orin NX 16GB Is the 24/7 Industrial Sweet Spot:** Under realistic fanless IP65 24/7 constraints, **Jetson Orin NX 16GB** (`€1,699` fanless industrial system reference, `2x NVDLA`, hardware NVDEC + NVENC) supports up to **12 camera+mic pairs** at **€141.58/stream** and **2.083 W/stream**, making it the recommended production tier for 4–12 camera SME workcells.
2. **Orin Nano Lacks Hardware NVENC and NVDLA:** Jetson Orin Nano 8GB has **zero hardware NVENC video encoders and zero NVDLA cores**, limiting it to **3 pairs** (`Prototype Only`, infeasible for a 4-camera 24/7 workcell). Re-encoding or forwarding continuous video streams off an Orin Nano forces software x264 encoding onto CPU cores, making edge-side semantic filtering (JSON events + alert-only JPEG keyframes) an architectural necessity rather than just a network optimization.
3. **Decode Ceiling Precedes INT8 Compute on Lightweight Detectors:** For YOLOv8n-class models (`8.7 GFLOPs`) in INT8 TensorRT, all four Orin tiers hit the derated NVDEC decode ceiling (`3 / 12 / 14 / 16`) before Tensor Core compute (`14 / 65 / 130 / 179`) or unified LPDDR5 RAM (`5 / 19 / 47 / 102`) saturates. Heavier backbones or FP16 precision shift the regime to `COMPUTE_BOUND` or `MEMORY_BOUND`, which can be inspected interactively in Dashboard Tab 3.

## Quickstart (Windows PowerShell)

### 1. Backend API (FastAPI + WebSocket Telemetry)

```powershell
# From repository root
.\.venv\Scripts\Activate.ps1
uvicorn backend.app.api.main:app --host 127.0.0.1 --port 8000 --reload
```

Key endpoints:
- `GET /api/health` — active ONNX Runtime execution provider and host device info
- `POST /api/bench/start` / `POST /api/bench/stop` / `GET /api/bench/status` — live empirical profiler control
- `GET /api/bench/results` — saved CLI runs and session live runs
- `GET /api/bench/export?format=md|csv|json` — downloadable benchmark report (Markdown, CSV, or JSON)
- `POST /api/jetson/estimate` — analytical NVIDIA Jetson Orin Roofline sizing solver
- `WS /ws/telemetry` — live JSON telemetry + throttled preview JPEG (`<= 5 FPS`, `<= 480px`)

### 2. Frontend Dashboard (React + TypeScript + Vite)

```powershell
# In a second PowerShell terminal
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` for the three-tab telemetry UI:
1. **Live Multi-Stream Bench** — start/stop 1–4 stream profiling, stage latency breakdown, fusion state machine, throttled preview, and live ROS 2 JSON payload inspector.
2. **Bandwidth & Scaling** — empirical throughput/latency scaling, Raw RGB vs. H.264 vs. Filtered Edge comparison, and one-click `MD` / `CSV` / `JSON` report export.
3. **Jetson Sizing Matrix** — interactive Roofline sliders across all four NVIDIA Jetson Orin tiers.

### 3. CLI Benchmark & Test Verification

```powershell
# Run 1-4 stream empirical benchmark (saves JSON + CSV to benchmarks/results/)
.\.venv\Scripts\python.exe benchmarks\scripts\run_cli_bench.py --streams 1 2 3 4 --duration 32 --precision fp16 --audio-mode dsp --warmup-iters 25

# Run backend test suite
.\.venv\Scripts\pytest.exe -v

# Verify frontend TypeScript + Vite production build
cd frontend; npm run build
```
