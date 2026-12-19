"""Publicly documented NVIDIA Jetson Orin hardware profiles for analytical sizing.

Specifications reflect official NVIDIA Jetson Orin Series datasheets:
- Dense INT8 TOPS = 0.5 * brochure sparse INT8 TOPS (structured 2:4 sparsity excluded).
- Dense FP16 Tensor TFLOPS = 0.5 * dense INT8 TOPS on Ampere Tensor Cores.
- NVDEC stream counts reflect official H.265 1080p30 hardware decode ceilings.
- Module pricing reflects approximate NVIDIA published 1k-unit / retail module USD references.
"""

from __future__ import annotations

from backend.app.schemas.jetson import JetsonHardwareProfile

JETSON_PROFILES: tuple[JetsonHardwareProfile, ...] = (
    JetsonHardwareProfile(
        profile_id="orin_nano_8gb",
        display_name="Jetson Orin Nano 8GB",
        architecture="NVIDIA Ampere (1024 CUDA cores, 32 Tensor cores)",
        peak_dense_int8_tops=20.0,
        peak_sparse_int8_tops=40.0,
        peak_dense_fp16_tflops=10.0,
        memory_bandwidth_gbps=68.0,
        nvdec_1080p30_streams=11,
        has_nvenc=False,
        nvenc_1080p30_streams=0,
        nvdla_cores=0,
        ram_gb=8.0,
        os_reserved_ram_gb=2.2,
        tdp_w=15.0,
        module_price_usd=299.0,
        industrial_system_eur=669.0,
        industrial_system_label="Orin Nano 8GB DevKit (DE Ref.)",
        hardware_notes=[
            "NO hardware NVENC video encoder and 0 NVDLA cores: re-encoding streams falls back to CPU x264 and all inference contends on GPU; prototype only.",
            "Specs reflect standard 15W module mode (20 dense / 40 sparse INT8 TOPS, 68 GB/s); Super 25W mode boosts clocks and memory bandwidth to 102 GB/s.",
        ],
    ),
    JetsonHardwareProfile(
        profile_id="orin_nx_16gb",
        display_name="Jetson Orin NX 16GB",
        architecture="NVIDIA Ampere (1024 CUDA cores, 32 Tensor cores, 2x NVDLA)",
        peak_dense_int8_tops=50.0,
        peak_sparse_int8_tops=100.0,
        peak_dense_fp16_tflops=25.0,
        memory_bandwidth_gbps=102.4,
        nvdec_1080p30_streams=18,
        has_nvenc=True,
        nvenc_1080p30_streams=12,
        nvdla_cores=2,
        ram_gb=16.0,
        os_reserved_ram_gb=2.5,
        tdp_w=25.0,
        module_price_usd=599.0,
        industrial_system_eur=1699.0,
        industrial_system_label="Fanless Industrial (e.g. reComputer J4012)",
        hardware_notes=[
            "Includes 2x NVDLA accelerators, hardware NVDEC (18x 1080p30 H.265), and hardware NVENC (12x 1080p30 H.265).",
            "Balanced cost-per-stream and watt-per-stream fanless 24/7 profile for 4-12 camera SME workcells.",
        ],
    ),
    JetsonHardwareProfile(
        profile_id="agx_orin_32gb",
        display_name="Jetson AGX Orin 32GB",
        architecture="NVIDIA Ampere (1792 CUDA cores, 56 Tensor cores, 2x NVDLA)",
        peak_dense_int8_tops=100.0,
        peak_sparse_int8_tops=200.0,
        peak_dense_fp16_tflops=50.0,
        memory_bandwidth_gbps=204.8,
        nvdec_1080p30_streams=22,
        has_nvenc=True,
        nvenc_1080p30_streams=14,
        nvdla_cores=2,
        ram_gb=32.0,
        os_reserved_ram_gb=3.0,
        tdp_w=40.0,
        module_price_usd=899.0,
        industrial_system_eur=2999.0,
        industrial_system_label="AGX Orin 32GB Industrial System",
        hardware_notes=[
            "256-bit LPDDR5 memory bus (204.8 GB/s) and 2x NVDLA cores provide ample headroom for concurrent high-res vision and audio pipelines.",
            "Supports hardware NVDEC (22x 1080p30 H.265) and NVENC (14x 1080p30 H.265).",
        ],
    ),
    JetsonHardwareProfile(
        profile_id="agx_orin_64gb",
        display_name="Jetson AGX Orin 64GB",
        architecture="NVIDIA Ampere (2048 CUDA cores, 64 Tensor cores, 2x NVDLA)",
        peak_dense_int8_tops=137.5,
        peak_sparse_int8_tops=275.0,
        peak_dense_fp16_tflops=68.75,
        memory_bandwidth_gbps=204.8,
        nvdec_1080p30_streams=24,
        has_nvenc=True,
        nvenc_1080p30_streams=16,
        nvdla_cores=2,
        ram_gb=64.0,
        os_reserved_ram_gb=3.2,
        tdp_w=60.0,
        module_price_usd=1599.0,
        industrial_system_eur=5235.0,
        industrial_system_label="AGX Orin 64GB Industrial System",
        hardware_notes=[
            "64 GB unified LPDDR5 and 2x NVDLA cores support multi-model ensembles, large vision backbones, and high-concurrency frame buffers.",
            "Highest Orin-family NVDEC capacity (24x 1080p30 H.265) with hardware NVENC (16x 1080p30 H.265).",
        ],
    ),
)

JETSON_PROFILE_MAP: dict[str, JetsonHardwareProfile] = {
    profile.profile_id: profile for profile in JETSON_PROFILES
}


def list_jetson_profiles() -> list[JetsonHardwareProfile]:
    """Return all Jetson profiles ordered from lowest to highest compute/RAM tier."""
    return list(JETSON_PROFILES)


def get_jetson_profile(profile_id: str) -> JetsonHardwareProfile:
    """Lookup a Jetson profile by its canonical profile_id."""
    if profile_id not in JETSON_PROFILE_MAP:
        valid = ", ".join(JETSON_PROFILE_MAP.keys())
        raise KeyError(f"Unknown Jetson profile '{profile_id}'. Valid profiles: {valid}")
    return JETSON_PROFILE_MAP[profile_id]
