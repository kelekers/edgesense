import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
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

function bottleneckBadgeStyle(bottleneck: BottleneckType): string {
  switch (bottleneck) {
    case 'DECODE_BOUND':
      return 'border-[#0284C7]/40 bg-[#F0F9FF] text-[#0369A1]';
    case 'COMPUTE_BOUND':
      return 'border-[#D97706]/40 bg-[#FFFBEB] text-[#B45309]';
    case 'MEMORY_BOUND':
      return 'border-[#DC2626]/40 bg-[#FEF2F2] text-[#B91C1C]';
  }
}

function utilizationBarColor(pct: number): string {
  if (pct > 100) return 'bg-[#DC2626]';
  if (pct >= 80) return 'bg-[#D97706]';
  return 'bg-[#0284C7]';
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
          setError(err instanceof Error ? err.message : 'Failed to compute Jetson estimate');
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
    <div className="space-y-4">
      {/* Explicit Analytical Model Banner */}
      <section className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#D97706]/40 bg-[#FFFBEB] px-4 py-2.5 text-[12px] text-[#92400E]">
        <div className="flex items-center gap-2">
          <Info className="h-4 w-4 shrink-0 text-[#D97706]" />
          <span>
            <strong className="font-semibold">ANALYTICAL JETSON MODEL:</strong> Deterministic
            NVDEC + Roofline Compute + Unified RAM solver (
            <code className="font-mono-num text-[11px]">backend/app/estimators/roofline.py</code>).
            Sustained utilization is modeled conservatively (0.30&ndash;0.45), not brochure sparse
            peak TOPS.
          </span>
        </div>
        <span className="font-mono-num text-[11px] font-semibold">
          {loading ? 'Solving...' : matrix?.epistemic_label ?? 'ANALYTICAL_ROOFLINE_ESTIMATE'}
        </span>
      </section>

      {/* Interactive Workload Sliders */}
      <section className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {/* Cameras (+ paired mics) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <label htmlFor="jetson-cameras" className="font-medium text-[#0F172A]">
                Camera + Mic Pairs
              </label>
              <span className="font-mono-num font-semibold text-[#0284C7]">
                {req.num_cameras} cam / {req.num_mics} mic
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
            <div className="flex justify-between font-mono-num text-[10px] text-[#64748B]">
              <span>1</span>
              <span>8</span>
              <span>16</span>
              <span>24</span>
              <span>32</span>
            </div>
          </div>

          {/* Target FPS */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <label htmlFor="jetson-fps" className="font-medium text-[#0F172A]">
                Target FPS / Camera
              </label>
              <span className="font-mono-num font-semibold text-[#0284C7]">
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
            <div className="flex justify-between font-mono-num text-[10px] text-[#64748B]">
              <span>1</span>
              <span>15</span>
              <span>30</span>
              <span>45</span>
              <span>60</span>
            </div>
          </div>

          {/* Effective Utilization */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <label htmlFor="jetson-util" className="font-medium text-[#0F172A]">
                Effective Utilization Factor
              </label>
              <span className="font-mono-num font-semibold text-[#0284C7]">
                {(req.effective_utilization * 100).toFixed(0)}% ({req.effective_utilization.toFixed(2)})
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
            <div className="flex justify-between font-mono-num text-[10px] text-[#64748B]">
              <span>0.30 (conservative)</span>
              <span>0.38</span>
              <span>0.45 (tuned TRT)</span>
            </div>
          </div>

          {/* Resolution Presets */}
          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-[#0F172A]">Decoded Resolution</span>
            <div className="flex flex-wrap gap-1">
              {RESOLUTIONS.map((res) => (
                <button
                  key={res}
                  type="button"
                  onClick={() => setReq((prev) => ({ ...prev, resolution: res }))}
                  className={`rounded border px-2.5 py-1 font-mono-num text-[12px] font-medium transition-colors ${
                    req.resolution === res
                      ? 'border-[#0284C7] bg-[#0284C7] text-[#FFFFFF]'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {res}
                </button>
              ))}
            </div>
          </div>

          {/* Precision & Audio Mode */}
          <div className="flex flex-wrap gap-4">
            <div className="space-y-1.5">
              <span className="block text-[12px] font-medium text-[#0F172A]">TensorRT Precision</span>
              <div className="inline-flex rounded border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
                {(['INT8', 'FP16'] as InferencePrecision[]).map((prec) => (
                  <button
                    key={prec}
                    type="button"
                    onClick={() => setReq((prev) => ({ ...prev, precision: prec }))}
                    className={`rounded px-3 py-1 font-mono-num text-[12px] font-medium ${
                      req.precision === prec
                        ? 'bg-[#0F172A] text-[#FFFFFF]'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    {prec}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-[12px] font-medium text-[#0F172A]">Audio Detector</span>
              <div className="inline-flex rounded border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
                {(['dsp', 'tiny_ae'] as AudioProcessingMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setReq((prev) => ({ ...prev, audio_mode: mode }))}
                    className={`rounded px-2.5 py-1 font-mono-num text-[12px] font-medium ${
                      req.audio_mode === mode
                        ? 'bg-[#0F172A] text-[#FFFFFF]'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Model Compute GFLOPs */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <label htmlFor="jetson-gflops" className="font-medium text-[#0F172A]">
                Vision Model Cost
              </label>
              <span className="font-mono-num font-semibold text-[#0284C7]">
                {req.model_gflops.toFixed(1)} GFLOPs/frame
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
            <div className="flex justify-between font-mono-num text-[10px] text-[#64748B]">
              <span>8.7 (YOLOv8n)</span>
              <span>28.6 (YOLOv8s)</span>
              <span>78.9 (YOLOv8m)</span>
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-md border border-[#DC2626]/40 bg-[#FEF2F2] px-4 py-2.5 text-[12px] text-[#991B1B]">
          {error}
        </div>
      )}

      {/* 4-Card Jetson Comparison Grid */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {matrix?.estimates.map((est) => {
          const isRecommended = matrix.recommended_profile_id === est.profile_id;
          return (
            <article
              key={est.profile_id}
              className={`flex flex-col justify-between rounded-md border bg-[#FFFFFF] p-4 ${
                isRecommended ? 'border-[#0284C7] ring-1 ring-[#0284C7]/25' : 'border-[#E2E8F0]'
              }`}
            >
              <div>
                {/* Card Header */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold text-[#0F172A]">
                      {est.display_name}
                    </h3>
                    <div className="mt-0.5 font-mono-num text-[11px] text-[#475569]">
                      {est.ram_gb} GB LPDDR5 &middot; {est.tdp_w} W &middot; ${est.module_price_usd}
                    </div>
                  </div>
                  {isRecommended && (
                    <span className="rounded border border-[#0284C7]/40 bg-[#F0F9FF] px-1.5 py-0.5 font-mono-num text-[10px] font-semibold text-[#0369A1]">
                      RECOMMENDED
                    </span>
                  )}
                </div>

                {/* Feasibility & Bottleneck Badges */}
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono-num text-[11px] font-semibold ${
                      est.feasible
                        ? 'border-[#059669]/40 bg-[#ECFDF5] text-[#047857]'
                        : 'border-[#DC2626]/40 bg-[#FEF2F2] text-[#B91C1C]'
                    }`}
                  >
                    {est.feasible ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : (
                      <XCircle className="h-3 w-3" />
                    )}
                    {est.feasible ? 'FEASIBLE' : 'OVER CAPACITY'}
                  </span>
                  <span
                    className={`rounded border px-2 py-0.5 font-mono-num text-[11px] font-semibold ${bottleneckBadgeStyle(
                      est.primary_bottleneck,
                    )}`}
                  >
                    {est.primary_bottleneck}
                  </span>
                </div>

                {/* Max Supported Pairs */}
                <div className="mt-3 flex items-baseline justify-between rounded border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
                  <span className="text-[11px] font-medium text-[#475569]">Max Supported Pairs</span>
                  <span className="font-mono-num text-[22px] font-bold text-[#0F172A]">
                    {est.max_supported_pairs}
                  </span>
                </div>

                {/* 3 Independent Ceilings */}
                <div className="mt-3 space-y-2.5 text-[11px]">
                  {/* Decode Ceiling */}
                  <div>
                    <div className="flex justify-between font-mono-num">
                      <span className="text-[#475569]">
                        NVDEC Decode (max {est.ceilings.decode_max_pairs})
                      </span>
                      <span className="font-medium text-[#0F172A]">
                        {est.ceilings.decode_utilization_pct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#E2E8F0]">
                      <div
                        className={`h-full ${utilizationBarColor(est.ceilings.decode_utilization_pct)}`}
                        style={{ width: `${Math.min(est.ceilings.decode_utilization_pct, 100)}%` }}
                      />
                    </div>
                  </div>

                  {/* Compute Ceiling */}
                  <div>
                    <div className="flex justify-between font-mono-num">
                      <span className="text-[#475569]">
                        Compute Roof (max {est.ceilings.compute_max_pairs})
                      </span>
                      <span className="font-medium text-[#0F172A]">
                        {est.ceilings.compute_utilization_pct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#E2E8F0]">
                      <div
                        className={`h-full ${utilizationBarColor(est.ceilings.compute_utilization_pct)}`}
                        style={{ width: `${Math.min(est.ceilings.compute_utilization_pct, 100)}%` }}
                      />
                    </div>
                    <div className="mt-0.5 font-mono-num text-[10px] text-[#64748B]">
                      {est.ceilings.required_gops.toFixed(0)} /{' '}
                      {est.ceilings.effective_gops.toFixed(0)} eff GOPS
                    </div>
                  </div>

                  {/* Memory Ceiling */}
                  <div>
                    <div className="flex justify-between font-mono-num">
                      <span className="text-[#475569]">
                        Unified RAM (max {est.ceilings.memory_max_pairs})
                      </span>
                      <span className="font-medium text-[#0F172A]">
                        {est.ceilings.memory_utilization_pct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#E2E8F0]">
                      <div
                        className={`h-full ${utilizationBarColor(est.ceilings.memory_utilization_pct)}`}
                        style={{ width: `${Math.min(est.ceilings.memory_utilization_pct, 100)}%` }}
                      />
                    </div>
                    <div className="mt-0.5 font-mono-num text-[10px] text-[#64748B]">
                      {est.ceilings.required_ram_gb.toFixed(2)} /{' '}
                      {est.ceilings.available_ram_gb.toFixed(2)} GB avail
                    </div>
                  </div>
                </div>

                {/* Efficiency Metrics */}
                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#E2E8F0] pt-3 text-center">
                  <div>
                    <div className="text-[10px] uppercase text-[#64748B]">W / Stream</div>
                    <div className="font-mono-num text-[12px] font-semibold text-[#0F172A]">
                      {est.watt_per_stream !== null ? `${est.watt_per_stream.toFixed(2)} W` : 'N/A'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-[#64748B]">Cost / Stream</div>
                    <div className="font-mono-num text-[12px] font-semibold text-[#0F172A]">
                      {est.cost_per_stream_usd !== null
                        ? `$${est.cost_per_stream_usd.toFixed(2)}`
                        : 'N/A'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-[#64748B]">HW NVENC</div>
                    <div
                      className={`font-mono-num text-[12px] font-semibold ${
                        est.has_nvenc ? 'text-[#059669]' : 'text-[#D97706]'
                      }`}
                    >
                      {est.has_nvenc ? 'YES' : 'NONE'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Hardware Notes */}
              {est.hardware_notes.length > 0 && (
                <div className="mt-3 border-t border-[#E2E8F0] pt-2.5">
                  <div className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#475569]">
                    {!est.has_nvenc && <AlertTriangle className="h-3 w-3 text-[#D97706]" />}
                    <span>Hardware Notes</span>
                  </div>
                  <ul className="space-y-1 text-[11px] leading-snug text-[#475569]">
                    {est.hardware_notes.map((note, idx) => (
                      <li key={idx} className="flex gap-1.5">
                        <span className="text-[#94A3B8]">&bull;</span>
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
