"""Live empirical multi-stream benchmark manager for FastAPI & WebSocket telemetry.

Strictly scoped to `backend.app.engine` (empirical local measurements).
Never imports or touches `backend.app.estimators`.
"""

from __future__ import annotations

import asyncio
import base64
import platform
import subprocess
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from uuid import uuid4

import cv2
import numpy as np
import onnxruntime as ort

from backend.app.engine.audio_detector import (
    AudioDetectionResult,
    AudioMode,
    create_audio_detector,
)
from backend.app.engine.bandwidth import BandwidthTracker
from backend.app.engine.export_yolo import (
    DEFAULT_MODELS_DIR,
    REPO_ROOT,
    YoloOnnxDetector,
    export_yolov8n_onnx,
)
from backend.app.engine.fusion import CrossModalFusionEngine, FusionConfig
from backend.app.engine.synthetic_testbed import (
    SAFETY_ZONE_XYXY,
    SyntheticMultiStreamTestbed,
    decode_video_frame,
    detect_roi_hazard_intrusion,
)
from backend.app.schemas.api import (
    BenchResultsResponse,
    BenchStartRequest,
    BenchStatusResponse,
    HealthResponse,
    PreviewFrameMessage,
    StreamLiveState,
    TelemetryMessage,
)
from backend.app.schemas.telemetry import (
    ActionCode,
    BandwidthMetrics,
    BenchmarkRunSummary,
    EmpiricalBenchmarkReport,
    FusionState,
    SemanticEventPayload,
    StageLatencyMs,
)

RESULTS_DIR = REPO_ROOT / "benchmarks" / "results"


@dataclass(eq=False)
class _Subscriber:
    loop: asyncio.AbstractEventLoop
    queue: asyncio.Queue[dict[str, object]]


def _detect_gpu_name() -> str | None:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
            stderr=subprocess.DEVNULL,
            timeout=1.5,
            text=True,
        )
        first = out.strip().splitlines()[0].strip() if out.strip() else ""
        return first or None
    except Exception:
        return None


def _resolve_device_name(active_provider: str, available_providers: list[str]) -> str:
    cpu_name = platform.processor() or platform.machine() or "Host CPU"
    if active_provider == "CUDAExecutionProvider":
        gpu = _detect_gpu_name()
        return f"CUDA / {gpu}" if gpu else "CUDA GPU"
    if "CUDAExecutionProvider" in available_providers:
        return f"CPU Fallback ({cpu_name})"
    return f"CPU ({cpu_name})"


def _encode_preview_jpeg(
    frame_bgr: np.ndarray,
    max_width: int,
    stream_id: str,
    fusion_state: FusionState,
    detections_boxes: list[tuple[str, float, tuple[float, float, float, float]]],
) -> tuple[str, int, int]:
    """Resize to <= max_width, annotate real detections/ROI, and JPEG-encode."""
    orig_h, orig_w = frame_bgr.shape[:2]
    target_w = min(orig_w, max_width)
    scale = target_w / float(orig_w)
    target_h = max(1, int(round(orig_h * scale)))

    canvas = (
        cv2.resize(frame_bgr, (target_w, target_h), interpolation=cv2.INTER_AREA)
        if target_w != orig_w
        else frame_bgr.copy()
    )

    sx1, sy1, sx2, sy2 = SAFETY_ZONE_XYXY
    roi_color = (38, 38, 220) if fusion_state == "ALERT" else (199, 132, 2)
    cv2.rectangle(
        canvas,
        (int(sx1 * scale), int(sy1 * scale)),
        (int(sx2 * scale), int(sy2 * scale)),
        roi_color,
        1,
    )

    for label, conf, (bx1, by1, bx2, by2) in detections_boxes:
        p1 = (int(bx1 * scale), int(by1 * scale))
        p2 = (int(bx2 * scale), int(by2 * scale))
        cv2.rectangle(canvas, p1, p2, (38, 38, 220), 2)
        cv2.putText(
            canvas,
            f"{label} {conf:.2f}",
            (p1[0], max(12, p1[1] - 4)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.42,
            (38, 38, 220),
            1,
            cv2.LINE_AA,
        )

    cv2.putText(
        canvas,
        f"{stream_id} [{fusion_state}]",
        (8, target_h - 10),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.48,
        (15, 23, 42),
        1,
        cv2.LINE_AA,
    )

    ok, buf = cv2.imencode(".jpg", canvas, [int(cv2.IMWRITE_JPEG_QUALITY), 72])
    if not ok:
        raise RuntimeError("Failed to encode throttled preview JPEG")
    b64 = base64.b64encode(buf.tobytes()).decode("ascii")
    return b64, target_w, target_h


class LiveBenchManager:
    """Thread-safe lifecycle manager for empirical multi-stream runs and WS fan-out."""

    def __init__(
        self,
        models_dir: Path = DEFAULT_MODELS_DIR,
        results_dir: Path = RESULTS_DIR,
    ) -> None:
        self.models_dir = models_dir
        self.results_dir = results_dir
        self._lock = threading.Lock()
        self._detectors: dict[Literal["fp32", "fp16"], YoloOnnxDetector] = {}
        self._available_providers: list[str] = list(ort.get_available_providers())
        self._probed_provider: str | None = None
        self._probed_device: str | None = None
        self._probed_model_path: str | None = None

        self._running = False
        self._stop_event = threading.Event()
        self._worker_thread: threading.Thread | None = None
        self._run_id: str | None = None
        self._active_config: BenchStartRequest | None = None
        self._started_ns: int = 0
        self._frames_processed: int = 0
        self._last_telemetry: TelemetryMessage | None = None
        self._last_summary: BenchmarkRunSummary | None = None
        self._live_runs: list[BenchmarkRunSummary] = []

        self._sub_lock = threading.Lock()
        self._subscribers: set[_Subscriber] = set()

    def _resolve_model_path(self, precision: Literal["fp32", "fp16"]) -> Path:
        preferred = self.models_dir / f"yolov8n_{precision}.onnx"
        if preferred.exists():
            return preferred
        fp32_fallback = self.models_dir / "yolov8n_fp32.onnx"
        if fp32_fallback.exists():
            return fp32_fallback
        res = export_yolov8n_onnx(models_dir=self.models_dir, export_fp16=(precision == "fp16"))
        if precision == "fp16" and res.fp16_path is not None:
            return res.fp16_path
        return res.fp32_path

    def _get_detector(self, precision: Literal["fp32", "fp16"]) -> YoloOnnxDetector:
        if precision in self._detectors:
            return self._detectors[precision]
        model_path = self._resolve_model_path(precision)
        detector = YoloOnnxDetector(model_path=model_path)
        self._detectors[precision] = detector
        self._probed_provider = detector.active_provider
        self._probed_device = _resolve_device_name(
            detector.active_provider, self._available_providers
        )
        self._probed_model_path = detector.model_path.name
        return detector

    def _ensure_provider_info(self) -> tuple[str, str, bool, str | None]:
        if self._probed_provider is not None and self._probed_device is not None:
            return (
                self._probed_provider,
                self._probed_device,
                bool(self._detectors),
                self._probed_model_path,
            )

        fp32_path = self.models_dir / "yolov8n_fp32.onnx"
        if fp32_path.exists():
            detector = self._get_detector("fp32")
            return (
                detector.active_provider,
                self._probed_device or _resolve_device_name(
                    detector.active_provider, self._available_providers
                ),
                True,
                detector.model_path.name,
            )

        fallback_provider = (
            "CUDAExecutionProvider"
            if "CUDAExecutionProvider" in self._available_providers
            else "CPUExecutionProvider"
        )
        self._probed_provider = fallback_provider
        self._probed_device = _resolve_device_name(
            fallback_provider, self._available_providers
        )
        return fallback_provider, self._probed_device, False, None

    def health(self) -> HealthResponse:
        with self._lock:
            provider, device_name, loaded, model_path = self._ensure_provider_info()
            return HealthResponse(
                execution_provider=provider,
                device_name=device_name,
                available_providers=self._available_providers,
                model_loaded=loaded,
                model_path=model_path,
                bench_running=self._running,
                active_num_streams=(
                    self._active_config.num_streams if self._running and self._active_config else None
                ),
            )

    def status(self) -> BenchStatusResponse:
        with self._lock:
            provider, device_name, _, _ = self._ensure_provider_info()
            elapsed = (
                (time.perf_counter_ns() - self._started_ns) / 1e9
                if self._running and self._started_ns > 0
                else 0.0
            )
            cfg = self._active_config
            return BenchStatusResponse(
                running=self._running,
                run_id=self._run_id,
                num_streams=cfg.num_streams if cfg else None,
                precision=cfg.precision if cfg else None,
                audio_mode=cfg.audio_mode if cfg else None,
                execution_provider=provider,
                device_name=device_name,
                elapsed_sec=round(elapsed, 3),
                frames_processed=self._frames_processed,
                last_summary=self._last_summary,
            )

    def start(self, config: BenchStartRequest) -> BenchStatusResponse:
        if self._running:
            self.stop()

        with self._lock:
            detector = self._get_detector(config.precision)
            self._stop_event.clear()
            self._running = True
            self._run_id = str(uuid4())
            self._active_config = config
            self._started_ns = time.perf_counter_ns()
            self._frames_processed = 0
            self._worker_thread = threading.Thread(
                target=self._run_loop,
                args=(self._run_id, config, detector),
                name=f"edgesense-bench-{self._run_id[:8]}",
                daemon=True,
            )
            self._worker_thread.start()
        return self.status()

    def stop(self) -> BenchStatusResponse:
        worker: threading.Thread | None = None
        with self._lock:
            if not self._running:
                return self._status_unlocked()
            self._stop_event.set()
            worker = self._worker_thread

        if worker is not None and worker.is_alive():
            worker.join(timeout=5.0)

        with self._lock:
            self._running = False
            self._worker_thread = None
            return self._status_unlocked()

    def _status_unlocked(self) -> BenchStatusResponse:
        provider, device_name, _, _ = self._ensure_provider_info()
        cfg = self._active_config
        return BenchStatusResponse(
            running=self._running,
            run_id=self._run_id,
            num_streams=cfg.num_streams if cfg else None,
            precision=cfg.precision if cfg else None,
            audio_mode=cfg.audio_mode if cfg else None,
            execution_provider=provider,
            device_name=device_name,
            elapsed_sec=0.0,
            frames_processed=self._frames_processed,
            last_summary=self._last_summary,
        )

    def get_results(self) -> BenchResultsResponse:
        available: list[str] = []
        latest_report: EmpiricalBenchmarkReport | None = None
        if self.results_dir.exists():
            json_files = sorted(
                (p for p in self.results_dir.glob("*.json") if p.is_file()),
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            available = [p.name for p in json_files]
            latest_path = self.results_dir / "latest.json"
            target = latest_path if latest_path.exists() else (json_files[0] if json_files else None)
            if target is not None:
                latest_report = EmpiricalBenchmarkReport.model_validate_json(
                    target.read_text(encoding="utf-8")
                )

        with self._lock:
            live_runs = list(self._live_runs)

        return BenchResultsResponse(
            latest_report=latest_report,
            live_runs=live_runs,
            available_files=available,
        )

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> _Subscriber:
        sub = _Subscriber(loop=loop, queue=asyncio.Queue(maxsize=24))
        with self._sub_lock:
            self._subscribers.add(sub)
        return sub

    def unsubscribe(self, sub: _Subscriber) -> None:
        with self._sub_lock:
            self._subscribers.discard(sub)

    def initial_snapshot(self) -> TelemetryMessage:
        with self._lock:
            if self._last_telemetry is not None:
                return self._last_telemetry
            provider, device_name, _, _ = self._ensure_provider_info()
            zero_lat = StageLatencyMs(decode_ms=0.0, preprocess_ms=0.0, infer_ms=0.0, fusion_ms=0.0)
            zero_bw = BandwidthMetrics(
                raw_video_bps=0.0,
                encoded_h264_est_bps=0.0,
                raw_audio_bps=0.0,
                filtered_edge_bps=0.0,
                reduction_pct=0.0,
                h264_reduction_pct=0.0,
                json_bytes_sent=0,
                keyframe_bytes_sent=0,
                window_sec=1.0,
            )
            return TelemetryMessage(
                running=self._running,
                run_id=self._run_id,
                timestamp_ns=time.time_ns(),
                elapsed_sec=0.0,
                num_streams=0,
                execution_provider=provider,
                device_name=device_name,
                achieved_total_fps=0.0,
                achieved_per_stream_fps=0.0,
                frames_processed=0,
                audio_chunks_processed=0,
                events_emitted=0,
                alert_events=0,
                overall_fusion_state="NORMAL",
                latest_latency_ms=zero_lat,
                mean_latency_ms=zero_lat,
                p95_total_latency_ms=0.0,
                bandwidth=zero_bw,
                streams=[],
                latest_event=None,
            )

    def _broadcast(self, payload: dict[str, object]) -> None:
        with self._sub_lock:
            subs = list(self._subscribers)
        for sub in subs:
            try:
                sub.loop.call_soon_threadsafe(self._enqueue_drop_oldest, sub.queue, payload)
            except RuntimeError:
                pass

    @staticmethod
    def _enqueue_drop_oldest(
        queue: asyncio.Queue[dict[str, object]], payload: dict[str, object]
    ) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(payload)
        except asyncio.QueueFull:
            pass

    def _run_loop(
        self,
        run_id: str,
        config: BenchStartRequest,
        detector: YoloOnnxDetector,
    ) -> None:
        num_streams = config.num_streams
        audio_mode: AudioMode = config.audio_mode
        testbed = SyntheticMultiStreamTestbed(num_streams=num_streams, seed=42)
        audio_detectors = [create_audio_detector(audio_mode) for _ in range(num_streams)]
        fusion_engines = [
            CrossModalFusionEngine(stream.stream_id, config=FusionConfig())
            for stream in testbed.streams
        ]
        bandwidth = BandwidthTracker(num_streams=num_streams)

        audio_step_sec = 0.1
        next_audio_t = [0.0 for _ in range(num_streams)]
        next_vision_t = [0.0 for _ in range(num_streams)]
        frame_indices = [0 for _ in range(num_streams)]
        stream_frames = [0 for _ in range(num_streams)]
        stream_alerts = [0 for _ in range(num_streams)]
        stream_actions: list[ActionCode] = ["CONTINUE" for _ in range(num_streams)]
        stream_triggers: list[list[str]] = [[] for _ in range(num_streams)]
        stream_det_counts = [0 for _ in range(num_streams)]
        last_audio: list[AudioDetectionResult | None] = [None for _ in range(num_streams)]

        all_decode: list[float] = []
        all_pre: list[float] = []
        all_infer: list[float] = []
        all_fusion: list[float] = []
        all_total: list[float] = []
        win_decode: deque[float] = deque(maxlen=60)
        win_pre: deque[float] = deque(maxlen=60)
        win_infer: deque[float] = deque(maxlen=60)
        win_fusion: deque[float] = deque(maxlen=60)
        win_total: deque[float] = deque(maxlen=60)

        latest_latency = StageLatencyMs(decode_ms=0.0, preprocess_ms=0.0, infer_ms=0.0, fusion_ms=0.0)
        latest_event: SemanticEventPayload | None = None
        frames_processed = 0
        audio_chunks_processed = 0
        events_emitted = 0
        alert_events = 0

        provider = detector.active_provider
        device_name = _resolve_device_name(provider, self._available_providers)

        start_ns = time.perf_counter_ns()
        last_emit_ns = 0
        last_preview_ns = 0
        emit_interval_ns = int(0.15 * 1e9)  # ~6.6 Hz JSON telemetry updates
        preview_interval_ns = int((1.0 / min(config.preview_max_fps, 5.0)) * 1e9)

        try:
            while not self._stop_event.is_set():
                now_ns = time.perf_counter_ns()
                elapsed = (now_ns - start_ns) / 1e9
                did_work = False

                for idx, stream in enumerate(testbed.streams):
                    if self._stop_event.is_set():
                        break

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

                        if audio_res.is_anomaly and fusion_engines[idx].state == "NORMAL":
                            fout = fusion_engines[idx].step(
                                timestamp_ns=time.time_ns(),
                                audio_result=audio_res,
                                detections=[],
                            )
                            bandwidth.record_payload(
                                json_bytes=len(fout.json_bytes),
                                keyframe_bytes=len(fout.keyframe_jpeg_bytes or b""),
                            )
                            events_emitted += 1
                            latest_event = fout.event
                            stream_actions[idx] = fout.event.recommended_action_code
                            stream_triggers[idx] = list(fout.event.triggers)
                            if fout.event.fusion_state == "ALERT":
                                alert_events += 1
                                stream_alerts[idx] += 1
                            next_vision_t[idx] = min(next_vision_t[idx], elapsed)

                    if elapsed >= next_vision_t[idx]:
                        did_work = True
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
                        stage_fusion_ms = fout.fusion_ms + roi_ms
                        bandwidth.record_payload(
                            json_bytes=len(fout.json_bytes),
                            keyframe_bytes=len(fout.keyframe_jpeg_bytes or b""),
                        )

                        total_ms = (
                            decode_ms + yolo_res.preprocess_ms + yolo_res.infer_ms + stage_fusion_ms
                        )
                        all_decode.append(decode_ms)
                        all_pre.append(yolo_res.preprocess_ms)
                        all_infer.append(yolo_res.infer_ms)
                        all_fusion.append(stage_fusion_ms)
                        all_total.append(total_ms)
                        win_decode.append(decode_ms)
                        win_pre.append(yolo_res.preprocess_ms)
                        win_infer.append(yolo_res.infer_ms)
                        win_fusion.append(stage_fusion_ms)
                        win_total.append(total_ms)

                        latest_latency = StageLatencyMs(
                            decode_ms=round(decode_ms, 3),
                            preprocess_ms=round(yolo_res.preprocess_ms, 3),
                            infer_ms=round(yolo_res.infer_ms, 3),
                            fusion_ms=round(stage_fusion_ms, 3),
                        )
                        latest_event = fout.event
                        frame_indices[idx] += 1
                        frames_processed += 1
                        stream_frames[idx] += 1
                        events_emitted += 1
                        stream_actions[idx] = fout.event.recommended_action_code
                        stream_triggers[idx] = list(fout.event.triggers)
                        stream_det_counts[idx] = len(fout.event.detections)
                        if fout.event.fusion_state == "ALERT":
                            alert_events += 1
                            stream_alerts[idx] += 1

                        with self._lock:
                            self._frames_processed = frames_processed

                        # Throttled preview JPEG (<= 5 FPS, max 480px width) on stream 0
                        preview_now = time.perf_counter_ns()
                        if (
                            config.include_preview
                            and idx == 0
                            and (preview_now - last_preview_ns) >= preview_interval_ns
                        ):
                            boxes = [
                                (d.label, d.conf, d.bbox_xyxy) for d in fout.event.detections
                            ]
                            jpeg_b64, pw, ph = _encode_preview_jpeg(
                                frame_bgr=frame_bgr,
                                max_width=min(config.preview_max_width, 480),
                                stream_id=stream.stream_id,
                                fusion_state=fout.event.fusion_state,
                                detections_boxes=boxes,
                            )
                            preview_msg = PreviewFrameMessage(
                                stream_id=stream.stream_id,
                                timestamp_ns=time.time_ns(),
                                width=pw,
                                height=ph,
                                fusion_state=fout.event.fusion_state,
                                jpeg_b64=jpeg_b64,
                            )
                            self._broadcast(preview_msg.model_dump())
                            last_preview_ns = preview_now

                        now_after = (time.perf_counter_ns() - start_ns) / 1e9
                        next_vision_t[idx] = now_after + (1.0 / fout.target_vision_fps)

                emit_now = time.perf_counter_ns()
                if (emit_now - last_emit_ns) >= emit_interval_ns and frames_processed > 0:
                    actual_elapsed = max((emit_now - start_ns) / 1e9, 1e-6)
                    total_fps = frames_processed / actual_elapsed
                    mean_lat = StageLatencyMs(
                        decode_ms=round(float(np.mean(win_decode)) if win_decode else 0.0, 3),
                        preprocess_ms=round(float(np.mean(win_pre)) if win_pre else 0.0, 3),
                        infer_ms=round(float(np.mean(win_infer)) if win_infer else 0.0, 3),
                        fusion_ms=round(float(np.mean(win_fusion)) if win_fusion else 0.0, 3),
                    )
                    p95_total = round(
                        float(np.percentile(list(win_total), 95)) if win_total else 0.0, 3
                    )
                    overall_state: FusionState = (
                        "ALERT"
                        if any(fe.state == "ALERT" for fe in fusion_engines)
                        else "NORMAL"
                    )
                    stream_states = [
                        StreamLiveState(
                            stream_id=stream.stream_id,
                            fusion_state=fusion_engines[i].state,
                            target_vision_fps=fusion_engines[i].target_vision_fps,
                            frames_processed=stream_frames[i],
                            alert_events=stream_alerts[i],
                            recommended_action_code=stream_actions[i],
                            triggers=stream_triggers[i],
                            detections_count=stream_det_counts[i],
                            audio_metrics=last_audio[i].metrics if last_audio[i] else None,
                        )
                        for i, stream in enumerate(testbed.streams)
                    ]
                    msg = TelemetryMessage(
                        running=True,
                        run_id=run_id,
                        timestamp_ns=time.time_ns(),
                        elapsed_sec=round(actual_elapsed, 3),
                        num_streams=num_streams,
                        execution_provider=provider,
                        device_name=device_name,
                        achieved_total_fps=round(total_fps, 2),
                        achieved_per_stream_fps=round(total_fps / num_streams, 2),
                        frames_processed=frames_processed,
                        audio_chunks_processed=audio_chunks_processed,
                        events_emitted=events_emitted,
                        alert_events=alert_events,
                        overall_fusion_state=overall_state,
                        latest_latency_ms=latest_latency,
                        mean_latency_ms=mean_lat,
                        p95_total_latency_ms=p95_total,
                        bandwidth=bandwidth.compute_metrics(window_sec=actual_elapsed),
                        streams=stream_states,
                        latest_event=latest_event,
                    )
                    with self._lock:
                        self._last_telemetry = msg
                    self._broadcast(msg.model_dump())
                    last_emit_ns = emit_now

                if not did_work:
                    next_due = min(min(next_audio_t), min(next_vision_t))
                    sleep_sec = max(0.0, min(next_due - elapsed, 0.005))
                    if sleep_sec > 0.0:
                        self._stop_event.wait(timeout=sleep_sec)
        finally:
            actual_duration = max((time.perf_counter_ns() - start_ns) / 1e9, 1e-6)
            total_fps = frames_processed / actual_duration
            final_mean = StageLatencyMs(
                decode_ms=round(float(np.mean(all_decode)) if all_decode else 0.0, 3),
                preprocess_ms=round(float(np.mean(all_pre)) if all_pre else 0.0, 3),
                infer_ms=round(float(np.mean(all_infer)) if all_infer else 0.0, 3),
                fusion_ms=round(float(np.mean(all_fusion)) if all_fusion else 0.0, 3),
            )
            final_p95 = round(float(np.percentile(all_total, 95)) if all_total else 0.0, 3)
            final_bw = bandwidth.compute_metrics(window_sec=actual_duration)
            summary = BenchmarkRunSummary(
                num_streams=num_streams,
                duration_sec=round(actual_duration, 3),
                model_path=detector.model_path.name,
                model_precision=config.precision,
                execution_provider=provider,
                audio_mode=audio_mode,
                frames_processed=frames_processed,
                audio_chunks_processed=audio_chunks_processed,
                events_emitted=events_emitted,
                alert_events=alert_events,
                achieved_total_fps=round(total_fps, 2),
                achieved_per_stream_fps=round(total_fps / num_streams, 2),
                mean_latency_ms=final_mean,
                p95_total_latency_ms=final_p95,
                bandwidth=final_bw,
            )

            stopped_msg = TelemetryMessage(
                running=False,
                run_id=run_id,
                timestamp_ns=time.time_ns(),
                elapsed_sec=round(actual_duration, 3),
                num_streams=num_streams,
                execution_provider=provider,
                device_name=device_name,
                achieved_total_fps=summary.achieved_total_fps,
                achieved_per_stream_fps=summary.achieved_per_stream_fps,
                frames_processed=frames_processed,
                audio_chunks_processed=audio_chunks_processed,
                events_emitted=events_emitted,
                alert_events=alert_events,
                overall_fusion_state="NORMAL",
                latest_latency_ms=latest_latency,
                mean_latency_ms=final_mean,
                p95_total_latency_ms=final_p95,
                bandwidth=final_bw,
                streams=[],
                latest_event=latest_event,
            )
            with self._lock:
                self._running = False
                self._last_summary = summary
                self._last_telemetry = stopped_msg
                if frames_processed > 0:
                    self._live_runs.append(summary)
                    if len(self._live_runs) > 20:
                        self._live_runs = self._live_runs[-20:]
            self._broadcast(stopped_msg.model_dump())
