/**
 * Strict TypeScript interfaces mirroring backend Pydantic v2 schemas:
 * - backend/app/schemas/telemetry.py
 * - backend/app/schemas/jetson.py
 * - backend/app/schemas/api.py
 */

export type FusionState = 'NORMAL' | 'ALERT';
export type ActionCode = 'HOLD_TRAJECTORY' | 'REDUCE_SPEED' | 'CONTINUE';
export type EscalationGate = 'LOCAL_ONLY' | 'ESCALATE_SERVER';
export type PrivacyBoundary = 'in_ram_pii_redacted';
export type ModelPrecision = 'fp32' | 'fp16';
export type AudioMode = 'dsp' | 'autoencoder';

export interface SensorTrust {
  vision: number;
  audio: number;
}

export interface DetectionItem {
  label: string;
  conf: number;
  bbox_xyxy: [number, number, number, number];
}

export interface AudioMetrics {
  rms_db: number;
  spectral_flux: number;
  zcr: number;
  anomaly_score: number;
}

export interface StageLatencyMs {
  decode_ms: number;
  preprocess_ms: number;
  infer_ms: number;
  fusion_ms: number;
  total_ms: number;
}

export interface BandwidthMetrics {
  raw_video_bps: number;
  encoded_h264_est_bps: number;
  raw_audio_bps: number;
  filtered_edge_bps: number;
  reduction_pct: number;
  h264_reduction_pct: number;
  json_bytes_sent: number;
  keyframe_bytes_sent: number;
  window_sec: number;
  h264_est_bps_per_stream: number;
}

export interface SemanticEventPayload {
  schema_version: '1.0-ros2-compat';
  event_id: string;
  timestamp_ns: number;
  stream_id: string;
  fusion_state: FusionState;
  triggers: string[];
  detections: DetectionItem[];
  audio_metrics: AudioMetrics;
  recommended_action_code: ActionCode;
  privacy_boundary: PrivacyBoundary;
  sensor_trust: SensorTrust;
  uncertainty_score: number;
  escalation_gate: EscalationGate;
  payload_bytes: number;
}

export interface StreamStateDurations {
  normal_sec: number;
  alert_sec: number;
}

export interface BenchmarkRunSummary {
  measurement_source: 'empirical_local';
  num_streams: number;
  duration_sec: number;
  model_path: string;
  model_precision: ModelPrecision;
  execution_provider: string;
  audio_mode: AudioMode;
  frames_processed: number;
  audio_chunks_processed: number;
  events_emitted: number;
  alert_events: number;
  alert_event_share?: number | null;
  achieved_total_fps: number;
  achieved_per_stream_fps: number;
  mean_latency_ms: StageLatencyMs;
  p50_total_latency_ms?: number | null;
  p95_total_latency_ms: number;
  p99_total_latency_ms?: number | null;
  overdue_frames?: number;
  stream_state_seconds?: Record<string, StreamStateDurations>;
  keyframes_sent?: number;
  keyframe_bytes_sent?: number;
  bandwidth: BandwidthMetrics;
}

export interface EmpiricalBenchmarkReport {
  measurement_source: 'empirical_local';
  created_at_utc: string;
  host_cpu: string;
  execution_provider: string;
  runs: BenchmarkRunSummary[];
}

export interface HealthResponse {
  status: 'ok';
  measurement_source: 'empirical_local';
  execution_provider: string;
  device_name: string;
  available_providers: string[];
  model_loaded: boolean;
  model_path: string | null;
  bench_running: boolean;
  active_num_streams: number | null;
}

export interface BenchStartRequest {
  num_streams: number;
  precision: ModelPrecision;
  audio_mode: AudioMode;
  include_preview: boolean;
  preview_max_fps: number;
  preview_max_width: number;
}

export interface BenchStatusResponse {
  measurement_source: 'empirical_local';
  running: boolean;
  run_id: string | null;
  num_streams: number | null;
  precision: ModelPrecision | null;
  audio_mode: AudioMode | null;
  execution_provider: string;
  device_name: string;
  elapsed_sec: number;
  frames_processed: number;
  last_summary: BenchmarkRunSummary | null;
}

export interface BenchResultsResponse {
  measurement_source: 'empirical_local';
  latest_report: EmpiricalBenchmarkReport | null;
  live_runs: BenchmarkRunSummary[];
  available_files: string[];
}

export type FaultType = 'visual_obstacle' | 'motor_vibration' | 'occlusion' | 'clear';

export interface BenchInjectFaultRequest {
  stream_id: string;
  fault_type: FaultType;
  duration_sec?: number;
}

export interface StreamLiveState {
  stream_id: string;
  zone_name?: string;
  fusion_state: FusionState;
  target_vision_fps: number;
  frames_processed: number;
  alert_events: number;
  recommended_action_code: ActionCode;
  triggers: string[];
  detections_count: number;
  audio_metrics: AudioMetrics | null;
  sensor_trust?: SensorTrust;
  uncertainty_score?: number;
  escalation_gate?: EscalationGate;
}

export interface TelemetryMessage {
  type: 'telemetry';
  measurement_source: 'empirical_local';
  running: boolean;
  run_id: string | null;
  timestamp_ns: number;
  elapsed_sec: number;
  num_streams: number;
  execution_provider: string;
  device_name: string;
  achieved_total_fps: number;
  achieved_per_stream_fps: number;
  frames_processed: number;
  audio_chunks_processed: number;
  events_emitted: number;
  alert_events: number;
  overall_fusion_state: FusionState;
  latest_latency_ms: StageLatencyMs;
  mean_latency_ms: StageLatencyMs;
  p95_total_latency_ms: number;
  bandwidth: BandwidthMetrics;
  streams: StreamLiveState[];
  audio_waveform: number[];
  latest_event: SemanticEventPayload | null;
}

export interface PreviewFrameMessage {
  type: 'preview';
  measurement_source: 'empirical_local';
  stream_id: string;
  timestamp_ns: number;
  width: number;
  height: number;
  fusion_state: FusionState;
  jpeg_b64: string;
}

export type IncidentCause =
  | 'visual_obstacle'
  | 'motor_vibration'
  | 'vision_occlusion'
  | 'safety_hold';

export interface IncidentRecord {
  incident_id: string;
  event_id: string;
  timestamp_ns: number;
  stream_id: string;
  zone_name: string;
  cause: IncidentCause;
  summary: string;
  recommended_action_code: ActionCode;
  triggers: string[];
  payload_bytes: number;
  keyframe_bytes: number;
  snapshot_url: string;
}

export interface IncidentEventMessage {
  type: 'incident';
  measurement_source: 'empirical_local';
  incident: IncidentRecord;
}

export interface IncidentsListResponse {
  measurement_source: 'empirical_local';
  incidents: IncidentRecord[];
}

export type TelemetrySocketMessage =
  | TelemetryMessage
  | PreviewFrameMessage
  | IncidentEventMessage;

// --- Analytical Jetson Roofline Model (Decoupled from Empirical Local) ---

export type ResolutionPreset = '480p' | '640x640' | '720p' | '1080p' | '4K';
export type InferencePrecision = 'INT8' | 'FP16';
export type AudioProcessingMode = 'dsp' | 'tiny_ae';
export type DeploymentMode = 'industrial_24_7' | 'theoretical_roofline';
export type BottleneckType = 'DECODE_BOUND' | 'COMPUTE_BOUND' | 'MEMORY_BOUND';
export type EpistemicLabel = 'ANALYTICAL_ROOFLINE_ESTIMATE';

export interface JetsonSizingRequest {
  resolution: ResolutionPreset;
  target_fps: number;
  num_cameras: number;
  num_mics: number;
  model_gflops: number;
  precision: InferencePrecision;
  effective_utilization: number;
  audio_mode: AudioProcessingMode;
  deployment_mode: DeploymentMode;
}

export interface CeilingBreakdown {
  decode_max_pairs: number;
  decode_utilization_pct: number;
  decode_capacity_1080p30_eq: number;
  decode_demand_1080p30_eq: number;
  compute_max_pairs: number;
  compute_utilization_pct: number;
  effective_gops: number;
  required_gops: number;
  bandwidth_roof_gops: number;
  compute_bandwidth_capped: boolean;
  memory_max_pairs: number;
  memory_utilization_pct: number;
  available_ram_gb: number;
  required_ram_gb: number;
  engine_ram_gb: number;
  ram_per_pair_gb: number;
}

export interface JetsonProfileEstimate {
  epistemic_label: EpistemicLabel;
  deployment_mode: DeploymentMode;
  profile_id: string;
  display_name: string;
  has_nvenc: boolean;
  nvdla_cores: number;
  ram_gb: number;
  tdp_w: number;
  module_price_usd: number;
  industrial_system_eur: number;
  industrial_system_label: string;
  memory_bandwidth_gbps: number;
  requested_cameras: number;
  requested_mics: number;
  max_supported_pairs: number;
  feasible: boolean;
  primary_bottleneck: BottleneckType;
  estimated_utilization_pct: number;
  watt_per_stream: number | null;
  cost_per_stream_usd: number | null;
  cost_per_stream_eur: number | null;
  deployment_badge: string;
  ceilings: CeilingBreakdown;
  hardware_notes: string[];
}

export interface JetsonSizingMatrixResponse {
  epistemic_label: EpistemicLabel;
  request: JetsonSizingRequest;
  estimates: JetsonProfileEstimate[];
  recommended_profile_id: string | null;
}
