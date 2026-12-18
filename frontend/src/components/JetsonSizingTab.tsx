import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { estimateJetsonMatrix } from '../api/client';
import type {
  AudioProcessingMode,
  BottleneckType,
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
};

function bottleneckLabel(bottleneck: BottleneckType): string {
  switch (bottleneck) {
    case 'DECODE_BOUND':
      return 'Video Decode Limit';
    case 'COMPUTE_BOUND':
      return 'AI Compute Limit';
    case 'MEMORY_BOUND':
      return 'Memory Limit';
  }
}

function barFillClass(pct: number): string {
  if (pct > 100) return 'bg-[#EA580C]';
  if (pct >= 80) return 'bg-[#EA580C]/80';
  return 'bg-[#18181B]';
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

  return (
    <div className="space-y-5">
      {/* Header Explanation (clear epistemic separation without badge clutter) */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF] px-5 py-4">
        <div>
          <h2 className="text-[16px] font-bold tracking-tight text-[#18181B]">
            NVIDIA Jetson Orin Hardware Sizing
          </h2>
          <p className="mt-0.5 text-[13px] text-[#52525B]">
            Hardware capacity estimate based on published Jetson video decode, sustained AI
            throughput (30–45% real-world utilization), and memory headroom — modeled separately
            from live local measurements.
          </p>
        </div>
        {loading && <span className="text-[12px] font-medium text-[#71717A]">Updating…</span>}
      </section>

      {/* Interactive Workload Sliders */}
      <section className="rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF] p-5">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {/* Cameras */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[13px]">
              <label htmlFor="jetson-cameras" className="font-semibold text-[#18181B]">
                Camera + Mic Pairs
              </label>
              <span className="font-mono-num font-semibold text-[#EA580C]">
                {req.num_cameras}
              </span>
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
            <div className="flex justify-between font-mono-num text-[11px] text-[#71717A]">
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
              <label htmlFor="jetson-fps" className="font-semibold text-[#18181B]">
                Target Frame Rate
              </label>
              <span className="font-mono-num font-semibold text-[#EA580C]">
                {req.target_fps} FPS
              </span>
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
            <div className="flex justify-between font-mono-num text-[11px] text-[#71717A]">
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
              <label htmlFor="jetson-util" className="font-semibold text-[#18181B]">
                Sustained Efficiency
              </label>
              <span className="font-mono-num font-semibold text-[#EA580C]">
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
            <div className="flex justify-between text-[11px] text-[#71717A]">
              <span>Conservative (30%)</span>
              <span>Tuned TensorRT (45%)</span>
            </div>
          </div>

          {/* Video Resolution */}
          <div className="space-y-2">
            <span className="block text-[13px] font-semibold text-[#18181B]">Video Resolution</span>
            <div className="flex flex-wrap gap-1.5">
              {RESOLUTIONS.map((res) => (
                <button
                  key={res}
                  type="button"
                  onClick={() => setReq((prev) => ({ ...prev, resolution: res }))}
                  className={`rounded-[6px] border px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                    req.resolution === res
                      ? 'border-[#18181B] bg-[#18181B] text-[#FFFFFF]'
                      : 'border-[#E4E4E7] bg-[#F7F7F5] text-[#52525B] hover:text-[#18181B]'
                  }`}
                >
                  {res}
                </button>
              ))}
            </div>
          </div>

          {/* Precision & Audio Detection */}
          <div className="flex flex-wrap gap-5">
            <div className="space-y-2">
              <span className="block text-[13px] font-semibold text-[#18181B]">AI Precision</span>
              <div className="inline-flex rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] p-0.5">
                {(['INT8', 'FP16'] as InferencePrecision[]).map((prec) => (
                  <button
                    key={prec}
                    type="button"
                    onClick={() => setReq((prev) => ({ ...prev, precision: prec }))}
                    className={`rounded-[4px] px-3 py-1 text-[12px] font-semibold transition-colors ${
                      req.precision === prec
                        ? 'bg-[#18181B] text-[#FFFFFF]'
                        : 'text-[#52525B] hover:text-[#18181B]'
                    }`}
                  >
                    {prec}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-[13px] font-semibold text-[#18181B]">
                Audio Analysis
              </span>
              <div className="inline-flex rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] p-0.5">
                {(
                  [
                    { id: 'dsp', label: 'Signal DSP' },
                    { id: 'tiny_ae', label: 'Neural Audio' },
                  ] as { id: AudioProcessingMode; label: string }[]
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setReq((prev) => ({ ...prev, audio_mode: mode.id }))}
                    className={`rounded-[4px] px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                      req.audio_mode === mode.id
                        ? 'bg-[#18181B] text-[#FFFFFF]'
                        : 'text-[#52525B] hover:text-[#18181B]'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Model Cost */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[13px]">
              <label htmlFor="jetson-gflops" className="font-semibold text-[#18181B]">
                Vision Model Size
              </label>
              <span className="font-mono-num font-semibold text-[#EA580C]">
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
            <div className="flex justify-between text-[11px] text-[#71717A]">
              <span>YOLOv8n (8.7)</span>
              <span>YOLOv8s (28.6)</span>
              <span>YOLOv8m (78.9)</span>
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-[6px] border border-[#EA580C]/40 bg-[#FFF7ED] px-4 py-2.5 text-[13px] text-[#9A3412]">
          {error}
        </div>
      )}

      {/* 4-Card Jetson Comparison Matrix */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {matrix?.estimates.map((est) => {
          const isRecommended = matrix.recommended_profile_id === est.profile_id;
          return (
            <article
              key={est.profile_id}
              className={`flex flex-col justify-between rounded-[6px] border bg-[#FFFFFF] p-5 ${
                isRecommended
                  ? 'border-[#EA580C] shadow-[inset_0_3px_0_0_#EA580C]'
                  : 'border-[#E4E4E7]'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-bold text-[#18181B]">{est.display_name}</h3>
                    <div className="mt-0.5 text-[12px] text-[#71717A]">
                      <span className="font-mono-num">{est.ram_gb}</span> GB RAM ·{' '}
                      <span className="font-mono-num">{est.tdp_w}</span> W ·{' '}
                      <span className="font-mono-num">${est.module_price_usd}</span>
                    </div>
                  </div>
                  {isRecommended && (
                    <span className="rounded-[4px] bg-[#FFF7ED] px-2 py-0.5 text-[11px] font-semibold text-[#EA580C]">
                      Best Fit
                    </span>
                  )}
                </div>

                {/* Feasibility & Primary Limit */}
                <div className="mt-3.5 flex items-center justify-between border-y border-[#E4E4E7] py-2.5 text-[12px]">
                  <span
                    className={`inline-flex items-center gap-1.5 font-semibold ${
                      est.feasible ? 'text-[#15803D]' : 'text-[#EA580C]'
                    }`}
                  >
                    {est.feasible ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5" />
                    )}
                    {est.feasible ? 'Fits Workload' : 'Over Capacity'}
                  </span>
                  <span className="font-medium text-[#52525B]">
                    {bottleneckLabel(est.primary_bottleneck)}
                  </span>
                </div>

                {/* Max Supported Cameras */}
                <div className="mt-3.5 flex items-baseline justify-between">
                  <span className="text-[12px] font-medium text-[#52525B]">
                    Max Supported Cameras
                  </span>
                  <span className="font-mono-num text-[26px] font-semibold text-[#18181B]">
                    {est.max_supported_pairs}
                  </span>
                </div>

                {/* Three Independent Limits */}
                <div className="mt-4 space-y-3 text-[12px]">
                  <div>
                    <div className="flex justify-between">
                      <span className="text-[#52525B]">
                        Video Decode (max{' '}
                        <span className="font-mono-num">{est.ceilings.decode_max_pairs}</span>)
                      </span>
                      <span className="font-mono-num font-semibold text-[#18181B]">
                        {est.ceilings.decode_utilization_pct.toFixed(0)}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#E4E4E7]">
                      <div
                        className={`h-full ${barFillClass(est.ceilings.decode_utilization_pct)}`}
                        style={{ width: `${Math.min(est.ceilings.decode_utilization_pct, 100)}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between">
                      <span className="text-[#52525B]">
                        AI Compute (max{' '}
                        <span className="font-mono-num">{est.ceilings.compute_max_pairs}</span>)
                      </span>
                      <span className="font-mono-num font-semibold text-[#18181B]">
                        {est.ceilings.compute_utilization_pct.toFixed(0)}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#E4E4E7]">
                      <div
                        className={`h-full ${barFillClass(est.ceilings.compute_utilization_pct)}`}
                        style={{ width: `${Math.min(est.ceilings.compute_utilization_pct, 100)}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between">
                      <span className="text-[#52525B]">
                        Unified Memory (max{' '}
                        <span className="font-mono-num">{est.ceilings.memory_max_pairs}</span>)
                      </span>
                      <span className="font-mono-num font-semibold text-[#18181B]">
                        {est.ceilings.memory_utilization_pct.toFixed(0)}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#E4E4E7]">
                      <div
                        className={`h-full ${barFillClass(est.ceilings.memory_utilization_pct)}`}
                        style={{ width: `${Math.min(est.ceilings.memory_utilization_pct, 100)}%` }}
                      />
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#71717A]">
                      <span className="font-mono-num">
                        {est.ceilings.required_ram_gb.toFixed(1)}
                      </span>{' '}
                      of{' '}
                      <span className="font-mono-num">
                        {est.ceilings.available_ram_gb.toFixed(1)}
                      </span>{' '}
                      GB usable
                    </div>
                  </div>
                </div>

                {/* Efficiency Summary */}
                <div className="mt-4 grid grid-cols-3 gap-2 border-t border-[#E4E4E7] pt-3 text-center">
                  <div>
                    <div className="text-[11px] text-[#71717A]">Power / Cam</div>
                    <div className="mt-0.5 font-mono-num text-[12px] font-semibold text-[#18181B]">
                      {est.watt_per_stream !== null ? `${est.watt_per_stream.toFixed(1)} W` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#71717A]">Cost / Cam</div>
                    <div className="mt-0.5 font-mono-num text-[12px] font-semibold text-[#18181B]">
                      {est.cost_per_stream_usd !== null
                        ? `$${est.cost_per_stream_usd.toFixed(0)}`
                        : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#71717A]">HW Encoder</div>
                    <div
                      className={`mt-0.5 text-[12px] font-semibold ${
                        est.has_nvenc ? 'text-[#15803D]' : 'text-[#EA580C]'
                      }`}
                    >
                      {est.has_nvenc ? 'Included' : 'None'}
                    </div>
                  </div>
                </div>
              </div>

              {est.hardware_notes.length > 0 && (
                <div className="mt-4 border-t border-[#E4E4E7] pt-3">
                  <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-[#52525B]">
                    {!est.has_nvenc && <AlertTriangle className="h-3.5 w-3.5 text-[#EA580C]" />}
                    <span>Hardware Notes</span>
                  </div>
                  <ul className="space-y-1 text-[12px] leading-snug text-[#52525B]">
                    {est.hardware_notes.map((note, idx) => (
                      <li key={idx} className="flex gap-1.5">
                        <span className="text-[#A1A1AA]">·</span>
                        <span>{note}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </article>
          );
        })}
      </section>
    </div>
  );
}
