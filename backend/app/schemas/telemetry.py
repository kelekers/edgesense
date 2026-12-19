"""Pydantic v2 schemas for ROS2-aligned semantic telemetry and empirical benchmarks."""

from __future__ import annotations

from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, Field, computed_field

FusionState = Literal["NORMAL", "ALERT"]
ActionCode = Literal["HOLD_TRAJECTORY", "REDUCE_SPEED", "CONTINUE"]
EscalationGate = Literal["LOCAL_ONLY", "ESCALATE_SERVER"]
PrivacyBoundary = Literal["in_ram_pii_redacted"]


class SensorTrust(BaseModel):
    """Bounded per-modality sensor trust weights in [0.0, 1.0]."""

    vision: float = Field(ge=0.0, le=1.0)
    audio: float = Field(ge=0.0, le=1.0)


class DetectionItem(BaseModel):
    """Single vision detection in pixel XYXY coordinates."""

    label: str
    conf: float = Field(ge=0.0, le=1.0)
    bbox_xyxy: tuple[float, float, float, float]


class AudioMetrics(BaseModel):
    """Per-window audio DSP/anomaly metrics."""

    rms_db: float
    spectral_flux: float = Field(ge=0.0)
    zcr: float = Field(default=0.0, ge=0.0, le=1.0)
    anomaly_score: float = Field(ge=0.0)


class StageLatencyMs(BaseModel):
    """Measured wall-clock stage timings in milliseconds (via perf_counter_ns)."""

    decode_ms: float = Field(ge=0.0)
    preprocess_ms: float = Field(ge=0.0)
    infer_ms: float = Field(ge=0.0)
    fusion_ms: float = Field(ge=0.0)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def total_ms(self) -> float:
        return self.decode_ms + self.preprocess_ms + self.infer_ms + self.fusion_ms


class BandwidthMetrics(BaseModel):
    """Explicit bandwidth accounting comparing raw/H.264 streams vs filtered edge output."""

    raw_video_bps: float = Field(ge=0.0)
    encoded_h264_est_bps: float = Field(ge=0.0)
    raw_audio_bps: float = Field(ge=0.0)
    filtered_edge_bps: float = Field(ge=0.0)
    reduction_pct: float = Field(
        description="Bandwidth reduction vs uncompressed raw RGB + raw PCM audio (%)."
    )
    h264_reduction_pct: float = Field(
        description="Bandwidth reduction vs estimated H.264 video + raw PCM audio (%)."
    )
    json_bytes_sent: int = Field(default=0, ge=0)
    keyframe_bytes_sent: int = Field(default=0, ge=0)
    window_sec: float = Field(gt=0.0)
    h264_est_bps_per_stream: float = Field(default=1_500_000.0, gt=0.0)


class SemanticEventPayload(BaseModel):
    """ROS2-aligned semantic event payload emitted by the edge fusion engine."""

    schema_version: Literal["1.0-ros2-compat"] = "1.0-ros2-compat"
    event_id: str = Field(default_factory=lambda: str(uuid4()))
    timestamp_ns: int = Field(gt=0)
    stream_id: str
    fusion_state: FusionState
    triggers: list[str] = Field(default_factory=list)
    detections: list[DetectionItem] = Field(default_factory=list)
    audio_metrics: AudioMetrics
    recommended_action_code: ActionCode
    privacy_boundary: PrivacyBoundary = "in_ram_pii_redacted"
    sensor_trust: SensorTrust = Field(
        default_factory=lambda: SensorTrust(vision=1.0, audio=1.0)
    )
    uncertainty_score: float = Field(default=0.0, ge=0.0, le=1.0)
    escalation_gate: EscalationGate = "LOCAL_ONLY"
    payload_bytes: int = Field(default=0, ge=0)

    def serialize_exact(self) -> tuple[SemanticEventPayload, bytes]:
        """Serialize to UTF-8 JSON bytes with payload_bytes matching exact wire size."""
        current = self.model_copy(update={"payload_bytes": 0})
        encoded = current.model_dump_json().encode("utf-8")
        for _ in range(3):
            size = len(encoded)
            if current.payload_bytes == size:
                return current, encoded
            current = current.model_copy(update={"payload_bytes": size})
            encoded = current.model_dump_json().encode("utf-8")
        return current, encoded


class StreamStateDurations(BaseModel):
    """Wall-clock seconds a stream spent in NORMAL and ALERT fusion states."""

    normal_sec: float = Field(ge=0.0)
    alert_sec: float = Field(ge=0.0)


class BenchmarkRunSummary(BaseModel):
    """Empirical metrics collected for a single stream-count benchmark run."""

    measurement_source: Literal["empirical_local"] = "empirical_local"
    num_streams: int = Field(ge=1, le=4)
    duration_sec: float = Field(gt=0.0)
    model_path: str
    model_precision: Literal["fp32", "fp16"]
    execution_provider: str
    audio_mode: Literal["dsp", "autoencoder"] = "dsp"
    frames_processed: int = Field(ge=0)
    audio_chunks_processed: int = Field(ge=0)
    events_emitted: int = Field(ge=0)
    alert_events: int = Field(ge=0)
    alert_event_share: float | None = Field(default=None, ge=0.0, le=1.0)
    achieved_total_fps: float = Field(ge=0.0)
    achieved_per_stream_fps: float = Field(ge=0.0)
    mean_latency_ms: StageLatencyMs
    p50_total_latency_ms: float | None = Field(default=None, ge=0.0)
    p95_total_latency_ms: float = Field(ge=0.0)
    p99_total_latency_ms: float | None = Field(default=None, ge=0.0)
    overdue_frames: int = Field(default=0, ge=0)
    stream_state_seconds: dict[str, StreamStateDurations] = Field(default_factory=dict)
    keyframes_sent: int = Field(default=0, ge=0)
    keyframe_bytes_sent: int = Field(default=0, ge=0)
    bandwidth: BandwidthMetrics


class EmpiricalBenchmarkReport(BaseModel):
    """Collection of empirical benchmark runs saved to JSON/CSV."""

    measurement_source: Literal["empirical_local"] = "empirical_local"
    created_at_utc: str
    host_cpu: str
    execution_provider: str
    runs: list[BenchmarkRunSummary]
