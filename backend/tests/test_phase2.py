"""Phase 2 pytest suite: Jetson schemas, profiles, Roofline solver, monotonicity, and edge cases."""

from __future__ import annotations

import ast
from pathlib import Path

import pytest
from pydantic import ValidationError

from backend.app.estimators.jetson_profiles import (
    JETSON_PROFILES,
    get_jetson_profile,
    list_jetson_profiles,
)
from backend.app.estimators.roofline import (
    estimate_jetson_by_id,
    estimate_jetson_matrix,
)
from backend.app.schemas.jetson import JetsonSizingRequest


def test_decoupled_from_empirical_engine() -> None:
    """Phase 2 estimators and Jetson schemas must never import backend.app.engine."""
    repo_root = Path(__file__).resolve().parents[2]
    target_files = [
        repo_root / "backend" / "app" / "schemas" / "jetson.py",
        repo_root / "backend" / "app" / "estimators" / "__init__.py",
        repo_root / "backend" / "app" / "estimators" / "jetson_profiles.py",
        repo_root / "backend" / "app" / "estimators" / "roofline.py",
    ]
    for file_path in target_files:
        tree = ast.parse(file_path.read_text(encoding="utf-8"), filename=str(file_path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert not alias.name.startswith("backend.app.engine")
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert not node.module.startswith("backend.app.engine")


def test_request_schema_validation_bounds() -> None:
    """effective_utilization is bounded to 0.30-0.45 and inputs reject invalid values."""
    valid = JetsonSizingRequest(
        resolution="1080p",
        target_fps=15.0,
        num_cameras=4,
        num_mics=4,
        model_gflops=8.7,
        precision="INT8",
        effective_utilization=0.35,
        audio_mode="dsp",
    )
    assert valid.effective_utilization == 0.35

    with pytest.raises(ValidationError):
        JetsonSizingRequest(effective_utilization=0.25)
    with pytest.raises(ValidationError):
        JetsonSizingRequest(effective_utilization=0.50)
    with pytest.raises(ValidationError):
        JetsonSizingRequest(target_fps=0.0)
    with pytest.raises(ValidationError):
        JetsonSizingRequest(num_cameras=0)
    with pytest.raises(ValidationError):
        JetsonSizingRequest(model_gflops=-1.0)


def test_orin_nano_no_nvenc_warning_and_profile_inventory() -> None:
    """All four Orin profiles exist and Orin Nano 8GB explicitly flags missing NVENC."""
    profiles = list_jetson_profiles()
    profile_ids = [p.profile_id for p in profiles]
    assert profile_ids == [
        "orin_nano_8gb",
        "orin_nx_16gb",
        "agx_orin_32gb",
        "agx_orin_64gb",
    ]
    assert len(JETSON_PROFILES) == 4

    nano = get_jetson_profile("orin_nano_8gb")
    assert nano.has_nvenc is False
    assert nano.nvenc_1080p30_streams == 0
    assert nano.nvdla_cores == 0
    assert nano.industrial_system_eur == 669.0
    assert nano.module_price_usd == 299.0
    assert any("NVENC" in note.upper() and "NO" in note.upper() for note in nano.hardware_notes)

    expected_industrial_eur = {
        "orin_nx_16gb": 1699.0,
        "agx_orin_32gb": 2999.0,
        "agx_orin_64gb": 5235.0,
    }
    for higher_id, eur_price in expected_industrial_eur.items():
        prof = get_jetson_profile(higher_id)
        assert prof.has_nvenc is True
        assert prof.nvenc_1080p30_streams > 0
        assert prof.nvdla_cores == 2
        assert prof.industrial_system_eur == eur_price

    nano_est = estimate_jetson_by_id("orin_nano_8gb", JetsonSizingRequest())
    assert nano_est.epistemic_label == "ANALYTICAL_ROOFLINE_ESTIMATE"
    assert nano_est.has_nvenc is False
    assert any("NVENC" in note.upper() for note in nano_est.hardware_notes)

    with pytest.raises(KeyError):
        get_jetson_profile("jetson_unknown")


def test_deterministic_output() -> None:
    """Repeated solver invocations produce byte-identical JSON."""
    req = JetsonSizingRequest(
        resolution="1080p",
        target_fps=20.0,
        num_cameras=6,
        num_mics=6,
        model_gflops=12.5,
        precision="FP16",
        effective_utilization=0.38,
        audio_mode="tiny_ae",
    )
    first = estimate_jetson_matrix(req).model_dump_json()
    second = estimate_jetson_matrix(req).model_dump_json()
    assert first == second


def test_monotonic_scaling_fps_and_streams() -> None:
    """Higher FPS, camera count, or mic count never lowers utilization or raises capacity."""
    fps_ladder = [5.0, 15.0, 30.0, 60.0]
    for profile in list_jetson_profiles():
        prev_util = -1.0
        prev_max_pairs = 10**9
        for fps in fps_ladder:
            est = estimate_jetson_by_id(
                profile.profile_id,
                JetsonSizingRequest(
                    resolution="1080p",
                    target_fps=fps,
                    num_cameras=4,
                    num_mics=4,
                    model_gflops=8.7,
                    precision="INT8",
                    effective_utilization=0.35,
                    audio_mode="dsp",
                ),
            )
            assert est.estimated_utilization_pct >= prev_util
            assert est.max_supported_pairs <= prev_max_pairs
            prev_util = est.estimated_utilization_pct
            prev_max_pairs = est.max_supported_pairs

    cam_ladder = [1, 2, 4, 8, 16]
    for profile in list_jetson_profiles():
        prev_util = -1.0
        for cams in cam_ladder:
            est = estimate_jetson_by_id(
                profile.profile_id,
                JetsonSizingRequest(
                    resolution="1080p",
                    target_fps=15.0,
                    num_cameras=cams,
                    num_mics=cams,
                    model_gflops=8.7,
                    precision="INT8",
                    effective_utilization=0.35,
                    audio_mode="dsp",
                ),
            )
            assert est.estimated_utilization_pct >= prev_util
            assert est.ceilings.decode_utilization_pct > 0.0
            assert est.ceilings.compute_utilization_pct > 0.0
            assert est.ceilings.memory_utilization_pct > 0.0
            prev_util = est.estimated_utilization_pct

    # Increasing mic count never lowers compute or memory utilization.
    mic_ladder = [0, 2, 4, 8]
    prev_compute_u = -1.0
    prev_mem_u = -1.0
    for mics in mic_ladder:
        est = estimate_jetson_by_id(
            "orin_nano_8gb",
            JetsonSizingRequest(num_cameras=2, num_mics=mics, audio_mode="tiny_ae"),
        )
        assert est.ceilings.compute_utilization_pct >= prev_compute_u
        assert est.ceilings.memory_utilization_pct >= prev_mem_u
        prev_compute_u = est.ceilings.compute_utilization_pct
        prev_mem_u = est.ceilings.memory_utilization_pct


def test_monotonic_precision_utilization_and_audio_mode() -> None:
    """FP16 vs INT8, higher utilization factor, and tiny_ae vs dsp behave monotonically."""
    int8_est = estimate_jetson_by_id(
        "orin_nx_16gb",
        JetsonSizingRequest(precision="INT8", model_gflops=25.0, target_fps=30.0),
    )
    fp16_est = estimate_jetson_by_id(
        "orin_nx_16gb",
        JetsonSizingRequest(precision="FP16", model_gflops=25.0, target_fps=30.0),
    )
    assert fp16_est.ceilings.compute_max_pairs <= int8_est.ceilings.compute_max_pairs
    assert fp16_est.ceilings.memory_max_pairs <= int8_est.ceilings.memory_max_pairs
    assert fp16_est.ceilings.compute_utilization_pct > int8_est.ceilings.compute_utilization_pct

    low_util = estimate_jetson_by_id(
        "orin_nano_8gb",
        JetsonSizingRequest(effective_utilization=0.30, model_gflops=40.0, target_fps=30.0),
    )
    high_util = estimate_jetson_by_id(
        "orin_nano_8gb",
        JetsonSizingRequest(effective_utilization=0.45, model_gflops=40.0, target_fps=30.0),
    )
    assert high_util.ceilings.compute_max_pairs >= low_util.ceilings.compute_max_pairs
    assert high_util.ceilings.compute_utilization_pct <= low_util.ceilings.compute_utilization_pct

    dsp_est = estimate_jetson_by_id(
        "orin_nano_8gb",
        JetsonSizingRequest(audio_mode="dsp", num_cameras=4, num_mics=4),
    )
    ae_est = estimate_jetson_by_id(
        "orin_nano_8gb",
        JetsonSizingRequest(audio_mode="tiny_ae", num_cameras=4, num_mics=4),
    )
    assert ae_est.ceilings.required_gops > dsp_est.ceilings.required_gops
    assert ae_est.ceilings.required_ram_gb > dsp_est.ceilings.required_ram_gb
    assert any("tiny_ae" in note for note in ae_est.hardware_notes)


@pytest.mark.parametrize(
    "request_cfg",
    [
        JetsonSizingRequest(resolution="1080p", target_fps=15.0, model_gflops=8.7, precision="INT8", deployment_mode="industrial_24_7"),
        JetsonSizingRequest(resolution="1080p", target_fps=30.0, model_gflops=8.7, precision="INT8", deployment_mode="theoretical_roofline"),
        JetsonSizingRequest(resolution="640x640", target_fps=30.0, model_gflops=80.0, precision="FP16", deployment_mode="industrial_24_7"),
        JetsonSizingRequest(resolution="4K", target_fps=15.0, model_gflops=15.0, precision="INT8", deployment_mode="theoretical_roofline"),
        JetsonSizingRequest(resolution="4K", target_fps=5.0, model_gflops=10.0, precision="FP16", deployment_mode="industrial_24_7"),
    ],
)
def test_hardware_tier_capacity_ordering(request_cfg: JetsonSizingRequest) -> None:
    """AGX Orin 64GB >= AGX Orin 32GB >= Orin NX 16GB >= Orin Nano 8GB across all workloads."""
    matrix = estimate_jetson_matrix(request_cfg)
    by_id = {est.profile_id: est for est in matrix.estimates}
    nano = by_id["orin_nano_8gb"]
    nx = by_id["orin_nx_16gb"]
    agx32 = by_id["agx_orin_32gb"]
    agx64 = by_id["agx_orin_64gb"]

    assert agx64.max_supported_pairs >= agx32.max_supported_pairs >= nx.max_supported_pairs >= nano.max_supported_pairs
    assert agx64.ceilings.decode_max_pairs >= agx32.ceilings.decode_max_pairs >= nx.ceilings.decode_max_pairs >= nano.ceilings.decode_max_pairs
    assert agx64.ceilings.compute_max_pairs >= agx32.ceilings.compute_max_pairs >= nx.ceilings.compute_max_pairs >= nano.ceilings.compute_max_pairs
    assert agx64.ceilings.memory_max_pairs >= agx32.ceilings.memory_max_pairs >= nx.ceilings.memory_max_pairs >= nano.ceilings.memory_max_pairs


def test_all_three_bottleneck_classifications_and_oom_edge_case() -> None:
    """Explicitly trigger DECODE_BOUND, COMPUTE_BOUND, and MEMORY_BOUND regimes."""
    # 1. DECODE_BOUND: 4K @ 30 FPS with lightweight YOLOv8n INT8 (theoretical Roofline)
    decode_est = estimate_jetson_by_id(
        "orin_nano_8gb",
        JetsonSizingRequest(
            resolution="4K",
            target_fps=30.0,
            num_cameras=2,
            num_mics=2,
            model_gflops=8.7,
            precision="INT8",
            deployment_mode="theoretical_roofline",
        ),
    )
    assert decode_est.primary_bottleneck == "DECODE_BOUND"
    assert decode_est.max_supported_pairs == 2
    assert decode_est.feasible is True
    assert decode_est.watt_per_stream == pytest.approx(15.0 / 2, rel=1e-3)
    assert decode_est.cost_per_stream_usd == pytest.approx(299.0 / 2, rel=1e-3)

    # 2. COMPUTE_BOUND: Heavy 80 GFLOPs FP16 model at 640x640 @ 30 FPS
    compute_est = estimate_jetson_by_id(
        "orin_nano_8gb",
        JetsonSizingRequest(
            resolution="640x640",
            target_fps=30.0,
            num_cameras=4,
            num_mics=4,
            model_gflops=80.0,
            precision="FP16",
            effective_utilization=0.35,
            deployment_mode="theoretical_roofline",
        ),
    )
    assert compute_est.primary_bottleneck == "COMPUTE_BOUND"
    assert compute_est.feasible is False
    assert compute_est.estimated_utilization_pct > 100.0

    # 3. MEMORY_BOUND (feasible low-FPS 4K buffer-bound on 8GB Nano)
    mem_est = estimate_jetson_by_id(
        "orin_nano_8gb",
        JetsonSizingRequest(
            resolution="4K",
            target_fps=5.0,
            num_cameras=4,
            num_mics=4,
            model_gflops=8.7,
            precision="INT8",
            deployment_mode="theoretical_roofline",
        ),
    )
    assert mem_est.primary_bottleneck == "MEMORY_BOUND"
    assert mem_est.ceilings.memory_max_pairs < mem_est.ceilings.decode_max_pairs
    assert mem_est.ceilings.memory_max_pairs < mem_est.ceilings.compute_max_pairs

    # 4. Zero-capacity OOM edge case: massive FP16 model exceeds Nano 8GB usable RAM
    oom_est = estimate_jetson_by_id(
        "orin_nano_8gb",
        JetsonSizingRequest(
            resolution="4K",
            target_fps=1.0,
            num_cameras=1,
            num_mics=1,
            model_gflops=350.0,
            precision="FP16",
            deployment_mode="theoretical_roofline",
        ),
    )
    assert oom_est.max_supported_pairs == 0
    assert oom_est.feasible is False
    assert oom_est.primary_bottleneck == "MEMORY_BOUND"
    assert oom_est.watt_per_stream is None
    assert oom_est.cost_per_stream_usd is None
    assert oom_est.cost_per_stream_eur is None


def test_matrix_recommendation_picks_lowest_cost_feasible_or_none() -> None:
    """Matrix recommends lowest-cost feasible profile, or None when none can sustain load."""
    # Theoretical Roofline preserves pure datasheet upper-bound behavior
    light_matrix = estimate_jetson_matrix(
        JetsonSizingRequest(
            resolution="1080p",
            target_fps=15.0,
            num_cameras=4,
            num_mics=4,
            deployment_mode="theoretical_roofline",
        )
    )
    assert light_matrix.recommended_profile_id == "orin_nano_8gb"

    mid_matrix = estimate_jetson_matrix(
        JetsonSizingRequest(
            resolution="1080p",
            target_fps=30.0,
            num_cameras=14,
            num_mics=14,
            deployment_mode="theoretical_roofline",
        )
    )
    assert mid_matrix.recommended_profile_id == "orin_nx_16gb"

    impossible_matrix = estimate_jetson_matrix(
        JetsonSizingRequest(
            resolution="4K",
            target_fps=60.0,
            num_cameras=32,
            num_mics=32,
            model_gflops=100.0,
            precision="FP16",
        )
    )
    assert impossible_matrix.recommended_profile_id is None
    assert all(not est.feasible for est in impossible_matrix.estimates)


def test_industrial_24_7_vs_theoretical_roofline_realism() -> None:
    """Industrial 24/7 mode enforces 80% RAM, stack overhead, thermal/pipeline derating & SME fit."""
    default_req = JetsonSizingRequest()
    assert default_req.deployment_mode == "industrial_24_7"

    ind_matrix = estimate_jetson_matrix(
        JetsonSizingRequest(
            resolution="1080p",
            target_fps=15.0,
            num_cameras=4,
            num_mics=4,
            model_gflops=8.7,
            precision="INT8",
            effective_utilization=0.35,
            audio_mode="dsp",
            deployment_mode="industrial_24_7",
        )
    )
    theo_matrix = estimate_jetson_matrix(
        JetsonSizingRequest(
            resolution="1080p",
            target_fps=15.0,
            num_cameras=4,
            num_mics=4,
            model_gflops=8.7,
            precision="INT8",
            effective_utilization=0.35,
            audio_mode="dsp",
            deployment_mode="theoretical_roofline",
        )
    )

    ind_by_id = {e.profile_id: e for e in ind_matrix.estimates}
    theo_by_id = {e.profile_id: e for e in theo_matrix.estimates}

    # Industrial 24/7 is strictly more conservative than theoretical Roofline on every profile
    for pid, ind_est in ind_by_id.items():
        assert ind_est.max_supported_pairs < theo_by_id[pid].max_supported_pairs
        assert ind_est.ceilings.available_ram_gb == pytest.approx(
            0.80 * ind_est.ram_gb - 3.2, abs=1e-3
        )
        assert ind_est.cost_per_stream_eur == pytest.approx(
            ind_est.industrial_system_eur / ind_est.max_supported_pairs, abs=0.02
        )

    # Orin Nano 8GB caps at 3-5 practical cameras with Prototype Only badge
    nano = ind_by_id["orin_nano_8gb"]
    assert 3 <= nano.max_supported_pairs <= 5
    assert nano.nvdla_cores == 0
    assert nano.deployment_badge == "No HW NVENC / No DLA · Prototype Only"

    # Orin NX 16GB caps at 8-12 practical cameras and wins Best Fit for 4-12 camera SME workcells
    nx = ind_by_id["orin_nx_16gb"]
    assert 8 <= nx.max_supported_pairs <= 12
    assert nx.nvdla_cores == 2
    assert nx.deployment_badge == "2x NVDLA · HW NVENC · Fanless 24/7"

    for cams in (4, 8, 12):
        sme_matrix = estimate_jetson_matrix(
            JetsonSizingRequest(
                resolution="1080p",
                target_fps=15.0,
                num_cameras=cams,
                num_mics=cams,
                model_gflops=8.7,
                precision="INT8",
                deployment_mode="industrial_24_7",
            )
        )
        assert sme_matrix.recommended_profile_id == "orin_nx_16gb"
