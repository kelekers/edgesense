import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { estimateJetsonMatrix } from '../api/client';
import type {
  AudioProcessingMode,
  BottleneckType,
  DeploymentMode,
  InferencePrecision,
  JetsonSizingMatrixResponse,
  JetsonSizingRequest,
  ResolutionPreset,
} from '../types/api';

const RESOLUTIONS: ResolutionPreset[] = ['480p', '640x640', '720p', '1080p', '4K'];

const DEFAULT_REQUEST: JetsonSizingRequest = {
  resolution: '1080p',
  target_fps: 15,
  num_cameras: 4,
  num_mics: 4,
  model_gflops: 8.7,
  precision: 'INT8',
  effective_utilization: 0.35,
  audio_mode: 'dsp',
  deployment_mode: 'industrial_24_7',
};

function bottleneckLabel(bottleneck: BottleneckType): string {
  switch (bottleneck) {
    case 'DECODE_BOUND':
      return 'Decode limit';
    case 'COMPUTE_BOUND':
      return 'Compute limit';
    case 'MEMORY_BOUND':
      return 'Memory limit';
  }
}

function barFillClass(pct: number): string {
  if (pct > 100) return 'bg-[#F26522]';
  if (pct >= 80) return 'bg-[#F59E0B]';
  return 'bg-[#2563EB]';
}

export function JetsonSizingTab() {
  const [req, setReq] = useState<JetsonSizingRequest>(DEFAULT_REQUEST);
  const [matrix, setMatrix] = useState<JetsonSizingMatrixResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await estimateJetsonMatrix(req);
        if (!cancelled) setMatrix(res);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to calculate hardware sizing');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 80);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [req]);

  const updateCameras = (cams: number) => {
    setReq((prev) => ({ ...prev, num_cameras: cams, num_mics: cams }));
  };

  const isIndustrialMode = req.deployment_mode === 'industrial_24_7';

  return (
    <div className="space-y-5">
      {/* Interactive Workload Controls */}
      <section className="es-card p-5">
        {/* Deployment Regime Toggle */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[#EEF2F7] pb-4">
          <div className="inline-flex rounded-[11px] border border-[#E6EAF2] bg-[#F4F7FC] p-1">
            {(
              [
                { id: 'industrial_24_7', label: 'Industrial 24/7' },
                { id: 'theoretical_roofline', label: 'Theoretical Roofline' },
              ] as { id: DeploymentMode; label: string }[]
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setReq((prev) => ({ ...prev, deployment_mode: mode.id }))}
                className={`rounded-[8px] px-3.5 py-1.5 text-[12px] font-bold transition-colors ${
                  req.deployment_mode === mode.id
                    ? 'bg-[#14223B] text-white shadow-2xs'
                    : 'text-[#5A6A85] hover:text-[#14223B]'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-medium text-[#5A6A85]">
            <span className="rounded-full border border-[#E6EAF2] bg-[#F8FAFD] px-2.5 py-1">
              {isIndustrialMode
                ? '80% Safe RAM · Fanless IP65 · DE Industrial EUR'
                : 'Datasheet Upper Bound · Module MSRP USD'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {/* Cameras */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[13px]">
              <label htmlFor="jetson-cameras" className="font-semibold text-[#14223B]">
                Cameras
              </label>
              <span className="font-mono-num font-bold text-[#F26522]">{req.num_cameras}</span>
            </div>
            <input
              id="jetson-cameras"
              type="range"
              min={1}
              max={32}
              step={1}
              value={req.num_cameras}
              onChange={(e) => updateCameras(Number(e.target.value))}
              className="w-full"
            />
            <div className="flex justify-between font-mono-num text-[11px] text-[#7C8BA1]">
              <span>1</span>
              <span>8</span>
              <span>16</span>
              <span>24</span>
              <span>32</span>
            </div>
          </div>

          {/* Target FPS */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[13px]">
              <label htmlFor="jetson-fps" className="font-semibold text-[#14223B]">
                Target FPS
              </label>
              <span className="font-mono-num font-bold text-[#F26522]">{req.target_fps} FPS</span>
            </div>
            <input
              id="jetson-fps"
              type="range"
              min={1}
              max={60}
              step={1}
              value={req.target_fps}
              onChange={(e) => setReq((prev) => ({ ...prev, target_fps: Number(e.target.value) }))}
              className="w-full"
            />
            <div className="flex justify-between font-mono-num text-[11px] text-[#7C8BA1]">
              <span>1</span>
              <span>15</span>
              <span>30</span>
              <span>45</span>
              <span>60</span>
            </div>
          </div>

          {/* Effective Utilization */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[13px]">
              <label htmlFor="jetson-util" className="font-semibold text-[#14223B]">
                Efficiency
              </label>
              <span className="font-mono-num font-bold text-[#F26522]">
                {Math.round(req.effective_utilization * 100)}%
              </span>
            </div>
            <input
              id="jetson-util"
              type="range"
              min={0.3}
              max={0.45}
              step={0.01}
              value={req.effective_utilization}
              onChange={(e) =>
                setReq((prev) => ({ ...prev, effective_utilization: Number(e.target.value) }))
              }
              className="w-full"
            />
            <div className="flex justify-between font-mono-num text-[11px] text-[#7C8BA1]">
              <span>30%</span>
              <span>45%</span>
            </div>
          </div>

          {/* Resolution */}
          <div className="space-y-2">
            <span className="block text-[13px] font-semibold text-[#14223B]">Resolution</span>
            <div className="flex flex-wrap gap-1.5">
              {RESOLUTIONS.map((res) => (
                <button
                  key={res}
                  type="button"
                  onClick={() => setReq((prev) => ({ ...prev, resolution: res }))}
                  className={`rounded-[9px] border px-2.5 py-1.5 text-[12px] font-semibold transition-colors ${
                    req.resolution === res
                      ? 'border-[#14223B] bg-[#14223B] text-white'
                      : 'border-[#E6EAF2] bg-[#F8FAFD] text-[#5A6A85] hover:text-[#14223B]'
                  }`}
                >
                  {res}
                </button>
              ))}
            </div>
          </div>

          {/* Precision & Audio */}
          <div className="flex flex-wrap gap-4">
            <div className="space-y-2">
              <span className="block text-[13px] font-semibold text-[#14223B]">Precision</span>
              <div className="inline-flex rounded-[10px] border border-[#E6EAF2] bg-[#F4F7FC] p-1">
                {(['INT8', 'FP16'] as InferencePrecision[]).map((prec) => (
                  <button
                    key={prec}
                    type="button"
                    onClick={() => setReq((prev) => ({ ...prev, precision: prec }))}
                    className={`rounded-[7px] px-3 py-1 text-[12px] font-semibold transition-colors ${
                      req.precision === prec
                        ? 'bg-[#14223B] text-white'
                        : 'text-[#5A6A85] hover:text-[#14223B]'
                    }`}
                  >
                    {prec}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-[13px] font-semibold text-[#14223B]">Audio</span>
              <div className="inline-flex rounded-[10px] border border-[#E6EAF2] bg-[#F4F7FC] p-1">
                {(
                  [
                    { id: 'dsp', label: 'DSP' },
                    { id: 'tiny_ae', label: 'Neural' },
                  ] as { id: AudioProcessingMode; label: string }[]
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setReq((prev) => ({ ...prev, audio_mode: mode.id }))}
                    className={`rounded-[7px] px-3 py-1 text-[12px] font-semibold transition-colors ${
                      req.audio_mode === mode.id
                        ? 'bg-[#14223B] text-white'
                        : 'text-[#5A6A85] hover:text-[#14223B]'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Model Size */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[13px]">
              <label htmlFor="jetson-gflops" className="font-semibold text-[#14223B]">
                Model
              </label>
              <span className="font-mono-num font-bold text-[#F26522]">
                {req.model_gflops.toFixed(1)} GFLOPs
              </span>
            </div>
            <input
              id="jetson-gflops"
              type="range"
              min={4}
              max={80}
              step={0.1}
              value={req.model_gflops}
              onChange={(e) =>
                setReq((prev) => ({ ...prev, model_gflops: Number(e.target.value) }))
              }
              className="w-full"
            />
            <div className="flex justify-between font-mono-num text-[11px] text-[#7C8BA1]">
              <span>v8n 8.7</span>
              <span>v8s 28.6</span>
              <span>v8m 78.9</span>
            </div>
          </div>
        </div>

        {loading && (
          <div className="mt-3 text-right text-[11px] font-medium text-[#7C8BA1]">Updating…</div>
        )}
      </section>

      {error && (
        <div className="rounded-[12px] border border-[#F26522]/35 bg-[#FFF3EB] px-4 py-2.5 text-[13px] font-medium text-[#9A3412]">
          {error}
        </div>
      )}

      {/* 4-Card Jetson Comparison Matrix */}
      <section className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-4">
        {matrix?.estimates.map((est) => {
          const isRecommended = matrix.recommended_profile_id === est.profile_id;
          return (
            <article
              key={est.profile_id}
              className={`rounded-[16px] border bg-white p-5 transition-shadow ${
                isRecommended
                  ? 'border-[#F26522] shadow-[0_4px_20px_rgba(242,101,34,0.10),inset_0_3px_0_0_#F26522]'
                  : 'border-[#E6EAF2] shadow-[0_2px_12px_rgba(20,34,59,0.04)]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-bold text-[#14223B]">{est.display_name}</h3>
                  <div
                    className="mt-0.5 font-mono-num text-[12px] text-[#64748B]"
                    title={
                      isIndustrialMode
                        ? est.industrial_system_label
                        : 'NVIDIA published module MSRP (USD)'
                    }
                  >
                    {est.ram_gb} GB · {est.tdp_w} W ·{' '}
                    {isIndustrialMode
                      ? `€${est.industrial_system_eur.toLocaleString()}`
                      : `$${est.module_price_usd} MSRP`}
                  </div>
                </div>
                {isRecommended && (
                  <span className="shrink-0 rounded-full bg-[#FFF1E6] px-2.5 py-0.5 text-[11px] font-bold text-[#F26522]">
                    Best Fit
                  </span>
                )}
              </div>

              {/* Feasibility & Primary Limit */}
              <div className="mt-3.5 flex items-center justify-between border-y border-[#EEF2F7] py-2 text-[12px]">
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    est.feasible ? 'text-[#16A34A]' : 'text-[#F26522]'
                  }`}
                >
                  {est.feasible ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5" />
                  )}
                  {est.feasible ? 'Fits' : 'Over'}
                </span>
                <span className="font-medium text-[#5A6A85]">
                  {bottleneckLabel(est.primary_bottleneck)}
                </span>
              </div>

              {/* Max Cameras */}
              <div className="mt-3.5 flex items-baseline justify-between">
                <span className="text-[12px] font-semibold text-[#5A6A85]">
                  {isIndustrialMode ? 'Practical Max Cameras' : 'Max Cameras'}
                </span>
                <span className="font-mono-num text-[28px] font-bold leading-none text-[#14223B]">
                  {est.max_supported_pairs}
                </span>
              </div>

              {/* Three Independent Limits */}
              <div className="mt-4 space-y-3 text-[12px]">
                <div>
                  <div className="flex justify-between">
                    <span className="text-[#5A6A85]">
                      Decode{' '}
                      <span className="font-mono-num text-[#7C8BA1]">
                        ({est.ceilings.decode_max_pairs})
                      </span>
                    </span>
                    <span className="font-mono-num font-bold text-[#14223B]">
                      {est.ceilings.decode_utilization_pct.toFixed(0)}%
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#EEF2F7]">
                    <div
                      className={`h-full rounded-full ${barFillClass(est.ceilings.decode_utilization_pct)}`}
                      style={{ width: `${Math.min(est.ceilings.decode_utilization_pct, 100)}%` }}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between">
                    <span className="text-[#5A6A85]">
                      Compute{' '}
                      <span className="font-mono-num text-[#7C8BA1]">
                        ({est.ceilings.compute_max_pairs})
                      </span>
                    </span>
                    <span className="font-mono-num font-bold text-[#14223B]">
                      {est.ceilings.compute_utilization_pct.toFixed(0)}%
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#EEF2F7]">
                    <div
                      className={`h-full rounded-full ${barFillClass(est.ceilings.compute_utilization_pct)}`}
                      style={{ width: `${Math.min(est.ceilings.compute_utilization_pct, 100)}%` }}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between">
                    <span className="text-[#5A6A85]">
                      Memory{' '}
                      <span className="font-mono-num text-[#7C8BA1]">
                        ({est.ceilings.required_ram_gb.toFixed(1)}/{est.ceilings.available_ram_gb.toFixed(1)} GB)
                      </span>
                    </span>
                    <span className="font-mono-num font-bold text-[#14223B]">
                      {est.ceilings.memory_utilization_pct.toFixed(0)}%
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#EEF2F7]">
                    <div
                      className={`h-full rounded-full ${barFillClass(est.ceilings.memory_utilization_pct)}`}
                      style={{ width: `${Math.min(est.ceilings.memory_utilization_pct, 100)}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Efficiency Summary */}
              <div className="mt-4 grid grid-cols-3 gap-2 rounded-[12px] bg-[#F8FAFD] px-2 py-2.5 text-center">
                <div>
                  <div className="text-[10.5px] font-medium text-[#7C8BA1]">W / Cam</div>
                  <div className="mt-0.5 font-mono-num text-[12px] font-bold text-[#14223B]">
                    {est.watt_per_stream !== null ? `${est.watt_per_stream.toFixed(1)} W` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] font-medium text-[#7C8BA1]">
                    {isIndustrialMode ? '€ / Cam' : '$ / Cam'}
                  </div>
                  <div className="mt-0.5 font-mono-num text-[12px] font-bold text-[#14223B]">
                    {isIndustrialMode
                      ? est.cost_per_stream_eur !== null
                        ? `€${est.cost_per_stream_eur.toFixed(0)}`
                        : '—'
                      : est.cost_per_stream_usd !== null
                        ? `$${est.cost_per_stream_usd.toFixed(0)}`
                        : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] font-medium text-[#7C8BA1]">NVDLA</div>
                  <div
                    className={`mt-0.5 font-mono-num text-[12px] font-bold ${
                      est.nvdla_cores > 0 ? 'text-[#16A34A]' : 'text-[#F26522]'
                    }`}
                  >
                    {est.nvdla_cores > 0 ? `${est.nvdla_cores}x` : '0'}
                  </div>
                </div>
              </div>

              {/* Actionable Hardware Readiness & Constraint Badges */}
              <div className="mt-3 space-y-1.5">
                {!est.has_nvenc || est.nvdla_cores === 0 ? (
                  <div className="flex items-center gap-1.5 rounded-[9px] bg-[#FFF5ED] px-2.5 py-1.5 text-[11px] font-semibold text-[#C2410C]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#F26522]" />
                    <span>{est.deployment_badge || 'No HW NVENC / No DLA · Prototype Only'}</span>
                  </div>
                ) : (
                  <div
                    className={`flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-[11px] font-semibold ${
                      isIndustrialMode
                        ? 'bg-[#ECFDF5] text-[#15803D]'
                        : 'bg-[#F4F7FC] text-[#4E5D78]'
                    }`}
                  >
                    <CheckCircle2
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isIndustrialMode ? 'text-[#16A34A]' : 'text-[#2563EB]'
                      }`}
                    />
                    <span>{est.deployment_badge}</span>
                  </div>
                )}
                {est.ceilings.compute_bandwidth_capped && (
                  <div className="rounded-[9px] bg-[#F4F7FC] px-2.5 py-1.5 font-mono-num text-[11px] font-medium text-[#4E5D78]">
                    BW-capped ({est.memory_bandwidth_gbps} GB/s)
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
}
