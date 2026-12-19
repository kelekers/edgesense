"""Deterministic analytical Roofline capacity solver for NVIDIA Jetson Orin modules.

Completely decoupled from `backend.app.engine` (empirical local profiler).
Computes three independent hardware ceilings:
  1. Decode Ceiling (NVDEC pixel-rate equivalence vs 1080p30 hardware spec)
  2. Compute Ceiling (Roofline min(dense_peak * effective_utilization, BW * OI))
  3. Memory Ceiling (Unified LPDDR5 headroom after OS, TRT engine, and frame buffers)
"""

from __future__ import annotations

import math

from backend.app.estimators.jetson_profiles import get_jetson_profile, list_jetson_profiles
from backend.app.schemas.jetson import (
    RESOLUTION_DIMENSIONS,
    AudioProcessingMode,
    BottleneckType,
    CeilingBreakdown,
    InferencePrecision,
    JetsonHardwareProfile,
    JetsonProfileEstimate,
    JetsonSizingMatrixResponse,
    JetsonSizingRequest,
)

REFERENCE_1080P30_PIXELS_PER_SEC: float = float(1920 * 1080 * 30)
BYTES_PER_GIB: float = float(1024**3)
FEASIBILITY_EPSILON: float = 1e-9

# Deterministic Industrial 24/7 Safe operating constraints (fanless IP65, ROS 2 + DeepStream)
INDUSTRIAL_SAFE_RAM_FRACTION: float = 0.80
INDUSTRIAL_STACK_BASE_RAM_GB: float = 3.2
# At 1080p @ 15 FPS, 15 RGBA ring frames (~0.116 GB) + 0.334 GB tracking/scene-graph = 0.45 GB/stream.
INDUSTRIAL_STREAM_CONTEXT_RAM_GB: float = 0.334
INDUSTRIAL_FANLESS_THERMAL_FACTOR: float = 0.75
INDUSTRIAL_PIPELINE_DECODE_FACTOR: float = 0.45
INDUSTRIAL_PIPELINE_COMPUTE_FACTOR: float = 0.65
INDUSTRIAL_NO_NVENC_DECODE_PENALTY: float = 0.65
INDUSTRIAL_NO_NVDLA_DECODE_PENALTY: float = 0.80
INDUSTRIAL_NO_NVENC_COMPUTE_PENALTY: float = 0.75
INDUSTRIAL_NO_NVDLA_COMPUTE_PENALTY: float = 0.75

# Typical TensorRT fused CNN operational intensity (OPs / byte) for Roofline BW cap.
OPERATIONAL_INTENSITY_OPS_PER_BYTE: dict[InferencePrecision, float] = {
    "INT8": 250.0,
    "FP16": 125.0,
}

# Weight + activation workspace multiplier relative to INT8 TensorRT engines.
PRECISION_MEMORY_MULTIPLIER: dict[InferencePrecision, float] = {
    "INT8": 1.0,
    "FP16": 1.75,
}

# Per-mic compute (GOPS equivalent) and RAM overhead by audio mode.
AUDIO_GOPS_PER_MIC: dict[AudioProcessingMode, float] = {
    "dsp": 0.05,
    "tiny_ae": 1.0,
}
AUDIO_ENGINE_RAM_GB: dict[AudioProcessingMode, float] = {
    "dsp": 0.02,
    "tiny_ae": 0.15,
}
AUDIO_RAM_PER_MIC_GB: dict[AudioProcessingMode, float] = {
    "dsp": 0.015,
    "tiny_ae": 0.030,
}


def _classify_bottleneck(
    *,
    feasible: bool,
    decode_util_pct: float,
    compute_util_pct: float,
    memory_util_pct: float,
    decode_max_f: float,
    compute_max_f: float,
    memory_max_f: float,
) -> BottleneckType:
    """Identify the primary limiting ceiling deterministically."""
    if not feasible:
        util_map: list[tuple[float, BottleneckType]] = [
            (decode_util_pct, "DECODE_BOUND"),
            (compute_util_pct, "COMPUTE_BOUND"),
            (memory_util_pct, "MEMORY_BOUND"),
        ]
        # Highest utilization percentage dominates when workload exceeds capacity.
        return max(util_map, key=lambda item: item[0])[1]

    ceiling_map: list[tuple[float, BottleneckType]] = [
        (decode_max_f, "DECODE_BOUND"),
        (compute_max_f, "COMPUTE_BOUND"),
        (memory_max_f, "MEMORY_BOUND"),
    ]
    # Tightest continuous stream-pair ceiling governs scaling headroom.
    return min(ceiling_map, key=lambda item: item[0])[1]


def estimate_jetson_profile(
    profile: JetsonHardwareProfile,
    request: JetsonSizingRequest,
) -> JetsonProfileEstimate:
    """Solve deterministic decode, compute, and memory ceilings for one Jetson profile."""
    width, height = RESOLUTION_DIMENSIONS[request.resolution]
    is_industrial = request.deployment_mode == "industrial_24_7"
    missing_nvenc = (not profile.has_nvenc) or profile.nvenc_1080p30_streams == 0
    missing_nvdla = profile.nvdla_cores == 0

    # 1. Decode Ceiling (NVDEC hardware block, derated for fanless 24/7 multi-stage pipelines)
    per_camera_1080p30_eq = (width * height * request.target_fps) / REFERENCE_1080P30_PIXELS_PER_SEC
    decode_derating = 1.0
    if is_industrial:
        decode_derating = INDUSTRIAL_FANLESS_THERMAL_FACTOR * INDUSTRIAL_PIPELINE_DECODE_FACTOR
        if missing_nvenc:
            decode_derating *= INDUSTRIAL_NO_NVENC_DECODE_PENALTY
        if missing_nvdla:
            decode_derating *= INDUSTRIAL_NO_NVDLA_DECODE_PENALTY

    decode_capacity_eq = float(profile.nvdec_1080p30_streams) * decode_derating
    decode_max_pairs_f = decode_capacity_eq / per_camera_1080p30_eq
    decode_max_pairs = int(math.floor(decode_max_pairs_f + FEASIBILITY_EPSILON))
    decode_demand_eq = request.num_cameras * per_camera_1080p30_eq
    decode_util_pct = (decode_demand_eq / decode_capacity_eq) * 100.0

    # 2. Compute Ceiling (Roofline: dense Tensor Core effective utilization vs BW roof)
    peak_dense_gops = (
        profile.peak_dense_int8_tops * 1000.0
        if request.precision == "INT8"
        else profile.peak_dense_fp16_tflops * 1000.0
    )
    compute_derating = 1.0
    if is_industrial:
        compute_derating = INDUSTRIAL_FANLESS_THERMAL_FACTOR * INDUSTRIAL_PIPELINE_COMPUTE_FACTOR
        if missing_nvenc:
            compute_derating *= INDUSTRIAL_NO_NVENC_COMPUTE_PENALTY
        if missing_nvdla:
            compute_derating *= INDUSTRIAL_NO_NVDLA_COMPUTE_PENALTY

    compute_roof_gops = peak_dense_gops * request.effective_utilization * compute_derating
    bandwidth_roof_gops = (
        profile.memory_bandwidth_gbps
        * OPERATIONAL_INTENSITY_OPS_PER_BYTE[request.precision]
        * (INDUSTRIAL_FANLESS_THERMAL_FACTOR if is_industrial else 1.0)
    )
    compute_bandwidth_capped = bandwidth_roof_gops < compute_roof_gops
    effective_gops = min(compute_roof_gops, bandwidth_roof_gops)

    per_camera_gops = request.model_gflops * request.target_fps
    per_mic_gops = AUDIO_GOPS_PER_MIC[request.audio_mode]
    per_pair_gops = per_camera_gops + per_mic_gops

    compute_max_pairs_f = effective_gops / per_pair_gops
    compute_max_pairs = int(math.floor(compute_max_pairs_f + FEASIBILITY_EPSILON))
    required_gops = request.num_cameras * per_camera_gops + request.num_mics * per_mic_gops
    compute_util_pct = (required_gops / effective_gops) * 100.0

    # 3. Memory Ceiling (Unified LPDDR5 RAM: OS/stack + TRT engine + per-stream buffers)
    vision_engine_ram_gb = (0.35 + 0.015 * request.model_gflops) * PRECISION_MEMORY_MULTIPLIER[
        request.precision
    ]
    engine_ram_gb = vision_engine_ram_gb + AUDIO_ENGINE_RAM_GB[request.audio_mode]

    frame_surface_gb = (width * height * 4.0) / BYTES_PER_GIB
    ring_buffer_frames = 12.0 + 0.2 * request.target_fps
    if is_industrial:
        safe_ram_ceiling_gb = INDUSTRIAL_SAFE_RAM_FRACTION * profile.ram_gb
        available_ram_gb = max(0.01, safe_ram_ceiling_gb - INDUSTRIAL_STACK_BASE_RAM_GB)
        ram_per_camera_gb = INDUSTRIAL_STREAM_CONTEXT_RAM_GB + ring_buffer_frames * frame_surface_gb
    else:
        available_ram_gb = profile.ram_gb - profile.os_reserved_ram_gb
        ram_per_camera_gb = 0.08 + ring_buffer_frames * frame_surface_gb

    ram_per_mic_gb = AUDIO_RAM_PER_MIC_GB[request.audio_mode]
    ram_per_pair_gb = ram_per_camera_gb + ram_per_mic_gb

    stream_ram_headroom_gb = max(0.0, available_ram_gb - engine_ram_gb)
    memory_max_pairs_f = stream_ram_headroom_gb / ram_per_pair_gb
    memory_max_pairs = int(math.floor(memory_max_pairs_f + FEASIBILITY_EPSILON))
    required_ram_gb = (
        engine_ram_gb
        + request.num_cameras * ram_per_camera_gb
        + request.num_mics * ram_per_mic_gb
    )
    memory_util_pct = (required_ram_gb / available_ram_gb) * 100.0

    # Aggregate results
    max_supported_pairs = min(decode_max_pairs, compute_max_pairs, memory_max_pairs)
    estimated_util_pct = max(decode_util_pct, compute_util_pct, memory_util_pct)
    feasible = (
        decode_util_pct <= 100.0 + FEASIBILITY_EPSILON
        and compute_util_pct <= 100.0 + FEASIBILITY_EPSILON
        and memory_util_pct <= 100.0 + FEASIBILITY_EPSILON
    )
    primary_bottleneck = _classify_bottleneck(
        feasible=feasible,
        decode_util_pct=decode_util_pct,
        compute_util_pct=compute_util_pct,
        memory_util_pct=memory_util_pct,
        decode_max_f=decode_max_pairs_f,
        compute_max_f=compute_max_pairs_f,
        memory_max_f=memory_max_pairs_f,
    )

    watt_per_stream = (
        round(profile.tdp_w / max_supported_pairs, 3) if max_supported_pairs > 0 else None
    )
    cost_per_stream_usd = (
        round(profile.module_price_usd / max_supported_pairs, 2)
        if max_supported_pairs > 0
        else None
    )
    cost_per_stream_eur = (
        round(profile.industrial_system_eur / max_supported_pairs, 2)
        if max_supported_pairs > 0
        else None
    )

    if is_industrial:
        if missing_nvenc or missing_nvdla:
            deployment_badge = "No HW NVENC / No DLA · Prototype Only"
        else:
            deployment_badge = f"{profile.nvdla_cores}x NVDLA · HW NVENC · Fanless 24/7"
    else:
        if missing_nvenc:
            deployment_badge = "No HW NVENC · CPU encode fallback"
        else:
            deployment_badge = f"{profile.nvdla_cores}x NVDLA · HW NVENC · Module MSRP"

    notes = list(profile.hardware_notes)
    if is_industrial:
        notes.append(
            f"Industrial 24/7 Safe mode: 80% RAM ceiling ({INDUSTRIAL_SAFE_RAM_FRACTION * profile.ram_gb:.1f} GB), "
            f"3.2 GB OS+ROS2+DeepStream stack, ~0.45 GB/stream context, and fanless IP65 thermal/pipeline derating."
        )
        if missing_nvenc or missing_nvdla:
            notes.append(
                "No HW NVENC / No DLA penalty applied (CPU x264 fallback and GPU-only contention); Prototype Only."
            )
    if compute_bandwidth_capped:
        notes.append(
            f"Compute ceiling is Roofline memory-bandwidth limited at {bandwidth_roof_gops:.0f} GOPS "
            f"({profile.memory_bandwidth_gbps:.1f} GB/s bus)."
        )
    if request.audio_mode == "tiny_ae":
        notes.append(
            "Audio mode 'tiny_ae' reserves additional neural compute (1.0 GOPS/mic) and TensorRT context RAM."
        )
    if not feasible:
        notes.append(
            f"Requested load ({request.num_cameras} cam, {request.num_mics} mic @ {request.resolution} "
            f"{request.target_fps:g} FPS) exceeds capacity (max {max_supported_pairs} pairs; {primary_bottleneck})."
        )

    ceilings = CeilingBreakdown(
        decode_max_pairs=decode_max_pairs,
        decode_utilization_pct=round(decode_util_pct, 2),
        decode_capacity_1080p30_eq=round(decode_capacity_eq, 3),
        decode_demand_1080p30_eq=round(decode_demand_eq, 3),
        compute_max_pairs=compute_max_pairs,
        compute_utilization_pct=round(compute_util_pct, 2),
        effective_gops=round(effective_gops, 2),
        required_gops=round(required_gops, 2),
        bandwidth_roof_gops=round(bandwidth_roof_gops, 2),
        compute_bandwidth_capped=compute_bandwidth_capped,
        memory_max_pairs=memory_max_pairs,
        memory_utilization_pct=round(memory_util_pct, 2),
        available_ram_gb=round(available_ram_gb, 3),
        required_ram_gb=round(required_ram_gb, 3),
        engine_ram_gb=round(engine_ram_gb, 3),
        ram_per_pair_gb=round(ram_per_pair_gb, 4),
    )

    return JetsonProfileEstimate(
        deployment_mode=request.deployment_mode,
        profile_id=profile.profile_id,
        display_name=profile.display_name,
        has_nvenc=profile.has_nvenc,
        nvdla_cores=profile.nvdla_cores,
        ram_gb=profile.ram_gb,
        tdp_w=profile.tdp_w,
        module_price_usd=profile.module_price_usd,
        industrial_system_eur=profile.industrial_system_eur,
        industrial_system_label=profile.industrial_system_label,
        memory_bandwidth_gbps=profile.memory_bandwidth_gbps,
        requested_cameras=request.num_cameras,
        requested_mics=request.num_mics,
        max_supported_pairs=max_supported_pairs,
        feasible=feasible,
        primary_bottleneck=primary_bottleneck,
        estimated_utilization_pct=round(estimated_util_pct, 2),
        watt_per_stream=watt_per_stream,
        cost_per_stream_usd=cost_per_stream_usd,
        cost_per_stream_eur=cost_per_stream_eur,
        deployment_badge=deployment_badge,
        ceilings=ceilings,
        hardware_notes=notes,
    )


def estimate_jetson_by_id(
    profile_id: str,
    request: JetsonSizingRequest,
) -> JetsonProfileEstimate:
    """Solve deterministic analytical ceilings for a Jetson profile by ID."""
    return estimate_jetson_profile(get_jetson_profile(profile_id), request)


def estimate_jetson_matrix(
    request: JetsonSizingRequest,
) -> JetsonSizingMatrixResponse:
    """Evaluate all four Jetson Orin hardware profiles for the requested workload."""
    estimates = [
        estimate_jetson_profile(profile, request) for profile in list_jetson_profiles()
    ]
    feasible_estimates = [est for est in estimates if est.feasible]
    if not feasible_estimates:
        recommended = None
    elif request.deployment_mode == "industrial_24_7":
        # Prefer production-qualified 24/7 profiles (HW NVENC + NVDLA) over Prototype Only devkits.
        prod_feasible = [
            est for est in feasible_estimates if est.has_nvenc and est.nvdla_cores > 0
        ]
        pool = prod_feasible if prod_feasible else feasible_estimates
        recommended = min(pool, key=lambda est: est.industrial_system_eur).profile_id
    else:
        recommended = min(feasible_estimates, key=lambda est: est.module_price_usd).profile_id

    return JetsonSizingMatrixResponse(
        request=request,
        estimates=estimates,
        recommended_profile_id=recommended,
    )
