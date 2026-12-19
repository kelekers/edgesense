"""CLI multi-stream empirical benchmark runner for EdgeSense-Bench Phase 1."""

from __future__ import annotations

import argparse
import csv
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import numpy as np

from backend.app.api.bench_manager import _resolve_device_name
from backend.app.engine.audio_detector import AudioDetectionResult, AudioMode, create_audio_detector
from backend.app.engine.bandwidth import BandwidthTracker
from backend.app.engine.export_yolo import YoloOnnxDetector, export_yolov8n_onnx
from backend.app.engine.fusion import CrossModalFusionEngine, FusionConfig
from backend.app.engine.synthetic_testbed import (
    SyntheticMultiStreamTestbed,
    decode_video_frame,
    detect_roi_hazard_intrusion,
)
from backend.app.schemas.telemetry import (
    BenchmarkRunSummary,
    EmpiricalBenchmarkReport,
    StageLatencyMs,
    StreamStateDurations,
)


DEFAULT_BENCHMARK_DURATION_SEC: float = 32.0
DEFAULT_WARMUP_ITERATIONS: int = 25


def run_single_config(
    num_streams: int,
    duration_sec: float = DEFAULT_BENCHMARK_DURATION_SEC,
    detector: YoloOnnxDetector | None = None,
    precision: Literal["fp32", "fp16"] = "fp16",
    audio_mode: AudioMode = "dsp",
    seed: int = 42,
    warmup_iterations: int = DEFAULT_WARMUP_ITERATIONS,
) -> BenchmarkRunSummary:
    """Execute one real wall-clock multi-stream benchmark run after unmeasured warmup."""
    if detector is None:
        raise ValueError("detector instance is required")
    testbed = SyntheticMultiStreamTestbed(num_streams=num_streams, seed=seed)
    audio_detectors = [create_audio_detector(audio_mode) for _ in range(num_streams)]
    fusion_engines = [
        CrossModalFusionEngine(stream.stream_id, config=FusionConfig())
        for stream in testbed.streams
    ]
    bandwidth = BandwidthTracker(num_streams=num_streams)

    audio_step_sec = 0.1
    next_audio_t = [0.0 for _ in range(num_streams)]
    next_vision_t = [0.0 for _ in range(num_streams)]
    scheduled_period = [1.0 / eng.target_vision_fps for eng in fusion_engines]
    frame_indices = [0 for _ in range(num_streams)]
    last_audio: list[AudioDetectionResult | None] = [None for _ in range(num_streams)]

    decode_times: list[float] = []
    preprocess_times: list[float] = []
    infer_times: list[float] = []
    fusion_times: list[float] = []
    total_times: list[float] = []

    frames_processed = 0
    overdue_frames = 0
    audio_chunks_processed = 0
    events_emitted = 0
    alert_events = 0
    keyframes_sent = 0
    keyframe_bytes_sent = 0

    # Execute unmeasured warmup iterations so GPU clocks & CUDA Graphs stabilize before timing
    if warmup_iterations > 0:
        detector.warmup(iterations=warmup_iterations)

    start_ns = time.perf_counter_ns()
    deadline_ns = start_ns + int(duration_sec * 1e9)
    stream_state: list[str] = [eng.state for eng in fusion_engines]
    stream_state_since_ns: list[int] = [start_ns for _ in range(num_streams)]
    stream_normal_ns: list[int] = [0 for _ in range(num_streams)]
    stream_alert_ns: list[int] = [0 for _ in range(num_streams)]

    def _record_state_transition(idx: int, new_state: str, at_ns: int) -> None:
        delta_ns = max(0, at_ns - stream_state_since_ns[idx])
        if stream_state[idx] == "ALERT":
            stream_alert_ns[idx] += delta_ns
        else:
            stream_normal_ns[idx] += delta_ns
        stream_state[idx] = new_state
        stream_state_since_ns[idx] = at_ns

    while True:
        now_ns = time.perf_counter_ns()
        if now_ns >= deadline_ns:
            break
        elapsed = (now_ns - start_ns) / 1e9
        did_work = False

        for idx, stream in enumerate(testbed.streams):
            if elapsed >= next_audio_t[idx]:
                did_work = True
                chunk = stream.get_audio_chunk(elapsed, duration_sec=audio_step_sec)
                audio_res = audio_detectors[idx].analyze(
                    chunk.samples_f32, sample_rate=chunk.sample_rate
                )
                last_audio[idx] = audio_res
                audio_chunks_processed += 1
                next_audio_t[idx] = max(
                    next_audio_t[idx] + audio_step_sec, elapsed + 0.01
                )

                # Immediate cross-modal wake-up on audio anomaly while in NORMAL
                if audio_res.is_anomaly and fusion_engines[idx].state == "NORMAL":
                    fout = fusion_engines[idx].step(
                        timestamp_ns=time.time_ns(),
                        audio_result=audio_res,
                        detections=[],
                    )
                    _record_state_transition(idx, fout.event.fusion_state, time.perf_counter_ns())
                    kf_bytes = len(fout.keyframe_jpeg_bytes) if fout.keyframe_jpeg_bytes else 0
                    if kf_bytes > 0:
                        keyframes_sent += 1
                        keyframe_bytes_sent += kf_bytes
                    bandwidth.record_payload(
                        json_bytes=len(fout.json_bytes),
                        keyframe_bytes=kf_bytes,
                    )
                    events_emitted += 1
                    if fout.event.fusion_state == "ALERT":
                        alert_events += 1
                    next_vision_t[idx] = min(next_vision_t[idx], elapsed)
                    scheduled_period[idx] = 1.0 / fout.target_vision_fps

            if elapsed >= next_vision_t[idx]:
                did_work = True
                actual_start_t = (time.perf_counter_ns() - start_ns) / 1e9
                if (actual_start_t - next_vision_t[idx]) > scheduled_period[idx]:
                    overdue_frames += 1

                if last_audio[idx] is None:
                    chunk = stream.get_audio_chunk(elapsed, duration_sec=audio_step_sec)
                    last_audio[idx] = audio_detectors[idx].analyze(
                        chunk.samples_f32, sample_rate=chunk.sample_rate
                    )
                    audio_chunks_processed += 1

                encoded = stream.get_encoded_video_frame(elapsed, frame_indices[idx])
                frame_bgr, decode_ms = decode_video_frame(encoded)
                yolo_res = detector.infer(frame_bgr)

                t_roi = time.perf_counter_ns()
                roi_hazard, _, roi_bbox = detect_roi_hazard_intrusion(frame_bgr)
                roi_ms = (time.perf_counter_ns() - t_roi) / 1e6

                fout = fusion_engines[idx].step(
                    timestamp_ns=time.time_ns(),
                    audio_result=last_audio[idx],
                    detections=yolo_res.detections,
                    roi_hazard_detected=roi_hazard,
                    roi_hazard_bbox=roi_bbox,
                    frame_bgr=frame_bgr,
                )
                _record_state_transition(idx, fout.event.fusion_state, time.perf_counter_ns())
                stage_fusion_ms = fout.fusion_ms + roi_ms
                kf_bytes = len(fout.keyframe_jpeg_bytes) if fout.keyframe_jpeg_bytes else 0
                if kf_bytes > 0:
                    keyframes_sent += 1
                    keyframe_bytes_sent += kf_bytes
                bandwidth.record_payload(
                    json_bytes=len(fout.json_bytes),
                    keyframe_bytes=kf_bytes,
                )

                decode_times.append(decode_ms)
                preprocess_times.append(yolo_res.preprocess_ms)
                infer_times.append(yolo_res.infer_ms)
                fusion_times.append(stage_fusion_ms)
                total_times.append(
                    decode_ms + yolo_res.preprocess_ms + yolo_res.infer_ms + stage_fusion_ms
                )

                frame_indices[idx] += 1
                frames_processed += 1
                events_emitted += 1
                if fout.event.fusion_state == "ALERT":
                    alert_events += 1

                now_after = (time.perf_counter_ns() - start_ns) / 1e9
                period_sec = 1.0 / fout.target_vision_fps
                next_vision_t[idx] = now_after + period_sec
                scheduled_period[idx] = period_sec

        if not did_work:
            next_due = min(min(next_audio_t), min(next_vision_t))
            sleep_sec = max(0.0, min(next_due - elapsed, 0.005))
            if sleep_sec > 0.0:
                time.sleep(sleep_sec)

    end_ns = time.perf_counter_ns()
    actual_duration = max((end_ns - start_ns) / 1e9, 1e-6)
    for idx in range(num_streams):
        _record_state_transition(idx, stream_state[idx], end_ns)

    mean_latency = StageLatencyMs(
        decode_ms=round(float(np.mean(decode_times)) if decode_times else 0.0, 3),
        preprocess_ms=round(float(np.mean(preprocess_times)) if preprocess_times else 0.0, 3),
        infer_ms=round(float(np.mean(infer_times)) if infer_times else 0.0, 3),
        fusion_ms=round(float(np.mean(fusion_times)) if fusion_times else 0.0, 3),
    )
    p50_total = round(float(np.percentile(total_times, 50)) if total_times else 0.0, 3)
    p95_total = round(float(np.percentile(total_times, 95)) if total_times else 0.0, 3)
    p99_total = round(float(np.percentile(total_times, 99)) if total_times else 0.0, 3)
    alert_share = round(alert_events / events_emitted, 4) if events_emitted > 0 else 0.0
    stream_state_seconds = {
        stream.stream_id: StreamStateDurations(
            normal_sec=round(stream_normal_ns[idx] / 1e9, 3),
            alert_sec=round(stream_alert_ns[idx] / 1e9, 3),
        )
        for idx, stream in enumerate(testbed.streams)
    }
    total_fps = frames_processed / actual_duration
    bw_metrics = bandwidth.compute_metrics(window_sec=actual_duration)

    return BenchmarkRunSummary(
        num_streams=num_streams,
        duration_sec=round(actual_duration, 3),
        model_path=str(detector.model_path.name),
        model_precision=precision,
        execution_provider=detector.active_provider,
        audio_mode=audio_mode,
        frames_processed=frames_processed,
        audio_chunks_processed=audio_chunks_processed,
        events_emitted=events_emitted,
        alert_events=alert_events,
        alert_event_share=alert_share,
        achieved_total_fps=round(total_fps, 2),
        achieved_per_stream_fps=round(total_fps / num_streams, 2),
        mean_latency_ms=mean_latency,
        p50_total_latency_ms=p50_total,
        p95_total_latency_ms=p95_total,
        p99_total_latency_ms=p99_total,
        overdue_frames=overdue_frames,
        stream_state_seconds=stream_state_seconds,
        keyframes_sent=keyframes_sent,
        keyframe_bytes_sent=keyframe_bytes_sent,
        bandwidth=bw_metrics,
    )


def save_results(report: EmpiricalBenchmarkReport, output_dir: Path) -> tuple[Path, Path]:
    """Persist benchmark report to timestamped + latest JSON and CSV files."""
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    json_path = output_dir / f"bench_{stamp}.json"
    csv_path = output_dir / f"bench_{stamp}.csv"

    json_text = report.model_dump_json(indent=2)
    json_path.write_text(json_text, encoding="utf-8")
    (output_dir / "latest.json").write_text(json_text, encoding="utf-8")

    fieldnames = [
        "measurement_source",
        "num_streams",
        "duration_sec",
        "model_precision",
        "execution_provider",
        "frames_processed",
        "events_emitted",
        "alert_events",
        "alert_event_share",
        "achieved_total_fps",
        "achieved_per_stream_fps",
        "decode_ms",
        "preprocess_ms",
        "infer_ms",
        "fusion_ms",
        "total_ms",
        "p50_total_latency_ms",
        "p95_total_latency_ms",
        "p99_total_latency_ms",
        "overdue_frames",
        "keyframes_sent",
        "keyframe_bytes_sent",
        "stream_state_seconds",
        "raw_video_bps",
        "encoded_h264_est_bps",
        "raw_audio_bps",
        "filtered_edge_bps",
        "reduction_pct",
        "h264_reduction_pct",
    ]
    rows = [
        {
            "measurement_source": r.measurement_source,
            "num_streams": r.num_streams,
            "duration_sec": r.duration_sec,
            "model_precision": r.model_precision,
            "execution_provider": r.execution_provider,
            "frames_processed": r.frames_processed,
            "events_emitted": r.events_emitted,
            "alert_events": r.alert_events,
            "alert_event_share": r.alert_event_share,
            "achieved_total_fps": r.achieved_total_fps,
            "achieved_per_stream_fps": r.achieved_per_stream_fps,
            "decode_ms": r.mean_latency_ms.decode_ms,
            "preprocess_ms": r.mean_latency_ms.preprocess_ms,
            "infer_ms": r.mean_latency_ms.infer_ms,
            "fusion_ms": r.mean_latency_ms.fusion_ms,
            "total_ms": round(r.mean_latency_ms.total_ms, 3),
            "p50_total_latency_ms": r.p50_total_latency_ms,
            "p95_total_latency_ms": r.p95_total_latency_ms,
            "p99_total_latency_ms": r.p99_total_latency_ms,
            "overdue_frames": r.overdue_frames,
            "keyframes_sent": r.keyframes_sent,
            "keyframe_bytes_sent": r.keyframe_bytes_sent,
            "stream_state_seconds": json.dumps(
                {k: v.model_dump() for k, v in r.stream_state_seconds.items()},
                separators=(",", ":"),
            ),
            "raw_video_bps": r.bandwidth.raw_video_bps,
            "encoded_h264_est_bps": r.bandwidth.encoded_h264_est_bps,
            "raw_audio_bps": r.bandwidth.raw_audio_bps,
            "filtered_edge_bps": r.bandwidth.filtered_edge_bps,
            "reduction_pct": r.bandwidth.reduction_pct,
            "h264_reduction_pct": r.bandwidth.h264_reduction_pct,
        }
        for r in report.runs
    ]

    for target in (csv_path, output_dir / "latest.csv"):
        with target.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)

    return json_path, csv_path


def print_summary_table(report: EmpiricalBenchmarkReport) -> None:
    """Print an aligned industrial telemetry table to stdout."""
    print(
        f"\nEdgeSense-Bench Empirical Local Profiler | "
        f"Provider: {report.execution_provider} | CPU: {report.host_cpu}"
    )
    header = (
        f"{'Streams':>7} | {'Frames':>6} | {'Tot FPS':>7} | {'FPS/Str':>7} | "
        f"{'Dec ms':>6} | {'Pre ms':>6} | {'Inf ms':>6} | {'Fus ms':>6} | "
        f"{'P95 ms':>6} | {'Alerts':>6} | {'Edge kbps':>9} | {'Raw Red%':>8} | {'H264 Red%':>9}"
    )
    sep = "-" * len(header)
    print(sep)
    print(header)
    print(sep)
    for r in report.runs:
        lat = r.mean_latency_ms
        bw = r.bandwidth
        print(
            f"{r.num_streams:>7d} | {r.frames_processed:>6d} | "
            f"{r.achieved_total_fps:>7.2f} | {r.achieved_per_stream_fps:>7.2f} | "
            f"{lat.decode_ms:>6.2f} | {lat.preprocess_ms:>6.2f} | "
            f"{lat.infer_ms:>6.2f} | {lat.fusion_ms:>6.2f} | "
            f"{r.p95_total_latency_ms:>6.2f} | {r.alert_events:>6d} | "
            f"{bw.filtered_edge_bps / 1000.0:>9.1f} | "
            f"{bw.reduction_pct:>7.3f}% | {bw.h264_reduction_pct:>8.2f}%"
        )
    print(sep)

    ext_header = (
        f"{'Streams':>7} | {'P50 ms':>7} | {'P95 ms':>7} | {'P99 ms':>7} | "
        f"{'Overdue':>7} | {'Alert%':>7} | {'KF Cnt':>6} | {'KF Bytes':>9} | "
        f"{'Per-Stream NORMAL / ALERT (s)'}"
    )
    ext_sep = "-" * max(len(ext_header), 118)
    print("\nExtended Telemetry Summary (Percentiles, Scheduling, States & Keyframes)")
    print(ext_sep)
    print(ext_header)
    print(ext_sep)
    for r in report.runs:
        p50 = r.p50_total_latency_ms or 0.0
        p99 = r.p99_total_latency_ms or 0.0
        share_pct = (r.alert_event_share or 0.0) * 100.0
        state_str = ", ".join(
            f"{sid}:{dur.normal_sec:.2f}s/{dur.alert_sec:.2f}s"
            for sid, dur in r.stream_state_seconds.items()
        )
        print(
            f"{r.num_streams:>7d} | {p50:>7.2f} | {r.p95_total_latency_ms:>7.2f} | "
            f"{p99:>7.2f} | {r.overdue_frames:>7d} | {share_pct:>6.2f}% | "
            f"{r.keyframes_sent:>6d} | {r.keyframe_bytes_sent:>9d} | {state_str}"
        )
    print(ext_sep)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Run EdgeSense-Bench empirical multi-stream CLI benchmark."
    )
    parser.add_argument(
        "--streams",
        nargs="+",
        type=int,
        default=[1, 2, 3, 4],
        help="Stream counts to benchmark (each in 1..4).",
    )
    parser.add_argument(
        "--duration",
        type=float,
        default=DEFAULT_BENCHMARK_DURATION_SEC,
        help="Duration in wall-clock seconds per stream configuration (default 32.0s full cycle).",
    )
    parser.add_argument(
        "--warmup-iters",
        type=int,
        default=DEFAULT_WARMUP_ITERATIONS,
        help="Unmeasured inference warmup iterations before each timed benchmark window.",
    )
    parser.add_argument(
        "--precision",
        choices=["fp32", "fp16"],
        default="fp16",
        help="YOLOv8n ONNX precision (fp16 recommended for CUDA Tensor Cores).",
    )
    parser.add_argument(
        "--audio-mode",
        choices=["dsp", "autoencoder"],
        default="dsp",
        help="Audio anomaly detector mode.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=REPO_ROOT / "benchmarks" / "results",
        help="Directory for JSON/CSV benchmark results.",
    )
    args = parser.parse_args()

    export_res = export_yolov8n_onnx(export_fp16=(args.precision == "fp16"))
    model_path = (
        export_res.fp16_path
        if args.precision == "fp16" and export_res.fp16_path is not None
        else export_res.fp32_path
    )
    effective_precision: Literal["fp32", "fp16"] = (
        "fp16" if model_path == export_res.fp16_path else "fp32"
    )

    detector = YoloOnnxDetector(model_path=model_path)
    runs = [
        run_single_config(
            num_streams=n,
            duration_sec=args.duration,
            detector=detector,
            precision=effective_precision,
            audio_mode=args.audio_mode,
            warmup_iterations=args.warmup_iters,
        )
        for n in args.streams
    ]
    report = EmpiricalBenchmarkReport(
        created_at_utc=datetime.now(timezone.utc).isoformat(),
        host_cpu=_resolve_device_name(detector.active_provider, []),
        execution_provider=detector.active_provider,
        runs=runs,
    )
    print_summary_table(report)
    json_path, csv_path = save_results(report, args.output_dir)
    print(f"Saved JSON: {json_path}")
    print(f"Saved CSV : {csv_path}")


if __name__ == "__main__":
    main()
