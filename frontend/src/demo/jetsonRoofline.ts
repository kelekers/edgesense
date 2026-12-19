/**
 * Deterministic analytical Roofline capacity solver for NVIDIA Jetson Orin modules.
 *
 * Exact TypeScript mirror of:
 * - backend/app/estimators/jetson_profiles.py
 * - backend/app/estimators/roofline.py
 *
 * Used strictly when VITE_DEMO_MODE=true so the Jetson Sizing Matrix stays 100%
 * interactive on static Vercel deployments without requiring a backend server.
 */

import type {
  AudioProcessingMode,
  BottleneckType,
  CeilingBreakdown,
  InferencePrecision,
  JetsonProfileEstimate,
  JetsonSizingMatrixResponse,
  JetsonSizingRequest,
  ResolutionPreset,
} from '../types/api';

interface JetsonHardwareProfile {
  profile_id: string;
  display_name: string;
  architecture: string;
  peak_dense_int8_tops: number;
  peak_sparse_int8_tops: number;
  peak_dense_fp16_tflops: number;
  memory_bandwidth_gbps: number;
  nvdec_1080p30_streams: number;
  has_nvenc: boolean;
  nvenc_1080p30_streams: number;
  nvdla_cores: number;
  ram_gb: number;
  os_reserved_ram_gb: number;
  tdp_w: number;
  module_price_usd: number;
  industrial_system_eur: number;
  industrial_system_label: string;
  hardware_notes: string[];
}

const RESOLUTION_DIMENSIONS: Record<ResolutionPreset, [number, number]> = {
  '480p': [640, 480],
  '640x640': [640, 640],
  '720p': [1280, 720],
  '1080p': [1920, 1080],
  '4K': [3840, 2160],
};

const REFERENCE_1080P30_PIXELS_PER_SEC = 1920 * 1080 * 30;
const BYTES_PER_GIB = 1024 ** 3;
const FEASIBILITY_EPSILON = 1e-9;

const INDUSTRIAL_SAFE_RAM_FRACTION = 0.8;
const INDUSTRIAL_STACK_BASE_RAM_GB = 3.2;
const INDUSTRIAL_STREAM_CONTEXT_RAM_GB = 0.334;
const INDUSTRIAL_FANLESS_THERMAL_FACTOR = 0.75;
const INDUSTRIAL_PIPELINE_DECODE_FACTOR = 0.45;
const INDUSTRIAL_PIPELINE_COMPUTE_FACTOR = 0.65;
const INDUSTRIAL_NO_NVENC_DECODE_PENALTY = 0.65;
const INDUSTRIAL_NO_NVDLA_DECODE_PENALTY = 0.8;
const INDUSTRIAL_NO_NVENC_COMPUTE_PENALTY = 0.75;
const INDUSTRIAL_NO_NVDLA_COMPUTE_PENALTY = 0.75;

const OPERATIONAL_INTENSITY_OPS_PER_BYTE: Record<InferencePrecision, number> = {
  INT8: 250.0,
  FP16: 125.0,
};

const PRECISION_MEMORY_MULTIPLIER: Record<InferencePrecision, number> = {
  INT8: 1.0,
  FP16: 1.75,
};

const AUDIO_GOPS_PER_MIC: Record<AudioProcessingMode, number> = {
  dsp: 0.05,
  tiny_ae: 1.0,
};

const AUDIO_ENGINE_RAM_GB: Record<AudioProcessingMode, number> = {
  dsp: 0.02,
  tiny_ae: 0.15,
};

const AUDIO_RAM_PER_MIC_GB: Record<AudioProcessingMode, number> = {
  dsp: 0.015,
  tiny_ae: 0.03,
};

const JETSON_PROFILES: readonly JetsonHardwareProfile[] = [
  {
    profile_id: 'orin_nano_8gb',
    display_name: 'Jetson Orin Nano 8GB',
    architecture: 'NVIDIA Ampere (1024 CUDA cores, 32 Tensor cores)',
    peak_dense_int8_tops: 20.0,
    peak_sparse_int8_tops: 40.0,
    peak_dense_fp16_tflops: 10.0,
    memory_bandwidth_gbps: 68.0,
    nvdec_1080p30_streams: 11,
    has_nvenc: false,
    nvenc_1080p30_streams: 0,
    nvdla_cores: 0,
    ram_gb: 8.0,
    os_reserved_ram_gb: 2.2,
    tdp_w: 15.0,
    module_price_usd: 299.0,
    industrial_system_eur: 669.0,
    industrial_system_label: 'Orin Nano 8GB DevKit (DE Ref.)',
    hardware_notes: [
      'NO hardware NVENC video encoder and 0 NVDLA cores: re-encoding streams falls back to CPU x264 and all inference contends on GPU; prototype only.',
      'Specs reflect standard 15W module mode (20 dense / 40 sparse INT8 TOPS, 68 GB/s); Super 25W mode boosts clocks and memory bandwidth to 102 GB/s.',
    ],
  },
  {
    profile_id: 'orin_nx_16gb',
    display_name: 'Jetson Orin NX 16GB',
    architecture: 'NVIDIA Ampere (1024 CUDA cores, 32 Tensor cores, 2x NVDLA)',
    peak_dense_int8_tops: 50.0,
    peak_sparse_int8_tops: 100.0,
    peak_dense_fp16_tflops: 25.0,
    memory_bandwidth_gbps: 102.4,
    nvdec_1080p30_streams: 18,
    has_nvenc: true,
    nvenc_1080p30_streams: 12,
    nvdla_cores: 2,
    ram_gb: 16.0,
    os_reserved_ram_gb: 2.5,
    tdp_w: 25.0,
    module_price_usd: 599.0,
    industrial_system_eur: 1699.0,
    industrial_system_label: 'Fanless Industrial (e.g. reComputer J4012)',
    hardware_notes: [
      'Includes 2x NVDLA accelerators, hardware NVDEC (18x 1080p30 H.265), and hardware NVENC (12x 1080p30 H.265).',
      'Balanced cost-per-stream and watt-per-stream fanless 24/7 profile for 4-12 camera SME workcells.',
    ],
  },
  {
    profile_id: 'agx_orin_32gb',
    display_name: 'Jetson AGX Orin 32GB',
    architecture: 'NVIDIA Ampere (1792 CUDA cores, 56 Tensor cores, 2x NVDLA)',
    peak_dense_int8_tops: 100.0,
    peak_sparse_int8_tops: 200.0,
    peak_dense_fp16_tflops: 50.0,
    memory_bandwidth_gbps: 204.8,
    nvdec_1080p30_streams: 22,
    has_nvenc: true,
    nvenc_1080p30_streams: 14,
    nvdla_cores: 2,
    ram_gb: 32.0,
    os_reserved_ram_gb: 3.0,
    tdp_w: 40.0,
    module_price_usd: 899.0,
    industrial_system_eur: 2999.0,
    industrial_system_label: 'AGX Orin 32GB Industrial System',
    hardware_notes: [
      '256-bit LPDDR5 memory bus (204.8 GB/s) and 2x NVDLA cores provide ample headroom for concurrent high-res vision and audio pipelines.',
      'Supports hardware NVDEC (22x 1080p30 H.265) and NVENC (14x 1080p30 H.265).',
    ],
  },
  {
    profile_id: 'agx_orin_64gb',
    display_name: 'Jetson AGX Orin 64GB',
    architecture: 'NVIDIA Ampere (2048 CUDA cores, 64 Tensor cores, 2x NVDLA)',
    peak_dense_int8_tops: 137.5,
    peak_sparse_int8_tops: 275.0,
    peak_dense_fp16_tflops: 68.75,
    memory_bandwidth_gbps: 204.8,
    nvdec_1080p30_streams: 24,
    has_nvenc: true,
    nvenc_1080p30_streams: 16,
    nvdla_cores: 2,
    ram_gb: 64.0,
    os_reserved_ram_gb: 3.2,
    tdp_w: 60.0,
    module_price_usd: 1599.0,
    industrial_system_eur: 5235.0,
    industrial_system_label: 'AGX Orin 64GB Industrial System',
    hardware_notes: [
      '64 GB unified LPDDR5 and 2x NVDLA cores support multi-model ensembles, large vision backbones, and high-concurrency frame buffers.',
      'Highest Orin-family NVDEC capacity (24x 1080p30 H.265) with hardware NVENC (16x 1080p30 H.265).',
    ],
  },
];

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function classifyBottleneck(params: {
  feasible: boolean;
  decodeUtilPct: number;
  computeUtilPct: number;
  memoryUtilPct: number;
  decodeMaxF: number;
  computeMaxF: number;
  memoryMaxF: number;
}): BottleneckType {
  if (!params.feasible) {
    const utilMap: [number, BottleneckType][] = [
      [params.decodeUtilPct, 'DECODE_BOUND'],
      [params.computeUtilPct, 'COMPUTE_BOUND'],
      [params.memoryUtilPct, 'MEMORY_BOUND'],
    ];
    return utilMap.reduce((best, cur) => (cur[0] > best[0] ? cur : best))[1];
  }
  const ceilingMap: [number, BottleneckType][] = [
    [params.decodeMaxF, 'DECODE_BOUND'],
    [params.computeMaxF, 'COMPUTE_BOUND'],
    [params.memoryMaxF, 'MEMORY_BOUND'],
  ];
  return ceilingMap.reduce((best, cur) => (cur[0] < best[0] ? cur : best))[1];
}

function estimateProfile(
  profile: JetsonHardwareProfile,
  request: JetsonSizingRequest,
): JetsonProfileEstimate {
  const [width, height] = RESOLUTION_DIMENSIONS[request.resolution];
  const isIndustrial = request.deployment_mode === 'industrial_24_7';
  const missingNvenc = !profile.has_nvenc || profile.nvenc_1080p30_streams === 0;
  const missingNvdla = profile.nvdla_cores === 0;

  // 1. Decode Ceiling
  const perCamera1080p30Eq = (width * height * request.target_fps) / REFERENCE_1080P30_PIXELS_PER_SEC;
  let decodeDerating = 1.0;
  if (isIndustrial) {
    decodeDerating = INDUSTRIAL_FANLESS_THERMAL_FACTOR * INDUSTRIAL_PIPELINE_DECODE_FACTOR;
    if (missingNvenc) decodeDerating *= INDUSTRIAL_NO_NVENC_DECODE_PENALTY;
    if (missingNvdla) decodeDerating *= INDUSTRIAL_NO_NVDLA_DECODE_PENALTY;
  }
  const decodeCapacityEq = profile.nvdec_1080p30_streams * decodeDerating;
  const decodeMaxPairsF = decodeCapacityEq / perCamera1080p30Eq;
  const decodeMaxPairs = Math.floor(decodeMaxPairsF + FEASIBILITY_EPSILON);
  const decodeDemandEq = request.num_cameras * perCamera1080p30Eq;
  const decodeUtilPct = (decodeDemandEq / decodeCapacityEq) * 100.0;

  // 2. Compute Ceiling
  const peakDenseGops =
    request.precision === 'INT8'
      ? profile.peak_dense_int8_tops * 1000.0
      : profile.peak_dense_fp16_tflops * 1000.0;
  let computeDerating = 1.0;
  if (isIndustrial) {
    computeDerating = INDUSTRIAL_FANLESS_THERMAL_FACTOR * INDUSTRIAL_PIPELINE_COMPUTE_FACTOR;
    if (missingNvenc) computeDerating *= INDUSTRIAL_NO_NVENC_COMPUTE_PENALTY;
    if (missingNvdla) computeDerating *= INDUSTRIAL_NO_NVDLA_COMPUTE_PENALTY;
  }
  const computeRoofGops = peakDenseGops * request.effective_utilization * computeDerating;
  const bandwidthRoofGops =
    profile.memory_bandwidth_gbps *
    OPERATIONAL_INTENSITY_OPS_PER_BYTE[request.precision] *
    (isIndustrial ? INDUSTRIAL_FANLESS_THERMAL_FACTOR : 1.0);
  const computeBandwidthCapped = bandwidthRoofGops < computeRoofGops;
  const effectiveGops = Math.min(computeRoofGops, bandwidthRoofGops);

  const perCameraGops = request.model_gflops * request.target_fps;
  const perMicGops = AUDIO_GOPS_PER_MIC[request.audio_mode];
  const perPairGops = perCameraGops + perMicGops;

  const computeMaxPairsF = effectiveGops / perPairGops;
  const computeMaxPairs = Math.floor(computeMaxPairsF + FEASIBILITY_EPSILON);
  const requiredGops = request.num_cameras * perCameraGops + request.num_mics * perMicGops;
  const computeUtilPct = (requiredGops / effectiveGops) * 100.0;

  // 3. Memory Ceiling
  const visionEngineRamGb =
    (0.35 + 0.015 * request.model_gflops) * PRECISION_MEMORY_MULTIPLIER[request.precision];
  const engineRamGb = visionEngineRamGb + AUDIO_ENGINE_RAM_GB[request.audio_mode];

  const frameSurfaceGb = (width * height * 4.0) / BYTES_PER_GIB;
  const ringBufferFrames = 12.0 + 0.2 * request.target_fps;
  let availableRamGb: number;
  let ramPerCameraGb: number;
  if (isIndustrial) {
    const safeRamCeilingGb = INDUSTRIAL_SAFE_RAM_FRACTION * profile.ram_gb;
    availableRamGb = Math.max(0.01, safeRamCeilingGb - INDUSTRIAL_STACK_BASE_RAM_GB);
    ramPerCameraGb = INDUSTRIAL_STREAM_CONTEXT_RAM_GB + ringBufferFrames * frameSurfaceGb;
  } else {
    availableRamGb = profile.ram_gb - profile.os_reserved_ram_gb;
    ramPerCameraGb = 0.08 + ringBufferFrames * frameSurfaceGb;
  }

  const ramPerMicGb = AUDIO_RAM_PER_MIC_GB[request.audio_mode];
  const ramPerPairGb = ramPerCameraGb + ramPerMicGb;

  const streamRamHeadroomGb = Math.max(0.0, availableRamGb - engineRamGb);
  const memoryMaxPairsF = streamRamHeadroomGb / ramPerPairGb;
  const memoryMaxPairs = Math.floor(memoryMaxPairsF + FEASIBILITY_EPSILON);
  const requiredRamGb =
    engineRamGb + request.num_cameras * ramPerCameraGb + request.num_mics * ramPerMicGb;
  const memoryUtilPct = (requiredRamGb / availableRamGb) * 100.0;

  // Aggregate
  const maxSupportedPairs = Math.min(decodeMaxPairs, computeMaxPairs, memoryMaxPairs);
  const estimatedUtilPct = Math.max(decodeUtilPct, computeUtilPct, memoryUtilPct);
  const feasible =
    decodeUtilPct <= 100.0 + FEASIBILITY_EPSILON &&
    computeUtilPct <= 100.0 + FEASIBILITY_EPSILON &&
    memoryUtilPct <= 100.0 + FEASIBILITY_EPSILON;
  const primaryBottleneck = classifyBottleneck({
    feasible,
    decodeUtilPct,
    computeUtilPct,
    memoryUtilPct,
    decodeMaxF: decodeMaxPairsF,
    computeMaxF: computeMaxPairsF,
    memoryMaxF: memoryMaxPairsF,
  });

  const wattPerStream =
    maxSupportedPairs > 0 ? roundTo(profile.tdp_w / maxSupportedPairs, 3) : null;
  const costPerStreamUsd =
    maxSupportedPairs > 0 ? roundTo(profile.module_price_usd / maxSupportedPairs, 2) : null;
  const costPerStreamEur =
    maxSupportedPairs > 0 ? roundTo(profile.industrial_system_eur / maxSupportedPairs, 2) : null;

  let deploymentBadge: string;
  if (isIndustrial) {
    deploymentBadge =
      missingNvenc || missingNvdla
        ? 'No HW NVENC / No DLA · Prototype Only'
        : `${profile.nvdla_cores}x NVDLA · HW NVENC · Fanless 24/7`;
  } else {
    deploymentBadge = missingNvenc
      ? 'No HW NVENC · CPU encode fallback'
      : `${profile.nvdla_cores}x NVDLA · HW NVENC · Module MSRP`;
  }

  const notes = [...profile.hardware_notes];
  if (isIndustrial) {
    notes.push(
      `Industrial 24/7 Safe mode: 80% RAM ceiling (${(INDUSTRIAL_SAFE_RAM_FRACTION * profile.ram_gb).toFixed(1)} GB), 3.2 GB OS+ROS2+DeepStream stack, ~0.45 GB/stream context, and fanless IP65 thermal/pipeline derating.`,
    );
    if (missingNvenc || missingNvdla) {
      notes.push(
        'No HW NVENC / No DLA penalty applied (CPU x264 fallback and GPU-only contention); Prototype Only.',
      );
    }
  }
  if (computeBandwidthCapped) {
    notes.push(
      `Compute ceiling is Roofline memory-bandwidth limited at ${Math.round(bandwidthRoofGops)} GOPS (${profile.memory_bandwidth_gbps.toFixed(1)} GB/s bus).`,
    );
  }
  if (request.audio_mode === 'tiny_ae') {
    notes.push(
      "Audio mode 'tiny_ae' reserves additional neural compute (1.0 GOPS/mic) and TensorRT context RAM.",
    );
  }
  if (!feasible) {
    notes.push(
      `Requested load (${request.num_cameras} cam, ${request.num_mics} mic @ ${request.resolution} ${request.target_fps} FPS) exceeds capacity (max ${maxSupportedPairs} pairs; ${primaryBottleneck}).`,
    );
  }

  const ceilings: CeilingBreakdown = {
    decode_max_pairs: decodeMaxPairs,
    decode_utilization_pct: roundTo(decodeUtilPct, 2),
    decode_capacity_1080p30_eq: roundTo(decodeCapacityEq, 3),
    decode_demand_1080p30_eq: roundTo(decodeDemandEq, 3),
    compute_max_pairs: computeMaxPairs,
    compute_utilization_pct: roundTo(computeUtilPct, 2),
    effective_gops: roundTo(effectiveGops, 2),
    required_gops: roundTo(requiredGops, 2),
    bandwidth_roof_gops: roundTo(bandwidthRoofGops, 2),
    compute_bandwidth_capped: computeBandwidthCapped,
    memory_max_pairs: memoryMaxPairs,
    memory_utilization_pct: roundTo(memoryUtilPct, 2),
    available_ram_gb: roundTo(availableRamGb, 3),
    required_ram_gb: roundTo(requiredRamGb, 3),
    engine_ram_gb: roundTo(engineRamGb, 3),
    ram_per_pair_gb: roundTo(ramPerPairGb, 4),
  };

  return {
    epistemic_label: 'ANALYTICAL_ROOFLINE_ESTIMATE',
    deployment_mode: request.deployment_mode,
    profile_id: profile.profile_id,
    display_name: profile.display_name,
    has_nvenc: profile.has_nvenc,
    nvdla_cores: profile.nvdla_cores,
    ram_gb: profile.ram_gb,
    tdp_w: profile.tdp_w,
    module_price_usd: profile.module_price_usd,
    industrial_system_eur: profile.industrial_system_eur,
    industrial_system_label: profile.industrial_system_label,
    memory_bandwidth_gbps: profile.memory_bandwidth_gbps,
    requested_cameras: request.num_cameras,
    requested_mics: request.num_mics,
    max_supported_pairs: maxSupportedPairs,
    feasible,
    primary_bottleneck: primaryBottleneck,
    estimated_utilization_pct: roundTo(estimatedUtilPct, 2),
    watt_per_stream: wattPerStream,
    cost_per_stream_usd: costPerStreamUsd,
    cost_per_stream_eur: costPerStreamEur,
    deployment_badge: deploymentBadge,
    ceilings,
    hardware_notes: notes,
  };
}

export function estimateJetsonMatrixLocal(
  request: JetsonSizingRequest,
): JetsonSizingMatrixResponse {
  const estimates = JETSON_PROFILES.map((profile) => estimateProfile(profile, request));
  const feasibleEstimates = estimates.filter((est) => est.feasible);

  let recommended: string | null = null;
  if (feasibleEstimates.length > 0) {
    if (request.deployment_mode === 'industrial_24_7') {
      const prodFeasible = feasibleEstimates.filter(
        (est) => est.has_nvenc && est.nvdla_cores > 0,
      );
      const pool = prodFeasible.length > 0 ? prodFeasible : feasibleEstimates;
      recommended = pool.reduce((best, cur) =>
        cur.industrial_system_eur < best.industrial_system_eur ? cur : best,
      ).profile_id;
    } else {
      recommended = feasibleEstimates.reduce((best, cur) =>
        cur.module_price_usd < best.module_price_usd ? cur : best,
      ).profile_id;
    }
  }

  return {
    epistemic_label: 'ANALYTICAL_ROOFLINE_ESTIMATE',
    request,
    estimates,
    recommended_profile_id: recommended,
  };
}
