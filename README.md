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

Continuous low-cost audio monitoring (16 kHz PCM DSP RMS / spectral flux / ZCR + adaptive Z-score) runs in parallel with low-rate vision sampling in `NORMAL` state. Any audio anomaly or vision hazard/ROI intrusion immediately transitions the stream to `ALERT`, elevating vision sampling from 3 FPS to 15 FPS for a configurable 3.0 s burst window and emitting ROS 2-compatible JSON (`1.0-ros2-compat`) plus alert-only JPEG keyframes.

```mermaid
flowchart LR
    V["Camera Streams (1-4x 640x640)"] --> DEC["OpenCV Decode + YOLOv8n ONNX + ROI Hazard"]
    A["Mic Streams (1-4x 16 kHz PCM)"] --> DSP["Audio Anomaly Detector (DSP Z-Score / AE)"]

    DEC --> FSM["Cross-Modal Fusion State Machine"]
    DSP --> FSM

    subgraph SM["Per-Stream Fusion States"]
        NORM["NORMAL (Vision 3 FPS, JSON-only)"]
        ALRT["ALERT (Vision 15 FPS, 3.0s Burst + Keyframe)"]
        NORM -->|"Audio spike OR Vision hazard"| ALRT
        ALRT -->|"Burst timer expires & clear"| NORM
    end

    FSM --> SM
    SM --> PAY["ROS2-Compat JSON Event (1.0-ros2-compat)"]
    SM -->|"ALERT only"| KF["Alert JPEG Keyframe"]

    PAY --> BW["Bandwidth Accounting & WS Telemetry (/ws/telemetry)"]
    KF --> BW
    PAY --> ACT["Robot Action Code (CONTINUE / REDUCE_SPEED / HOLD_TRAJECTORY)"]
```

## Empirical Local Benchmark Results

Measured with `benchmarks/scripts/run_cli_bench.py --streams 1 2 3 4 --duration 5` and saved to `benchmarks/results/bench_20261218_163715.json` (`latest.json` / `latest.csv`).

- **Execution Provider:** `CPUExecutionProvider` (automatic fallback from `CUDAExecutionProvider` on this host due to missing `cublasLt64_13.dll` for ONNX Runtime CUDA 13)
- **Host CPU:** `Intel64 Family 6 Model 186 Stepping 2, GenuineIntel`
- **Model:** `yolov8n_fp32.onnx` (640x640), **Audio Mode:** `dsp`, **Window:** 5.0 s per configuration

| Streams | Frames | Total FPS | FPS/Str | Decode (ms) | Pre (ms) | Infer (ms) | Fusion (ms) | P95 (ms) | Alerts | Edge (kbps) | Raw Red. (%) | H.264 Red. (%) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 37 | 7.35 | 7.35 | 3.52 | 7.14 | 46.77 | 1.07 | 85.69 | 36 | 394.4 | 99.866% | 77.54% |
| 2 | 79 | 15.80 | 7.90 | 2.47 | 3.83 | 38.95 | 1.01 | 67.85 | 77 | 791.2 | 99.866% | 77.47% |
| 3 | 97 | 19.25 | 6.42 | 2.19 | 3.49 | 40.68 | 1.05 | 78.54 | 95 | 1166.6 | 99.868% | 77.85% |
| 4 | 110 | 21.72 | 5.43 | 2.17 | 3.42 | 36.38 | 1.05 | 51.73 | 108 | 1531.2 | 99.870% | 78.20% |

**Bandwidth Accounting Basis:**
- **Raw baseline:** Uncompressed `640x640x3` RGB @ 30 FPS (`294.9 Mbps/stream`) + `16 kHz` 16-bit mono PCM (`256 kbps/stream`).
- **H.264 baseline:** Estimated `1.5 Mbps/stream` H.264 video + `256 kbps/stream` raw PCM (`1.756 Mbps/stream`).
- **Filtered edge output:** Measured UTF-8 ROS 2 JSON payload bytes + ALERT-only JPEG keyframe bytes divided by measured run duration (`394.4` to `1531.2 kbps` across 1–4 streams, achieving **99.87% reduction vs. raw** and **77.5%–78.2% reduction vs. H.264** even under heavy injected alert activity).

## Analytical Jetson Hardware Sizing Takeaway

Analytical Roofline sizing (`POST /api/jetson/estimate`) for a reference multi-modal workload (`1080p @ 15 FPS`, `4 cameras + 4 mics`, `YOLOv8n 8.7 GFLOPs`, `INT8`, `0.35` effective utilization, `dsp` audio):

| Jetson Module | NVDEC Max Pairs | Compute Max Pairs | Memory Max Pairs | Max Supported Pairs | Primary Bottleneck | HW NVENC | W / Stream | USD / Stream |
| :--- |---:|---:|---:|---:| :--- | :--- |---:|---:|
| **Jetson Orin Nano 8GB** (15 W) | 22 | 53 | 25 | **22** | `DECODE_BOUND` | **No** | 0.682 W | $13.59 |
| **Jetson Orin NX 16GB** (25 W) | 36 | 134 | 61 | **36** | `DECODE_BOUND` | Yes (12x) | 0.694 W | $16.64 |
| **Jetson AGX Orin 32GB** (40 W) | 44 | 268 | 135 | **44** | `DECODE_BOUND` | Yes (14x) | 0.909 W | $20.43 |
| **Jetson AGX Orin 64GB** (60 W) | 48 | 368 | 285 | **48** | `DECODE_BOUND` | Yes (16x) | 1.250 W | $33.31 |

**Key Architectural Findings:**
1. **Orin Nano Lacks Hardware NVENC:** Unlike Orin NX and AGX Orin, Jetson Orin Nano 8GB has **zero hardware NVENC video encoders**. Re-encoding or forwarding continuous video streams off an Orin Nano forces software H.264/H.265 encoding onto CPU cores, rapidly exhausting thermal and CPU headroom. Edge-side semantic filtering (JSON events + alert-only JPEG keyframes) is therefore an architectural requirement—not just a network optimization—for deploying Orin Nano at $13.59/stream.
2. **Decode Ceiling Precedes INT8 Compute on Lightweight Detectors:** For YOLOv8n-class models (`8.7 GFLOPs`) in INT8 TensorRT, all four Orin tiers hit the NVDEC hardware decode ceiling before Tensor Core compute or unified LPDDR5 RAM saturates. Heavier backbones or FP16 precision shift the regime to `COMPUTE_BOUND` or `MEMORY_BOUND`, which can be inspected interactively in Dashboard Tab 3.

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
.\.venv\Scripts\python.exe benchmarks\scripts\run_cli_bench.py --streams 1 2 3 4 --duration 5

# Run backend test suite
.\.venv\Scripts\pytest.exe -v

# Verify frontend TypeScript + Vite production build
cd frontend; npm run build
```
