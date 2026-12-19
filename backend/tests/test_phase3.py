"""Smoke and contract tests for Phase 3 FastAPI REST + WebSocket API."""

from __future__ import annotations

import time

from fastapi.testclient import TestClient

from backend.app.api.main import app


def test_health_endpoint_returns_real_provider() -> None:
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "ok"
        assert data["measurement_source"] == "empirical_local"
        assert data["execution_provider"] in (
            "CUDAExecutionProvider",
            "CPUExecutionProvider",
            "TensorrtExecutionProvider",
        )
        assert isinstance(data["device_name"], str) and len(data["device_name"]) > 0
        assert "Stepping" not in data["device_name"]
        assert "GenuineIntel" not in data["device_name"]
        assert isinstance(data["available_providers"], list)


def test_jetson_estimate_delegates_to_roofline() -> None:
    with TestClient(app) as client:
        # Default deployment_mode -> industrial_24_7 (recommends Orin NX 16GB for 4-cam workcell)
        resp = client.post(
            "/api/jetson/estimate",
            json={
                "resolution": "1080p",
                "target_fps": 15.0,
                "num_cameras": 4,
                "num_mics": 4,
                "model_gflops": 8.7,
                "precision": "INT8",
                "effective_utilization": 0.35,
                "audio_mode": "dsp",
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["epistemic_label"] == "ANALYTICAL_ROOFLINE_ESTIMATE"
        assert data["request"]["deployment_mode"] == "industrial_24_7"
        assert len(data["estimates"]) == 4
        assert data["recommended_profile_id"] == "orin_nx_16gb"
        nano = data["estimates"][0]
        assert nano["has_nvenc"] is False
        assert nano["nvdla_cores"] == 0
        assert nano["industrial_system_eur"] == 669.0
        assert nano["deployment_badge"] == "No HW NVENC / No DLA · Prototype Only"
        assert any("NVENC" in note for note in nano["hardware_notes"])
        nx = data["estimates"][1]
        assert nx["nvdla_cores"] == 2
        assert nx["industrial_system_eur"] == 1699.0
        assert nx["deployment_badge"] == "2x NVDLA · HW NVENC · Fanless 24/7"

        # Explicit theoretical_roofline preserves datasheet upper-bound behavior
        theo_resp = client.post(
            "/api/jetson/estimate",
            json={
                "resolution": "1080p",
                "target_fps": 15.0,
                "num_cameras": 4,
                "num_mics": 4,
                "model_gflops": 8.7,
                "precision": "INT8",
                "effective_utilization": 0.35,
                "audio_mode": "dsp",
                "deployment_mode": "theoretical_roofline",
            },
        )
        assert theo_resp.status_code == 200
        theo_data = theo_resp.json()
        assert theo_data["request"]["deployment_mode"] == "theoretical_roofline"
        assert theo_data["recommended_profile_id"] == "orin_nano_8gb"


def test_bench_results_loads_real_saved_runs() -> None:
    with TestClient(app) as client:
        resp = client.get("/api/bench/results")
        assert resp.status_code == 200
        data = resp.json()
        assert data["measurement_source"] == "empirical_local"
        assert data["latest_report"] is not None
        assert len(data["latest_report"]["runs"]) >= 1


def test_bench_start_stop_and_ws_telemetry() -> None:
    with TestClient(app) as client:
        with client.websocket_connect("/ws/telemetry") as ws:
            initial = ws.receive_json()
            assert initial["type"] == "telemetry"
            assert initial["measurement_source"] == "empirical_local"

            start_resp = client.post(
                "/api/bench/start",
                json={
                    "num_streams": 1,
                    "precision": "fp32",
                    "audio_mode": "dsp",
                    "include_preview": True,
                    "preview_max_fps": 5.0,
                    "preview_max_width": 480,
                },
            )
            assert start_resp.status_code == 200
            assert start_resp.json()["running"] is True

            saw_running_telemetry = False
            saw_preview = False
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline and not (saw_running_telemetry and saw_preview):
                msg = ws.receive_json()
                if msg["type"] == "telemetry" and msg["running"] and msg["frames_processed"] > 0:
                    saw_running_telemetry = True
                    assert msg["achieved_total_fps"] > 0.0
                    assert msg["mean_latency_ms"]["total_ms"] > 0.0
                    assert msg["latest_event"]["schema_version"] == "1.0-ros2-compat"
                    assert isinstance(msg["audio_waveform"], list)
                    assert len(msg["audio_waveform"]) == 32
                elif msg["type"] == "preview":
                    saw_preview = True
                    assert msg["width"] <= 480
                    assert len(msg["jpeg_b64"]) > 100

            # Hot-switch stream count from 1 -> 2 while running and verify sync
            switch_resp = client.post(
                "/api/bench/start",
                json={
                    "num_streams": 2,
                    "precision": "fp32",
                    "audio_mode": "dsp",
                    "include_preview": True,
                    "preview_max_fps": 5.0,
                    "preview_max_width": 360,
                },
            )
            assert switch_resp.status_code == 200
            assert switch_resp.json()["num_streams"] == 2

            saw_two_streams = False
            switch_deadline = time.monotonic() + 5.0
            while time.monotonic() < switch_deadline and not saw_two_streams:
                msg = ws.receive_json()
                if msg["type"] == "telemetry" and msg["running"] and msg["num_streams"] == 2:
                    assert len(msg["streams"]) == 2
                    assert [s["zone_name"] for s in msg["streams"]] == ["Zone A", "Zone B"]
                    saw_two_streams = True

            # Verify live fault injection captures a real incident snapshot on Zone B (cam_02)
            inj_resp = client.post(
                "/api/bench/inject",
                json={"stream_id": "cam_02", "fault_type": "visual_obstacle", "duration_sec": 3.5},
            )
            assert inj_resp.status_code == 200
            assert inj_resp.json()["ok"] is True

            captured_incident_id: str | None = None
            inc_deadline = time.monotonic() + 5.0
            while time.monotonic() < inc_deadline and captured_incident_id is None:
                msg = ws.receive_json()
                if msg["type"] == "incident" and msg["incident"]["stream_id"] == "cam_02":
                    inc = msg["incident"]
                    assert inc["zone_name"] == "Zone B"
                    assert inc["cause"] == "visual_obstacle"
                    assert inc["keyframe_bytes"] > 1000
                    captured_incident_id = inc["incident_id"]

            assert captured_incident_id is not None

            # Verify REST incident list & real JPEG snapshot endpoint
            list_resp = client.get("/api/bench/incidents")
            assert list_resp.status_code == 200
            listed_ids = [i["incident_id"] for i in list_resp.json()["incidents"]]
            assert captured_incident_id in listed_ids

            snap_resp = client.get(f"/api/bench/incidents/{captured_incident_id}/snapshot")
            assert snap_resp.status_code == 200
            assert snap_resp.headers["content-type"].startswith("image/jpeg")
            assert snap_resp.content[:2] == b"\xff\xd8"
            assert len(snap_resp.content) > 1000

            missing_resp = client.get("/api/bench/incidents/nonexistent-id/snapshot")
            assert missing_resp.status_code == 404

            # Verify instant Clear immediately returns Zone B (cam_02) to NORMAL 3 FPS
            clear_resp = client.post(
                "/api/bench/inject",
                json={"stream_id": "cam_02", "fault_type": "clear"},
            )
            assert clear_resp.status_code == 200
            assert clear_resp.json()["ok"] is True

            saw_cam2_cleared = False
            clear_deadline = time.monotonic() + 3.0
            while time.monotonic() < clear_deadline and not saw_cam2_cleared:
                msg = ws.receive_json()
                if msg["type"] == "telemetry" and msg["running"]:
                    cam2 = next((s for s in msg["streams"] if s["stream_id"] == "cam_02"), None)
                    if cam2 and cam2["fusion_state"] == "NORMAL" and cam2["target_vision_fps"] == 3.0:
                        saw_cam2_cleared = True

            assert saw_cam2_cleared

            stop_resp = client.post("/api/bench/stop")
            assert stop_resp.status_code == 200
            stop_data = stop_resp.json()
            assert stop_data["running"] is False
            assert stop_data["last_summary"] is not None
            assert stop_data["last_summary"]["frames_processed"] > 0
            assert saw_running_telemetry
            assert saw_preview
            assert saw_two_streams
