"""Phase 1 pytest suite: schemas, synthetic testbed, audio DSP, fusion, bandwidth, real ONNX timings."""

from __future__ import annotations

import json
import time

import numpy as np
import pytest
from pydantic import ValidationError

from backend.app.engine.audio_detector import (
    DspAudioAnomalyDetector,
    TinyAudioAutoencoderDetector,
    create_audio_detector,
)
from backend.app.engine.bandwidth import BandwidthTracker
from backend.app.engine.export_yolo import YoloOnnxDetector, export_yolov8n_onnx
from backend.app.engine.fusion import CrossModalFusionEngine, FusionConfig
from backend.app.engine.synthetic_testbed import (
    SyntheticMultiStreamTestbed,
    decode_video_frame,
    detect_roi_hazard_intrusion,
)
from backend.app.schemas.telemetry import (
    AudioMetrics,
    DetectionItem,
    SemanticEventPayload,
    StageLatencyMs,
)


def test_ros2_schema_validity_and_exact_payload_bytes() -> None:
    payload = SemanticEventPayload(
        timestamp_ns=time.time_ns(),
        stream_id="cam_01",
        fusion_state="ALERT",
        triggers=["audio_spectral_spike", "vision_zone_intrusion"],
        detections=[
            DetectionItem(label="person", conf=0.87, bbox_xyxy=(10.0, 20.0, 100.0, 200.0))
        ],
        audio_metrics=AudioMetrics(rms_db=-18.4, spectral_flux=0.72, zcr=0.14, anomaly_score=4.2),
        recommended_action_code="HOLD_TRAJECTORY",
    )
    exact, raw_bytes = payload.serialize_exact()

    assert exact.schema_version == "1.0-ros2-compat"
    assert exact.payload_bytes == len(raw_bytes)
    parsed = json.loads(raw_bytes.decode("utf-8"))
    assert parsed["schema_version"] == "1.0-ros2-compat"
    assert parsed["payload_bytes"] == len(raw_bytes)

    with pytest.raises(ValidationError):
        SemanticEventPayload(
            schema_version="2.0-invalid",  # type: ignore[arg-type]
            timestamp_ns=time.time_ns(),
            stream_id="cam_01",
            fusion_state="NORMAL",
            audio_metrics=AudioMetrics(rms_db=-40.0, spectral_flux=0.01, anomaly_score=0.0),
            recommended_action_code="CONTINUE",
        )

    with pytest.raises(ValidationError):
        StageLatencyMs(decode_ms=-1.0, preprocess_ms=1.0, infer_ms=10.0, fusion_ms=0.5)


def test_synthetic_testbed_determinism_and_anomalies() -> None:
    tb_a = SyntheticMultiStreamTestbed(num_streams=4, seed=42)
    tb_b = SyntheticMultiStreamTestbed(num_streams=4, seed=42)
    assert tb_a.stream_ids() == ["cam_01", "cam_02", "cam_03", "cam_04"]
    assert [s.zone_name for s in tb_a.streams] == ["Zone A", "Zone B", "Zone C", "Zone D"]

    # Bit-identical reproducibility across identical seeds (t=4.2s -> Zone A visual anomaly)
    enc_a = tb_a.streams[0].get_encoded_video_frame(sim_time_sec=4.2, frame_index=0)
    enc_b = tb_b.streams[0].get_encoded_video_frame(sim_time_sec=4.2, frame_index=0)
    assert enc_a.jpeg_bytes == enc_b.jpeg_bytes
    assert enc_a.ground_truth_visual_anomaly is True
    assert enc_a.zone_name == "Zone A"

    # Independent zones: while Zone A alerts at t=4.2s, Zones B/C/D remain normal
    for other_stream in tb_a.streams[1:]:
        other_enc = other_stream.get_encoded_video_frame(sim_time_sec=4.2, frame_index=0)
        assert other_enc.ground_truth_visual_anomaly is False
        assert other_enc.ground_truth_audio_anomaly is False

    frame_hazard, decode_ms = decode_video_frame(enc_a)
    assert frame_hazard.shape == (640, 640, 3)
    assert frame_hazard.dtype == np.uint8
    assert decode_ms > 0.0

    # Real pixel-level ROI check detects scheduled hazard tightly around obstacle (not full zone border)
    is_hazard, occ, bbox = detect_roi_hazard_intrusion(frame_hazard)
    assert is_hazard is True
    assert occ > 0.02
    assert bbox is not None
    bx1, by1, bx2, by2 = bbox
    assert (bx2 - bx1) < 160.0 and (by2 - by1) < 160.0

    enc_normal = tb_a.streams[0].get_encoded_video_frame(sim_time_sec=0.5, frame_index=1)
    assert enc_normal.ground_truth_visual_anomaly is False
    assert enc_normal.ground_truth_audio_anomaly is False
    frame_normal, _ = decode_video_frame(enc_normal)
    is_hazard_norm, _, _ = detect_roi_hazard_intrusion(frame_normal)
    assert is_hazard_norm is False

    # Audio-only motor fault frame (t=15.2s on Zone A) must not false-trigger visual ROI hazard
    enc_audio_only = tb_a.streams[0].get_encoded_video_frame(sim_time_sec=15.2, frame_index=2)
    assert enc_audio_only.ground_truth_visual_anomaly is False
    assert enc_audio_only.ground_truth_audio_anomaly is True
    frame_audio_only, _ = decode_video_frame(enc_audio_only)
    assert detect_roi_hazard_intrusion(frame_audio_only)[0] is False

    # Realistic duty cycle across Zone A's 22s cycle: ~76% NORMAL, alternating visual & audio events
    s0 = tb_a.streams[0]
    samples = [i * 0.25 for i in range(88)]
    normal_cnt = sum(
        1
        for t in samples
        if not s0.is_visual_anomaly_scheduled(t) and not s0.is_audio_anomaly_scheduled(t)
    )
    visual_cnt = sum(1 for t in samples if s0.is_visual_anomaly_scheduled(t))
    audio_cnt = sum(1 for t in samples if s0.is_audio_anomaly_scheduled(t))
    assert 0.70 <= normal_cnt / len(samples) <= 0.85
    assert visual_cnt > 0 and audio_cnt > 0

    # Manual dynamic fault injection & clear on Zone B (cam_02) at normal t=0.5s
    assert tb_a.inject_fault("cam_02", "visual_obstacle", now_sim_time=0.5, duration_sec=2.0)
    enc_inj = tb_a.streams[1].get_encoded_video_frame(sim_time_sec=1.0, frame_index=3)
    assert enc_inj.ground_truth_visual_anomaly is True
    assert detect_roi_hazard_intrusion(decode_video_frame(enc_inj)[0])[0] is True
    assert tb_a.inject_fault("cam_02", "clear", now_sim_time=1.0)
    enc_cleared_manual = tb_a.streams[1].get_encoded_video_frame(sim_time_sec=1.1, frame_index=4)
    assert enc_cleared_manual.ground_truth_visual_anomaly is False

    # Clear also suppresses an active scheduled anomaly window cleanly on Zone A (t=4.2s in [3.5, 6.1))
    assert tb_a.inject_fault("cam_01", "clear", now_sim_time=4.2)
    enc_cleared_sched = tb_a.streams[0].get_encoded_video_frame(sim_time_sec=4.5, frame_index=5)
    assert enc_cleared_sched.ground_truth_visual_anomaly is False
    assert detect_roi_hazard_intrusion(decode_video_frame(enc_cleared_sched)[0])[0] is False

    # Audio determinism (t=15.2s -> scheduled motor vibration spike on Zone A)
    aud_a = tb_a.streams[0].get_audio_chunk(sim_time_sec=15.2, duration_sec=0.1)
    aud_b = tb_b.streams[0].get_audio_chunk(sim_time_sec=15.2, duration_sec=0.1)
    assert aud_a.sample_rate == 16_000
    assert len(aud_a.samples_f32) == 1600
    assert aud_a.pcm_int16_bytes == aud_b.pcm_int16_bytes
    assert aud_a.ground_truth_audio_anomaly is True


def test_audio_detector_mode_a_and_mode_b_interface() -> None:
    tb = SyntheticMultiStreamTestbed(num_streams=1, seed=42)
    stream = tb.streams[0]
    detector = create_audio_detector("dsp")
    assert isinstance(detector, DspAudioAnomalyDetector)

    # Warmup & normal background chunks (t = 0.0 .. 0.5s)
    for t in (0.0, 0.1, 0.2, 0.3, 0.4, 0.5):
        res = detector.analyze(stream.get_audio_chunk(t, 0.1).samples_f32, 16_000)
        assert res.is_anomaly is False
        assert res.process_ms > 0.0

    # Scheduled spectral spike chunk (t = 15.2s on Zone A)
    spike_res = detector.analyze(stream.get_audio_chunk(15.2, 0.1).samples_f32, 16_000)
    assert spike_res.is_anomaly is True
    assert "audio_spectral_spike" in spike_res.triggers
    assert spike_res.metrics.anomaly_score >= 3.0

    # Immediately recovers to normal once vibration event ends (t = 18.0s)
    recover_res = detector.analyze(stream.get_audio_chunk(18.0, 0.1).samples_f32, 16_000)
    assert recover_res.is_anomaly is False

    # Mode B stub interface fails cleanly when unconfigured
    ae_detector = create_audio_detector("autoencoder")
    assert isinstance(ae_detector, TinyAudioAutoencoderDetector)
    with pytest.raises(NotImplementedError):
        ae_detector.analyze(stream.get_audio_chunk(0.0, 0.1).samples_f32, 16_000)


def test_fusion_state_machine_transitions_and_burst_window() -> None:
    tb = SyntheticMultiStreamTestbed(num_streams=1, seed=42)
    stream = tb.streams[0]
    audio_det = DspAudioAnomalyDetector()
    fusion = CrossModalFusionEngine(
        "cam_01",
        config=FusionConfig(normal_vision_fps=3.0, alert_vision_fps=15.0, alert_burst_sec=3.0),
    )

    # Warm up audio baseline
    for t in (0.0, 0.1, 0.2, 0.3):
        normal_audio = audio_det.analyze(stream.get_audio_chunk(t, 0.1).samples_f32, 16_000)

    t0_ns = 1_700_000_000_000_000_000
    normal_frame, _ = decode_video_frame(stream.get_encoded_video_frame(0.2, 0))
    out_normal = fusion.step(
        timestamp_ns=t0_ns,
        audio_result=normal_audio,
        detections=[],
        roi_hazard_detected=False,
        frame_bgr=normal_frame,
    )
    assert out_normal.event.fusion_state == "NORMAL"
    assert out_normal.target_vision_fps == 3.0
    assert out_normal.event.recommended_action_code == "CONTINUE"
    assert out_normal.keyframe_jpeg_bytes is None
    assert out_normal.event.payload_bytes == len(out_normal.json_bytes)

    # Trigger ALERT via audio spike (t = 15.2s on Zone A)
    spike_audio = audio_det.analyze(stream.get_audio_chunk(15.2, 0.1).samples_f32, 16_000)
    t_alert_ns = t0_ns + 500_000_000
    out_alert = fusion.step(
        timestamp_ns=t_alert_ns,
        audio_result=spike_audio,
        detections=[],
        roi_hazard_detected=False,
        frame_bgr=normal_frame,
    )
    assert out_alert.event.fusion_state == "ALERT"
    assert out_alert.state_changed is True
    assert out_alert.target_vision_fps == 15.0
    assert out_alert.event.recommended_action_code == "REDUCE_SPEED"
    assert out_alert.keyframe_jpeg_bytes is not None
    assert len(out_alert.keyframe_jpeg_bytes) > 1000

    # Within 3.0s burst window (+1.5s) with no new triggers -> stays ALERT
    out_hold = fusion.step(
        timestamp_ns=t_alert_ns + 1_500_000_000,
        audio_result=normal_audio,
        detections=[],
        roi_hazard_detected=False,
        frame_bgr=normal_frame,
    )
    assert out_hold.event.fusion_state == "ALERT"
    assert out_hold.target_vision_fps == 15.0

    # Vision hazard intrusion -> HOLD_TRAJECTORY
    out_vision = fusion.step(
        timestamp_ns=t_alert_ns + 1_600_000_000,
        audio_result=normal_audio,
        detections=[],
        roi_hazard_detected=True,
        roi_hazard_bbox=(200.0, 220.0, 320.0, 340.0),
        frame_bgr=normal_frame,
    )
    assert out_vision.event.recommended_action_code == "HOLD_TRAJECTORY"
    assert "vision_zone_intrusion" in out_vision.event.triggers

    # After 3.0s past the last trigger (+3.1s from out_vision) -> back to NORMAL
    out_recover = fusion.step(
        timestamp_ns=t_alert_ns + 4_700_000_000,
        audio_result=normal_audio,
        detections=[],
        roi_hazard_detected=False,
        frame_bgr=normal_frame,
    )
    assert out_recover.event.fusion_state == "NORMAL"
    assert out_recover.target_vision_fps == 3.0
    assert out_recover.event.recommended_action_code == "CONTINUE"


def test_bandwidth_accounting_exact_math() -> None:
    tracker = BandwidthTracker(
        num_streams=2,
        width=640,
        height=640,
        source_fps=30.0,
        audio_sample_rate=16_000,
        audio_bit_depth=16,
        audio_channels=1,
        h264_est_bps_per_stream=1_500_000.0,
    )
    # 5,000 bytes JSON + 20,000 bytes keyframe over 2.0 seconds -> 25,000 * 8 / 2 = 100,000 bps
    tracker.record_payload(json_bytes=5_000, keyframe_bytes=20_000)
    bw = tracker.compute_metrics(window_sec=2.0)

    expected_raw_video = 640 * 640 * 3 * 30.0 * 8 * 2
    expected_raw_audio = 16_000 * 16 * 1 * 2
    expected_h264 = 1_500_000.0 * 2
    expected_edge = 100_000.0

    assert bw.raw_video_bps == pytest.approx(expected_raw_video)
    assert bw.raw_audio_bps == pytest.approx(expected_raw_audio)
    assert bw.encoded_h264_est_bps == pytest.approx(expected_h264)
    assert bw.filtered_edge_bps == pytest.approx(expected_edge)
    assert bw.reduction_pct == pytest.approx(
        (1.0 - expected_edge / (expected_raw_video + expected_raw_audio)) * 100.0, rel=1e-4
    )
    assert bw.h264_reduction_pct == pytest.approx(
        (1.0 - expected_edge / (expected_h264 + expected_raw_audio)) * 100.0, rel=1e-4
    )


def test_real_onnx_pipeline_non_zero_timings() -> None:
    export_res = export_yolov8n_onnx(export_fp16=False)
    assert export_res.fp32_path.exists()

    detector = YoloOnnxDetector(export_res.fp32_path)
    assert detector.active_provider in {"CUDAExecutionProvider", "CPUExecutionProvider"}

    tb = SyntheticMultiStreamTestbed(num_streams=1, seed=42)
    stream = tb.streams[0]
    audio_det = DspAudioAnomalyDetector()
    fusion = CrossModalFusionEngine(stream.stream_id)

    frame_bgr, decode_ms = decode_video_frame(stream.get_encoded_video_frame(4.2, 0))
    yolo_res = detector.infer(frame_bgr)
    audio_res = audio_det.analyze(stream.get_audio_chunk(4.2, 0.1).samples_f32, 16_000)
    roi_hazard, _, roi_bbox = detect_roi_hazard_intrusion(frame_bgr)
    fusion_out = fusion.step(
        timestamp_ns=time.time_ns(),
        audio_result=audio_res,
        detections=yolo_res.detections,
        roi_hazard_detected=roi_hazard,
        roi_hazard_bbox=roi_bbox,
        frame_bgr=frame_bgr,
    )

    lat = StageLatencyMs(
        decode_ms=decode_ms,
        preprocess_ms=yolo_res.preprocess_ms,
        infer_ms=yolo_res.infer_ms,
        fusion_ms=fusion_out.fusion_ms,
    )
    assert lat.decode_ms > 0.0
    assert lat.preprocess_ms > 0.0
    assert lat.infer_ms > 0.0
    assert lat.fusion_ms > 0.0
    assert lat.total_ms == pytest.approx(
        lat.decode_ms + lat.preprocess_ms + lat.infer_ms + lat.fusion_ms
    )


def test_detector_warmup_and_cli_benchmark_runner_defaults() -> None:
    """Verify 25-iter warmup, 32s full-cycle CLI default, and short-duration override."""
    from benchmarks.scripts.run_cli_bench import (
        DEFAULT_BENCHMARK_DURATION_SEC,
        DEFAULT_WARMUP_ITERATIONS,
        run_single_config,
    )

    assert DEFAULT_BENCHMARK_DURATION_SEC == 32.0
    assert DEFAULT_WARMUP_ITERATIONS == 25

    export_res = export_yolov8n_onnx(export_fp16=False)
    detector = YoloOnnxDetector(export_res.fp32_path)
    before = detector.warmup_iterations_completed
    executed = detector.warmup(iterations=4)
    assert executed == 4
    assert detector.warmup_iterations_completed == before + 4

    summary = run_single_config(
        num_streams=1,
        duration_sec=0.5,
        detector=detector,
        precision="fp32",
        audio_mode="dsp",
        warmup_iterations=3,
    )
    assert detector.warmup_iterations_completed == before + 7
    assert summary.measurement_source == "empirical_local"
    assert summary.frames_processed >= 1
    assert summary.mean_latency_ms.infer_ms > 0.0
    assert summary.p50_total_latency_ms is not None
    assert summary.p99_total_latency_ms is not None
    assert (
        0.0
        < summary.p50_total_latency_ms
        <= summary.p95_total_latency_ms
        <= summary.p99_total_latency_ms
    )
    assert summary.overdue_frames >= 0
    assert "cam_01" in summary.stream_state_seconds
    cam01 = summary.stream_state_seconds["cam_01"]
    assert cam01.normal_sec + cam01.alert_sec == pytest.approx(summary.duration_sec, abs=0.05)
    assert summary.alert_event_share == pytest.approx(
        round(summary.alert_events / summary.events_emitted, 4)
    )
    assert summary.keyframes_sent >= 0
    assert summary.keyframe_bytes_sent == summary.bandwidth.keyframe_bytes_sent
    assert summary.bandwidth.raw_video_bps > summary.bandwidth.filtered_edge_bps > 0.0
