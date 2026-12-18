"""FastAPI application for EdgeSense-Bench telemetry & Jetson Roofline sizing."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from backend.app.api.bench_manager import LiveBenchManager
from backend.app.estimators.roofline import estimate_jetson_matrix
from backend.app.schemas.api import (
    BenchResultsResponse,
    BenchStartRequest,
    BenchStatusResponse,
    HealthResponse,
)
from backend.app.schemas.jetson import JetsonSizingMatrixResponse, JetsonSizingRequest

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


@app.get("/api/bench/results", response_model=BenchResultsResponse, tags=["empirical-local"])
def get_bench_results() -> BenchResultsResponse:
    """Return real saved empirical benchmark runs and recently completed live runs."""
    return bench_manager.get_results()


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
