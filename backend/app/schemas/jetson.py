"""Pydantic v2 schemas for deterministic NVIDIA Jetson analytical Roofline sizing.

Epistemically decoupled from `backend.app.engine` (empirical local profiler).
All outputs in this module represent analytical hardware capacity models, never
measured live device telemetry.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

ResolutionPreset = Literal["480p", "640x640", "720p", "1080p", "4K"]
InferencePrecision = Literal["INT8", "FP16"]
AudioProcessingMode = Literal["dsp", "tiny_ae"]
DeploymentMode = Literal["industrial_24_7", "theoretical_roofline"]
BottleneckType = Literal["DECODE_BOUND", "COMPUTE_BOUND", "MEMORY_BOUND"]
EpistemicLabel = Literal["ANALYTICAL_ROOFLINE_ESTIMATE"]

RESOLUTION_DIMENSIONS: dict[ResolutionPreset, tuple[int, int]] = {
    "480p": (640, 480),
    "640x640": (640, 640),
    "720p": (1280, 720),
    "1080p": (1920, 1080),
    "4K": (3840, 2160),
}


class JetsonSizingRequest(BaseModel):
    """Input workload parameters for Jetson analytical capacity sizing."""

    resolution: ResolutionPreset = Field(
        default="1080p",
        description="Per-camera decoded video resolution preset.",
    )
    target_fps: float = Field(
        default=15.0,
        gt=0.0,
        le=120.0,
        description="Target per-camera processing frame rate (FPS).",
    )
    num_cameras: int = Field(
        default=4,
        ge=1,
        le=64,
        description="Requested number of concurrent video camera streams.",
    )
    num_mics: int = Field(
        default=4,
        ge=0,
        le=64,
        description="Requested number of concurrent 16kHz microphone streams.",
    )
    model_gflops: float = Field(
        default=8.7,
        gt=0.0,
        le=500.0,
        description="Per-frame vision model compute cost in GFLOPs (e.g., 8.7 for YOLOv8n 640x640).",
    )
    precision: InferencePrecision = Field(
        default="INT8",
        description="TensorRT inference precision (INT8 or FP16).",
    )
    effective_utilization: float = Field(
        default=0.35,
        ge=0.30,
        le=0.45,
        description="Realistic sustained compute utilization factor (0.30-0.45), not brochure peak TOPS.",
    )
    audio_mode: AudioProcessingMode = Field(
        default="dsp",
        description="Audio anomaly detection mode: lightweight CPU 'dsp' or neural 'tiny_ae'.",
    )
    deployment_mode: DeploymentMode = Field(
        default="industrial_24_7",
        description=(
            "Sizing regime: 'industrial_24_7' applies 80% safe RAM ceiling, 3.2 GB stack + "
            "0.45 GB/stream overhead, fanless thermal/pipeline derating, and no-NVENC/no-DLA "
            "penalties; 'theoretical_roofline' preserves pure datasheet upper-bound behavior."
        ),
    )


class JetsonHardwareProfile(BaseModel):
    """Publicly documented NVIDIA Jetson Orin hardware module specifications."""

    profile_id: str = Field(..., min_length=1)
    display_name: str = Field(..., min_length=1)
    architecture: str = Field(default="NVIDIA Ampere (Orin)")
    peak_dense_int8_tops: float = Field(
        ...,
        gt=0.0,
        description="Dense INT8 Tensor Core + DLA throughput (TOPS), excluding 2x sparsity inflation.",
    )
    peak_sparse_int8_tops: float = Field(
        ...,
        gt=0.0,
        description="Brochure sparse INT8 TOPS (reference only; never used directly for sizing).",
    )
    peak_dense_fp16_tflops: float = Field(
        ...,
        gt=0.0,
        description="Dense FP16 Tensor Core throughput (TFLOPS).",
    )
    memory_bandwidth_gbps: float = Field(..., gt=0.0)
    nvdec_1080p30_streams: int = Field(..., ge=1)
    has_nvenc: bool = Field(...)
    nvenc_1080p30_streams: int = Field(..., ge=0)
    nvdla_cores: int = Field(..., ge=0)
    ram_gb: float = Field(..., gt=0.0)
    os_reserved_ram_gb: float = Field(
        ...,
        gt=0.0,
        description="Unified RAM reserved for JetPack OS, CUDA/TRT runtime, and OOM safety margin.",
    )
    tdp_w: float = Field(..., gt=0.0)
    module_price_usd: float = Field(..., gt=0.0)
    industrial_system_eur: float = Field(
        ...,
        gt=0.0,
        description="Realistic German industrial fanless/devkit reference system price in EUR.",
    )
    industrial_system_label: str = Field(
        default="Industrial System",
        description="Reference industrial enclosure/devkit system description for EUR pricing.",
    )
    hardware_notes: list[str] = Field(default_factory=list)


class CeilingBreakdown(BaseModel):
    """Independent analytical ceilings for NVDEC, Compute Roofline, and Unified RAM."""

    decode_max_pairs: int = Field(..., ge=0)
    decode_utilization_pct: float = Field(..., ge=0.0)
    decode_capacity_1080p30_eq: float = Field(..., gt=0.0)
    decode_demand_1080p30_eq: float = Field(..., ge=0.0)

    compute_max_pairs: int = Field(..., ge=0)
    compute_utilization_pct: float = Field(..., ge=0.0)
    effective_gops: float = Field(..., gt=0.0)
    required_gops: float = Field(..., ge=0.0)
    bandwidth_roof_gops: float = Field(..., gt=0.0)
    compute_bandwidth_capped: bool = Field(default=False)

    memory_max_pairs: int = Field(..., ge=0)
    memory_utilization_pct: float = Field(..., ge=0.0)
    available_ram_gb: float = Field(..., gt=0.0)
    required_ram_gb: float = Field(..., ge=0.0)
    engine_ram_gb: float = Field(..., ge=0.0)
    ram_per_pair_gb: float = Field(..., gt=0.0)


class JetsonProfileEstimate(BaseModel):
    """Deterministic analytical capacity estimate for a single Jetson Orin profile."""

    epistemic_label: EpistemicLabel = "ANALYTICAL_ROOFLINE_ESTIMATE"
    deployment_mode: DeploymentMode = "industrial_24_7"
    profile_id: str
    display_name: str
    has_nvenc: bool
    nvdla_cores: int = Field(..., ge=0)
    ram_gb: float
    tdp_w: float
    module_price_usd: float
    industrial_system_eur: float
    industrial_system_label: str = ""
    memory_bandwidth_gbps: float

    requested_cameras: int
    requested_mics: int
    max_supported_pairs: int = Field(..., ge=0)
    feasible: bool
    primary_bottleneck: BottleneckType
    estimated_utilization_pct: float = Field(..., ge=0.0)

    watt_per_stream: float | None = Field(
        default=None,
        description="Module TDP divided by max_supported_pairs (None if 0 pairs supported).",
    )
    cost_per_stream_usd: float | None = Field(
        default=None,
        description="Approximate module USD MSRP divided by max_supported_pairs (None if 0 pairs supported).",
    )
    cost_per_stream_eur: float | None = Field(
        default=None,
        description="Industrial system EUR price divided by max_supported_pairs (None if 0 pairs supported).",
    )
    deployment_badge: str = Field(
        default="",
        description="Concise hardware readiness badge for the active deployment mode.",
    )
    ceilings: CeilingBreakdown
    hardware_notes: list[str] = Field(default_factory=list)


class JetsonSizingMatrixResponse(BaseModel):
    """Full analytical sizing matrix across all supported Jetson Orin profiles."""

    epistemic_label: EpistemicLabel = "ANALYTICAL_ROOFLINE_ESTIMATE"
    request: JetsonSizingRequest
    estimates: list[JetsonProfileEstimate]
    recommended_profile_id: str | None = Field(
        default=None,
        description="Lowest-cost Jetson profile capable of sustaining the requested workload.",
    )
