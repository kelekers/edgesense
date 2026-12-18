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
        assert isinstance(data["available_providers"], list)


def test_jetson_estimate_delegates_to_roofline() -> None:
    with TestClient(app) as client:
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
        assert len(data["estimates"]) == 4
        assert data["recommended_profile_id"] == "orin_nano_8gb"
        nano = data["estimates"][0]
        assert nano["has_nvenc"] is False
        assert any("NVENC" in note for note in nano["hardware_notes"])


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
                elif msg["type"] == "preview":
                    saw_preview = True
                    assert msg["width"] <= 480
                    assert len(msg["jpeg_b64"]) > 100

            stop_resp = client.post("/api/bench/stop")
            assert stop_resp.status_code == 200
            stop_data = stop_resp.json()
            assert stop_data["running"] is False
            assert stop_data["last_summary"] is not None
            assert stop_data["last_summary"]["frames_processed"] > 0
            assert saw_running_telemetry
            assert saw_preview
