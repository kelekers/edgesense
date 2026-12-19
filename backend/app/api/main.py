"""FastAPI application for EdgeSense-Bench telemetry & Jetson Roofline sizing."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import AsyncIterator, Literal

from fastapi import FastAPI, HTTPException, Query, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from backend.app.api.bench_manager import LiveBenchManager
from backend.app.api.exporters import ExportFormat, serialize_benchmark_export
from backend.app.estimators.roofline import estimate_jetson_matrix
from backend.app.schemas.api import (
    BenchInjectFaultRequest,
    BenchResultsResponse,
    BenchStartRequest,
    BenchStatusResponse,
    HealthResponse,
    IncidentsListResponse,
)
from backend.app.schemas.jetson import JetsonSizingMatrixResponse, JetsonSizingRequest
from backend.app.schemas.telemetry import EmpiricalBenchmarkReport

bench_manager = LiveBenchManager()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    yield
    bench_manager.stop()


app = FastAPI(
    title="EdgeSense-Bench API",
    description=(
        "Empirical local multi-stream edge profiler (backend.app.engine) and "
        "decoupled NVIDIA Jetson analytical Roofline sizing solver (backend.app.estimators)."
    ),
    version="0.3.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health", response_model=HealthResponse, tags=["empirical-local"])
def get_health() -> HealthResponse:
    """Return active ONNX Runtime execution provider and local hardware device info."""
    return bench_manager.health()


@app.get("/api/bench/status", response_model=BenchStatusResponse, tags=["empirical-local"])
def get_bench_status() -> BenchStatusResponse:
    """Return current status of the live empirical multi-stream benchmark."""
    return bench_manager.status()


@app.post("/api/bench/start", response_model=BenchStatusResponse, tags=["empirical-local"])
def start_bench(request: BenchStartRequest | None = None) -> BenchStatusResponse:
    """Start live multi-stream empirical profiling (1-4 concurrent streams)."""
    cfg = request or BenchStartRequest()
    try:
        return bench_manager.start(cfg)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/bench/stop", response_model=BenchStatusResponse, tags=["empirical-local"])
def stop_bench() -> BenchStatusResponse:
    """Stop the active empirical multi-stream benchmark and return run summary."""
    return bench_manager.stop()


@app.post("/api/bench/inject", tags=["empirical-local"])
def inject_bench_fault(request: BenchInjectFaultRequest) -> dict[str, object]:
    """Dynamically inject or clear a live visual obstacle, motor vibration, or lens occlusion fault on one zone."""
    try:
        return bench_manager.inject_fault(request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/api/bench/incidents", response_model=IncidentsListResponse, tags=["empirical-local"])
def get_bench_incidents() -> IncidentsListResponse:
    """Return metadata for recently captured real ALERT keyframe incidents."""
    return bench_manager.list_incidents()


@app.get("/api/bench/incidents/{incident_id}/snapshot", tags=["empirical-local"])
def get_bench_incident_snapshot(incident_id: str) -> Response:
    """Return the exact captured JPEG keyframe bytes for a recorded ALERT incident."""
    jpeg_bytes = bench_manager.get_incident_snapshot(incident_id)
    if jpeg_bytes is None:
        raise HTTPException(status_code=404, detail="Incident snapshot not found.")
    return Response(
        content=jpeg_bytes,
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@app.get("/api/bench/results", response_model=BenchResultsResponse, tags=["empirical-local"])
def get_bench_results() -> BenchResultsResponse:
    """Return real saved empirical benchmark runs and recently completed live runs."""
    return bench_manager.get_results()


@app.get("/api/bench/export", tags=["empirical-local"])
def export_bench_results(
    format: ExportFormat = Query(default="md", description="Export format: md, csv, or json"),
    source: Literal["saved", "live"] = Query(
        default="saved", description="Run source: saved CLI report or session live runs"
    ),
) -> Response:
    """Export real empirical benchmark runs as Markdown, CSV, or JSON."""
    results = bench_manager.get_results()
    report: EmpiricalBenchmarkReport | None = None

    if source == "live" and results.live_runs:
        health = bench_manager.health()
        report = EmpiricalBenchmarkReport(
            created_at_utc=datetime.now(timezone.utc).isoformat(),
            host_cpu=health.device_name,
            execution_provider=health.execution_provider,
            runs=results.live_runs,
        )
    elif results.latest_report is not None and results.latest_report.runs:
        report = results.latest_report
    elif results.live_runs:
        health = bench_manager.health()
        report = EmpiricalBenchmarkReport(
            created_at_utc=datetime.now(timezone.utc).isoformat(),
            host_cpu=health.device_name,
            execution_provider=health.execution_provider,
            runs=results.live_runs,
        )

    if report is None or not report.runs:
        raise HTTPException(
            status_code=404,
            detail="No empirical benchmark runs available to export.",
        )

    content, media_type, filename = serialize_benchmark_export(report, format)
    return Response(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.post(
    "/api/jetson/estimate",
    response_model=JetsonSizingMatrixResponse,
    tags=["analytical-jetson-model"],
)
def post_jetson_estimate(request: JetsonSizingRequest) -> JetsonSizingMatrixResponse:
    """Delegate directly to the deterministic NVIDIA Jetson analytical Roofline solver."""
    return estimate_jetson_matrix(request)


@app.websocket("/ws/telemetry")
async def ws_telemetry(websocket: WebSocket) -> None:
    """Stream real-time JSON telemetry and optional throttled preview JPEG (<= 5 FPS, <= 480px)."""
    await websocket.accept()
    loop = asyncio.get_running_loop()
    sub = bench_manager.subscribe(loop)
    try:
        await websocket.send_json(bench_manager.initial_snapshot().model_dump())
        while True:
            try:
                payload = await asyncio.wait_for(sub.queue.get(), timeout=15.0)
                await websocket.send_json(payload)
            except asyncio.TimeoutError:
                await websocket.send_json(bench_manager.initial_snapshot().model_dump())
    except WebSocketDisconnect:
        pass
    finally:
        bench_manager.unsubscribe(sub)
