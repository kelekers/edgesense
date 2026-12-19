"""Tests for camera lens occlusion fault injection, sharpness-based sensor trust, in-RAM PII redaction, and uncertainty-gated escalation."""

from __future__ import annotations

import inspect
import json
import time

import cv2
import numpy as np
from fastapi.testclient import TestClient

from backend.app.api.main import app
from backend.app.engine import fusion as fusion_module
from backend.app.engine.audio_detector import AudioDetectionResult, DspAudioAnomalyDetector
from backend.app.engine.fusion import (
    CrossModalFusionEngine,
    FusionConfig,
    measure_frame_optical_quality,
    redact_pii_in_ram,
)
from backend.app.engine.synthetic_testbed import (
    SyntheticMultiStreamTestbed,
    decode_video_frame,
)
from backend.app.schemas.telemetry import (
    AudioMetrics,
    DetectionItem,
    SemanticEventPayload,
    SensorTrust,
)


def test_occlusion_degrades_laplacian_and_drops_vision_trust_without_reading_sim_flags() -> None:
    # Verify fusion module never imports synthetic_testbed or reads simulator occlusion flags
    fusion_source = inspect.getsource(fusion_module)
    assert "synthetic_testbed" not in fusion_source
    assert "ground_truth_vision_occlusion" not in fusion_source
    assert "is_occlusion_active" not in fusion_source

    tb = SyntheticMultiStreamTestbed(num_streams=1, seed=42)
    stream = tb.streams[0]
    audio_det = DspAudioAnomalyDetector()
    engine = CrossModalFusionEngine(
        "cam_01",
        config=FusionConfig(alert_burst_sec=0.5),
    )

    # Warm up audio + normal visual baseline (t = 0.1..0.4s)
    t_ns = 1_700_000_000_000_000_000
    normal_laps: list[float] = []
    for idx, t in enumerate((0.1, 0.2, 0.3, 0.4)):
        audio_res = audio_det.analyze(stream.get_audio_chunk(t, 0.1).samples_f32, 16_000)
        enc = stream.get_encoded_video_frame(t, idx)
        assert enc.ground_truth_vision_occlusion is False
        frame_bgr, _ = decode_video_frame(enc)
        lap_var, _ = measure_frame_optical_quality(frame_bgr)
        normal_laps.append(lap_var)
        out = engine.step(
            timestamp_ns=t_ns + idx * 333_000_000,
            audio_result=audio_res,
            detections=[],
            frame_bgr=frame_bgr,
        )
        assert out.event.fusion_state == "NORMAL"
        assert out.event.sensor_trust.vision >= 0.95
        assert out.event.sensor_trust.audio >= 0.90
        assert out.event.escalation_gate == "LOCAL_ONLY"

    mean_normal_lap = float(np.mean(normal_laps))

    # Inject occlusion on Zone A
    assert tb.inject_fault("cam_01", "occlusion", now_sim_time=0.5, duration_sec=3.2)
    enc_occ_1 = stream.get_encoded_video_frame(0.6, 10)
    enc_occ_2 = stream.get_encoded_video_frame(0.8, 11)
    assert enc_occ_1.ground_truth_vision_occlusion is True

    frame_occ_1, _ = decode_video_frame(enc_occ_1)
    frame_occ_2, _ = decode_video_frame(enc_occ_2)
    occ_lap_1, _ = measure_frame_optical_quality(frame_occ_1)
    assert occ_lap_1 < mean_normal_lap * 0.05

    normal_audio = audio_det.analyze(stream.get_audio_chunk(0.6, 0.1).samples_f32, 16_000)
    # Pass a spurious high-conf visual hazard + ROI flag to verify vision down-weighting suppresses false visual alarms
    fake_visual_det = [
        DetectionItem(label="person", conf=0.92, bbox_xyxy=(200.0, 200.0, 300.0, 340.0))
    ]
    out_occ_1 = engine.step(
        timestamp_ns=t_ns + 2_000_000_000,
        audio_result=normal_audio,
        detections=fake_visual_det,
        roi_hazard_detected=True,
        roi_hazard_bbox=(200.0, 200.0, 300.0, 340.0),
        frame_bgr=frame_occ_1,
    )
    out_occ_2 = engine.step(
        timestamp_ns=t_ns + 2_200_000_000,
        audio_result=normal_audio,
        detections=fake_visual_det,
        roi_hazard_detected=True,
        roi_hazard_bbox=(200.0, 200.0, 300.0, 340.0),
        frame_bgr=frame_occ_2,
    )
    assert out_occ_1.event.sensor_trust.vision < 0.30
    assert out_occ_2.event.sensor_trust.vision < 0.25
    assert out_occ_2.event.sensor_trust.audio >= 0.90
    assert "sensor_fault_vision_occlusion" in out_occ_2.event.triggers
    assert "vision_yolo_hazard" not in out_occ_2.event.triggers
    assert "vision_zone_intrusion" not in out_occ_2.event.triggers
    assert out_occ_2.event.fusion_state == "ALERT"
    assert out_occ_2.event.recommended_action_code == "REDUCE_SPEED"
    assert out_occ_2.event.escalation_gate == "ESCALATE_SERVER"

    # Acoustic monitoring continues uninterrupted during camera occlusion (t=15.2s motor vibration)
    spike_audio = audio_det.analyze(stream.get_audio_chunk(15.2, 0.1).samples_f32, 16_000)
    out_occ_audio = engine.step(
        timestamp_ns=t_ns + 2_400_000_000,
        audio_result=spike_audio,
        detections=[],
        frame_bgr=frame_occ_2,
    )
    assert "audio_spectral_spike" in out_occ_audio.event.triggers
    assert "sensor_fault_vision_occlusion" in out_occ_audio.event.triggers
    assert out_occ_audio.event.sensor_trust.audio >= 0.90
    assert out_occ_audio.event.fusion_state == "ALERT"
    assert out_occ_audio.event.recommended_action_code == "REDUCE_SPEED"

    # Clear occlusion -> vision_trust recovers cleanly toward 1.0
    assert tb.inject_fault("cam_01", "clear", now_sim_time=1.0)
    engine.reset()
    recovered_out = None
    for i in range(6):
        t_rec = 1.1 + i * 0.2
        clear_frame, _ = decode_video_frame(stream.get_encoded_video_frame(t_rec, 20 + i))
        clear_audio = audio_det.analyze(stream.get_audio_chunk(t_rec, 0.1).samples_f32, 16_000)
        recovered_out = engine.step(
            timestamp_ns=t_ns + 4_000_000_000 + i * 333_000_000,
            audio_result=clear_audio,
            detections=[],
            frame_bgr=clear_frame,
        )
    assert recovered_out is not None
    assert recovered_out.event.sensor_trust.vision >= 0.95
    assert "sensor_fault_vision_occlusion" not in recovered_out.event.triggers
    assert recovered_out.event.fusion_state == "NORMAL"
    assert recovered_out.event.escalation_gate == "LOCAL_ONLY"


def test_payload_serialize_exact_with_privacy_trust_and_escalation_fields() -> None:
    payload = SemanticEventPayload(
        timestamp_ns=time.time_ns(),
        stream_id="cam_01",
        fusion_state="ALERT",
        triggers=["sensor_fault_vision_occlusion"],
        detections=[],
        audio_metrics=AudioMetrics(rms_db=-39.2, spectral_flux=0.002, zcr=0.03, anomaly_score=0.12),
        recommended_action_code="REDUCE_SPEED",
        privacy_boundary="in_ram_pii_redacted",
        sensor_trust=SensorTrust(vision=0.14, audio=0.96),
        uncertainty_score=0.614,
        escalation_gate="ESCALATE_SERVER",
    )
    exact, raw_bytes = payload.serialize_exact()

    assert exact.payload_bytes == len(raw_bytes)
    parsed = json.loads(raw_bytes.decode("utf-8"))
    assert parsed["schema_version"] == "1.0-ros2-compat"
    assert parsed["privacy_boundary"] == "in_ram_pii_redacted"
    assert parsed["sensor_trust"] == {"vision": 0.14, "audio": 0.96}
    assert parsed["uncertainty_score"] == 0.614
    assert parsed["escalation_gate"] == "ESCALATE_SERVER"
    assert parsed["payload_bytes"] == len(raw_bytes)


def test_in_ram_pii_redaction_blurs_person_box_only() -> None:
    # Build high-frequency checkerboard frame so blur causes an unmistakable Laplacian drop inside person bbox
    frame = np.zeros((240, 240, 3), dtype=np.uint8)
    frame[::4, ::4] = 255
    frame[1::4, 1::4] = 255
    person_det = [DetectionItem(label="person", conf=0.88, bbox_xyxy=(40.0, 40.0, 120.0, 140.0))]

    redacted = redact_pii_in_ram(frame, person_det)
    assert redacted is not frame

    # Outside bbox must remain bit-identical
    assert np.array_equal(redacted[160:220, 160:220], frame[160:220, 160:220])
    # Inside person bbox sharpness must drop dramatically
    orig_lap = float(cv2.Laplacian(frame[50:130, 50:110], cv2.CV_32F).var())
    redacted_lap = float(cv2.Laplacian(redacted[50:130, 50:110], cv2.CV_32F).var())
    assert redacted_lap < orig_lap * 0.05


def test_escalation_gate_switches_cleanly_between_local_only_and_escalate_server() -> None:
    tb = SyntheticMultiStreamTestbed(num_streams=1, seed=42)
    stream = tb.streams[0]
    engine = CrossModalFusionEngine("cam_01", config=FusionConfig(alert_burst_sec=0.5))
    clear_frame, _ = decode_video_frame(stream.get_encoded_video_frame(0.5, 0))
    t_ns = 1_700_000_000_000_000_000

    # 1. Confident NORMAL -> LOCAL_ONLY, no keyframe transmitted
    calm_audio = AudioDetectionResult(
        is_anomaly=False,
        metrics=AudioMetrics(rms_db=-40.0, spectral_flux=0.001, zcr=0.02, anomaly_score=0.15),
        triggers=[],
        process_ms=0.1,
    )
    out_local = engine.step(
        timestamp_ns=t_ns,
        audio_result=calm_audio,
        detections=[],
        frame_bgr=clear_frame,
    )
    assert out_local.event.fusion_state == "NORMAL"
    assert out_local.event.uncertainty_score < 0.35
    assert out_local.event.escalation_gate == "LOCAL_ONLY"
    assert out_local.keyframe_jpeg_bytes is None

    # 2. Borderline audio Z-score (2.75 < 3.0 threshold) while still NORMAL -> uncertainty >= 0.35 -> ESCALATE_SERVER + keyframe
    borderline_audio = AudioDetectionResult(
        is_anomaly=False,
        metrics=AudioMetrics(rms_db=-26.0, spectral_flux=0.02, zcr=0.05, anomaly_score=2.75),
        triggers=[],
        process_ms=0.1,
    )
    out_borderline = engine.step(
        timestamp_ns=t_ns + 400_000_000,
        audio_result=borderline_audio,
        detections=[],
        frame_bgr=clear_frame,
    )
    assert out_borderline.event.fusion_state == "NORMAL"
    assert out_borderline.event.uncertainty_score >= 0.35
    assert out_borderline.event.escalation_gate == "ESCALATE_SERVER"
    assert out_borderline.keyframe_jpeg_bytes is not None

    # 3. Return to confident NORMAL -> flips cleanly back to LOCAL_ONLY
    out_back_local = engine.step(
        timestamp_ns=t_ns + 800_000_000,
        audio_result=calm_audio,
        detections=[],
        frame_bgr=clear_frame,
    )
    assert out_back_local.event.fusion_state == "NORMAL"
    assert out_back_local.event.uncertainty_score < 0.35
    assert out_back_local.event.escalation_gate == "LOCAL_ONLY"
    assert out_back_local.keyframe_jpeg_bytes is None

    # 4. Full ALERT (visual intrusion) -> ESCALATE_SERVER
    out_alert = engine.step(
        timestamp_ns=t_ns + 1_200_000_000,
        audio_result=calm_audio,
        detections=[],
        roi_hazard_detected=True,
        roi_hazard_bbox=(200.0, 200.0, 300.0, 300.0),
        frame_bgr=clear_frame,
    )
    assert out_alert.event.fusion_state == "ALERT"
    assert out_alert.event.escalation_gate == "ESCALATE_SERVER"
    assert out_alert.keyframe_jpeg_bytes is not None


def test_api_inject_occlusion_and_ws_trust_recovery() -> None:
    with TestClient(app) as client:
        with client.websocket_connect("/ws/telemetry") as ws:
            _ = ws.receive_json()

            start_resp = client.post(
                "/api/bench/start",
                json={
                    "num_streams": 1,
                    "precision": "fp32",
                    "audio_mode": "dsp",
                    "include_preview": False,
                },
            )
            assert start_resp.status_code == 200

            # Wait for at least one running telemetry frame
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                msg = ws.receive_json()
                if msg["type"] == "telemetry" and msg["running"] and msg["frames_processed"] > 0:
                    assert msg["latest_event"]["privacy_boundary"] == "in_ram_pii_redacted"
                    assert "sensor_trust" in msg["latest_event"]
                    assert "uncertainty_score" in msg["latest_event"]
                    assert msg["latest_event"]["escalation_gate"] in (
                        "LOCAL_ONLY",
                        "ESCALATE_SERVER",
                    )
                    break

            # Inject camera lens occlusion on Zone A
            inj = client.post(
                "/api/bench/inject",
                json={"stream_id": "cam_01", "fault_type": "occlusion", "duration_sec": 4.0},
            )
            assert inj.status_code == 200
            assert inj.json()["fault_type"] == "occlusion"

            saw_occluded_telemetry = False
            saw_occlusion_incident = False
            occ_deadline = time.monotonic() + 5.0
            while time.monotonic() < occ_deadline and not (
                saw_occluded_telemetry and saw_occlusion_incident
            ):
                msg = ws.receive_json()
                if msg["type"] == "telemetry" and msg["running"] and msg["streams"]:
                    s0 = msg["streams"][0]
                    if (
                        s0["sensor_trust"]["vision"] < 0.30
                        and "sensor_fault_vision_occlusion" in s0["triggers"]
                        and s0["escalation_gate"] == "ESCALATE_SERVER"
                    ):
                        saw_occluded_telemetry = True
                elif msg["type"] == "incident":
                    if msg["incident"]["cause"] == "vision_occlusion":
                        saw_occlusion_incident = True

            assert saw_occluded_telemetry
            assert saw_occlusion_incident

            # Clear occlusion -> trust recovers
            clr = client.post(
                "/api/bench/inject",
                json={"stream_id": "cam_01", "fault_type": "clear"},
            )
            assert clr.status_code == 200

            recovered = False
            rec_deadline = time.monotonic() + 4.0
            while time.monotonic() < rec_deadline and not recovered:
                msg = ws.receive_json()
                if msg["type"] == "telemetry" and msg["running"] and msg["streams"]:
                    s0 = msg["streams"][0]
                    if (
                        s0["sensor_trust"]["vision"] >= 0.90
                        and s0["fusion_state"] == "NORMAL"
                        and s0["escalation_gate"] == "LOCAL_ONLY"
                    ):
                        recovered = True
            assert recovered

            stop_resp = client.post("/api/bench/stop")
            assert stop_resp.status_code == 200
