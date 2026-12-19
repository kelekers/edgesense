"""Pydantic v2 schemas for FastAPI REST endpoints and WebSocket telemetry."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from backend.app.schemas.telemetry import (
    ActionCode,
    AudioMetrics,
    BandwidthMetrics,
    BenchmarkRunSummary,
    EmpiricalBenchmarkReport,
    EscalationGate,
    FusionState,
    SemanticEventPayload,
    SensorTrust,
    StageLatencyMs,
)


class HealthResponse(BaseModel):
    """Local empirical profiler health and hardware execution status."""

    status: Literal["ok"] = "ok"
    measurement_source: Literal["empirical_local"] = "empirical_local"
    execution_provider: str
    device_name: str
    available_providers: list[str]
    model_loaded: bool
    model_path: str | None = None
    bench_running: bool
    active_num_streams: int | None = None


class BenchStartRequest(BaseModel):
    """Configuration payload to start a live empirical multi-stream run."""

    num_streams: int = Field(default=1, ge=1, le=4)
    precision: Literal["fp32", "fp16"] = "fp16"
    audio_mode: Literal["dsp", "autoencoder"] = "dsp"
    include_preview: bool = True
    preview_max_fps: float = Field(default=5.0, gt=0.0, le=5.0)
    preview_max_width: int = Field(default=480, ge=160, le=480)


class BenchInjectFaultRequest(BaseModel):
    """Request to dynamically inject or clear a live anomaly on one workcell zone."""

    stream_id: str = Field(pattern=r"^cam_0[1-4]$")
    fault_type: Literal["visual_obstacle", "motor_vibration", "occlusion", "clear"]
    duration_sec: float = Field(default=3.2, ge=0.5, le=15.0)


class BenchStatusResponse(BaseModel):
    """Current live benchmark run status."""

    measurement_source: Literal["empirical_local"] = "empirical_local"
    running: bool
    run_id: str | None = None
    num_streams: int | None = None
    precision: Literal["fp32", "fp16"] | None = None
    audio_mode: Literal["dsp", "autoencoder"] | None = None
    execution_provider: str
    device_name: str
    elapsed_sec: float = Field(default=0.0, ge=0.0)
    frames_processed: int = Field(default=0, ge=0)
    last_summary: BenchmarkRunSummary | None = None


class BenchResultsResponse(BaseModel):
    """Real saved empirical benchmark runs plus recently completed live runs."""

    measurement_source: Literal["empirical_local"] = "empirical_local"
    latest_report: EmpiricalBenchmarkReport | None = None
    live_runs: list[BenchmarkRunSummary] = Field(default_factory=list)
    available_files: list[str] = Field(default_factory=list)


class StreamLiveState(BaseModel):
    """Live per-stream fusion and anomaly state for the active multi-stream run."""

    stream_id: str
    zone_name: str = "Zone A"
    fusion_state: FusionState
    target_vision_fps: float = Field(ge=0.0)
    frames_processed: int = Field(ge=0)
    alert_events: int = Field(ge=0)
    recommended_action_code: ActionCode
    triggers: list[str] = Field(default_factory=list)
    detections_count: int = Field(ge=0)
    audio_metrics: AudioMetrics | None = None
    sensor_trust: SensorTrust = Field(
        default_factory=lambda: SensorTrust(vision=1.0, audio=1.0)
    )
    uncertainty_score: float = Field(default=0.0, ge=0.0, le=1.0)
    escalation_gate: EscalationGate = "LOCAL_ONLY"


class TelemetryMessage(BaseModel):
    """Real-time JSON telemetry frame emitted over /ws/telemetry (no image bytes)."""

    type: Literal["telemetry"] = "telemetry"
    measurement_source: Literal["empirical_local"] = "empirical_local"
    running: bool
    run_id: str | None = None
    timestamp_ns: int = Field(gt=0)
    elapsed_sec: float = Field(ge=0.0)
    num_streams: int = Field(ge=0, le=4)
    execution_provider: str
    device_name: str
    achieved_total_fps: float = Field(ge=0.0)
    achieved_per_stream_fps: float = Field(ge=0.0)
    frames_processed: int = Field(ge=0)
    audio_chunks_processed: int = Field(ge=0)
    events_emitted: int = Field(ge=0)
    alert_events: int = Field(ge=0)
    overall_fusion_state: FusionState
    latest_latency_ms: StageLatencyMs
    mean_latency_ms: StageLatencyMs
    p95_total_latency_ms: float = Field(ge=0.0)
    bandwidth: BandwidthMetrics
    streams: list[StreamLiveState] = Field(default_factory=list)
    audio_waveform: list[float] = Field(default_factory=list)
    latest_event: SemanticEventPayload | None = None


class PreviewFrameMessage(BaseModel):
    """Separate throttled JPEG preview frame (<= 5 FPS, <= 480px width)."""

    type: Literal["preview"] = "preview"
    measurement_source: Literal["empirical_local"] = "empirical_local"
    stream_id: str
    timestamp_ns: int = Field(gt=0)
    width: int = Field(ge=1, le=480)
    height: int = Field(ge=1)
    fusion_state: FusionState
    jpeg_b64: str


IncidentCause = Literal["visual_obstacle", "motor_vibration", "vision_occlusion", "safety_hold"]


class IncidentRecord(BaseModel):
    """Metadata for a captured real ALERT keyframe incident (image served via REST)."""

    incident_id: str
    event_id: str
    timestamp_ns: int = Field(gt=0)
    stream_id: str
    zone_name: str
    cause: IncidentCause
    summary: str
    recommended_action_code: ActionCode
    triggers: list[str] = Field(default_factory=list)
    payload_bytes: int = Field(ge=0)
    keyframe_bytes: int = Field(ge=0)
    snapshot_url: str


class IncidentEventMessage(BaseModel):
    """Lightweight WebSocket notification emitted when an incident keyframe is captured."""

    type: Literal["incident"] = "incident"
    measurement_source: Literal["empirical_local"] = "empirical_local"
    incident: IncidentRecord


class IncidentsListResponse(BaseModel):
    """List of recently captured real ALERT incident snapshots from the current session."""

    measurement_source: Literal["empirical_local"] = "empirical_local"
    incidents: list[IncidentRecord] = Field(default_factory=list)
