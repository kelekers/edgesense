import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Copy, Check, Play, Square, Radio, Eye, EyeOff, ShieldAlert, ShieldCheck } from 'lucide-react';
import { getTelemetryWsUrl, startBench, stopBench } from '../api/client';
import type {
  ModelPrecision,
  PreviewFrameMessage,
  TelemetryMessage,
  TelemetrySocketMessage,
} from '../types/api';

interface LiveBenchTabProps {
  onRunStopped?: () => void;
}

function formatBps(bps: number): string {
  const kbps = bps / 1000;
  if (kbps >= 1000) {
    return `${(kbps / 1000).toFixed(2)} Mbps`;
  }
  return `${kbps.toFixed(1)} kbps`;
}

function formatKBps(bps: number): string {
  const kBps = bps / 8000;
  if (kBps >= 1000) {
    return `${(kBps / 1000).toFixed(2)} MB/s`;
  }
  return `${kBps.toFixed(1)} KB/s`;
}

export function LiveBenchTab({ onRunStopped }: LiveBenchTabProps) {
  const [numStreams, setNumStreams] = useState<number>(2);
  const [precision, setPrecision] = useState<ModelPrecision>('fp32');
  const [includePreview, setIncludePreview] = useState<boolean>(true);
  const [wsState, setWsState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [telemetry, setTelemetry] = useState<TelemetryMessage | null>(null);
  const [previewMeta, setPreviewMeta] = useState<Omit<PreviewFrameMessage, 'jpeg_b64'> | null>(
    null,
  );
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (!active) return;
      setWsState('connecting');
      ws = new WebSocket(getTelemetryWsUrl());

      ws.onopen = () => {
        if (active) setWsState('connected');
      };

      ws.onmessage = (event: MessageEvent<string>) => {
        if (!active) return;
        try {
          const msg = JSON.parse(event.data) as TelemetrySocketMessage;
          if (msg.type === 'telemetry') {
            setTelemetry(msg);
          } else if (msg.type === 'preview') {
            setPreviewMeta({
              type: msg.type,
              measurement_source: msg.measurement_source,
              stream_id: msg.stream_id,
              timestamp_ns: msg.timestamp_ns,
              width: msg.width,
              height: msg.height,
              fusion_state: msg.fusion_state,
            });
            const canvas = canvasRef.current;
            if (canvas) {
              const img = new Image();
              img.onload = () => {
                canvas.width = msg.width;
                canvas.height = msg.height;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                  ctx.drawImage(img, 0, 0, msg.width, msg.height);
                }
              };
              img.src = `data:image/jpeg;base64,${msg.jpeg_b64}`;
            }
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (!active) return;
        setWsState('disconnected');
        reconnectTimer = window.setTimeout(connect, 2000);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();
    return () => {
      active = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  const isRunning = telemetry?.running ?? false;

  const handleToggleBench = async () => {
    setBusy(true);
    setError(null);
    try {
      if (isRunning) {
        await stopBench();
        onRunStopped?.();
      } else {
        await startBench({
          num_streams: numStreams,
          precision,
          audio_mode: 'dsp',
          include_preview: includePreview,
          preview_max_fps: 5.0,
          preview_max_width: 480,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle live benchmark');
    } finally {
      setBusy(false);
    }
  };

  const latencyChartData = useMemo(() => {
    const latest = telemetry?.latest_latency_ms;
    const mean = telemetry?.mean_latency_ms;
    return [
      {
        bucket: 'Latest Frame',
        Decode: latest?.decode_ms ?? 0,
        Preprocess: latest?.preprocess_ms ?? 0,
        Infer: latest?.infer_ms ?? 0,
        Fusion: latest?.fusion_ms ?? 0,
      },
      {
        bucket: 'Rolling Mean',
        Decode: mean?.decode_ms ?? 0,
        Preprocess: mean?.preprocess_ms ?? 0,
        Infer: mean?.infer_ms ?? 0,
        Fusion: mean?.fusion_ms ?? 0,
      },
    ];
  }, [telemetry]);

  const rawTotalBps =
    (telemetry?.bandwidth.raw_video_bps ?? 0) + (telemetry?.bandwidth.raw_audio_bps ?? 0);
  const h264TotalBps =
    (telemetry?.bandwidth.encoded_h264_est_bps ?? 0) + (telemetry?.bandwidth.raw_audio_bps ?? 0);
  const edgeBps = telemetry?.bandwidth.filtered_edge_bps ?? 0;

  const fusionState = telemetry?.overall_fusion_state ?? 'NORMAL';
  const latestEvent = telemetry?.latest_event ?? null;
  const latestEventJson = useMemo(() => {
    if (!latestEvent) return null;
    return JSON.stringify(latestEvent, null, 2);
  }, [latestEvent]);

  const handleCopyJson = async () => {
    if (!latestEventJson) return;
    try {
      await navigator.clipboard.writeText(latestEventJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="space-y-4">
      {/* Control Strip */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-4 py-3">
        <div className="flex flex-wrap items-center gap-4">
          {/* Stream Count Selector */}
          <div className="flex items-center gap-2">
            <span className="text-[12px] font-medium text-[#475569]">Streams</span>
            <div className="inline-flex rounded border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={isRunning || busy}
                  onClick={() => setNumStreams(n)}
                  className={`rounded px-2.5 py-1 font-mono-num text-[12px] font-medium transition-colors ${
                    numStreams === n
                      ? 'bg-[#0284C7] text-[#FFFFFF]'
                      : 'text-[#475569] hover:text-[#0F172A] disabled:opacity-50'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          {/* Precision Selector */}
          <div className="flex items-center gap-2">
            <span className="text-[12px] font-medium text-[#475569]">ONNX</span>
            <div className="inline-flex rounded border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
              {(['fp32', 'fp16'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={isRunning || busy}
                  onClick={() => setPrecision(p)}
                  className={`rounded px-2.5 py-1 font-mono-num text-[12px] font-medium uppercase transition-colors ${
                    precision === p
                      ? 'bg-[#0F172A] text-[#FFFFFF]'
                      : 'text-[#475569] hover:text-[#0F172A] disabled:opacity-50'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          {/* Preview Toggle */}
          <button
            type="button"
            disabled={isRunning || busy}
            onClick={() => setIncludePreview((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-50 ${
              includePreview
                ? 'border-[#0284C7]/40 bg-[#F0F9FF] text-[#0369A1]'
                : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]'
            }`}
          >
            {includePreview ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span>Preview &le;5 FPS</span>
          </button>
        </div>

        <div className="flex items-center gap-3">
          {/* WS Connection & Timer */}
          <div className="flex items-center gap-2 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono-num text-[11px] text-[#475569]">
            <Radio
              className={`h-3.5 w-3.5 ${
                wsState === 'connected'
                  ? 'text-[#059669]'
                  : wsState === 'connecting'
                    ? 'text-[#D97706]'
                    : 'text-[#DC2626]'
              }`}
            />
            <span className="uppercase">{wsState}</span>
            <span className="text-[#CBD5E1]">|</span>
            <span>{(telemetry?.elapsed_sec ?? 0).toFixed(1)}s</span>
            <span className="text-[#CBD5E1]">|</span>
            <span>{telemetry?.frames_processed ?? 0} frames</span>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleToggleBench}
            className={`flex items-center gap-1.5 rounded px-4 py-1.5 text-[13px] font-semibold text-[#FFFFFF] transition-colors disabled:opacity-60 ${
              isRunning
                ? 'bg-[#DC2626] hover:bg-[#B91C1C]'
                : 'bg-[#0284C7] hover:bg-[#0369A1]'
            }`}
          >
            {isRunning ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop Bench</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Start Bench</span>
              </>
            )}
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-md border border-[#DC2626]/40 bg-[#FEF2F2] px-4 py-2.5 text-[12px] text-[#991B1B]">
          {error}
        </div>
      )}

      {/* KPI Strip */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
            Throughput (Real Wall-Clock)
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono-num text-[26px] font-semibold text-[#0F172A]">
              {(telemetry?.achieved_total_fps ?? 0).toFixed(2)}
            </span>
            <span className="font-mono-num text-[12px] text-[#475569]">FPS total</span>
          </div>
          <div className="mt-1 font-mono-num text-[11px] text-[#475569]">
            {(telemetry?.achieved_per_stream_fps ?? 0).toFixed(2)} FPS/stream &middot;{' '}
            {telemetry?.num_streams || numStreams} stream(s)
          </div>
        </div>

        <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
            Pipeline Latency
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono-num text-[26px] font-semibold text-[#0F172A]">
              {(telemetry?.mean_latency_ms.total_ms ?? 0).toFixed(2)}
            </span>
            <span className="font-mono-num text-[12px] text-[#475569]">ms mean</span>
          </div>
          <div className="mt-1 font-mono-num text-[11px] text-[#475569]">
            P95: {(telemetry?.p95_total_latency_ms ?? 0).toFixed(2)} ms &middot; Latest:{' '}
            {(telemetry?.latest_latency_ms.total_ms ?? 0).toFixed(2)} ms
          </div>
        </div>

        <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
            Raw vs Filtered Edge Bandwidth
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono-num text-[26px] font-semibold text-[#0284C7]">
              {formatKBps(edgeBps)}
            </span>
            <span className="font-mono-num text-[12px] text-[#475569]">edge</span>
          </div>
          <div className="mt-1 font-mono-num text-[11px] text-[#475569]">
            Raw: {formatKBps(rawTotalBps)} &middot; H.264 est: {formatKBps(h264TotalBps)}
          </div>
        </div>

        <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
            Bandwidth Reduction
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono-num text-[26px] font-semibold text-[#059669]">
              {(telemetry?.bandwidth.reduction_pct ?? 0).toFixed(3)}%
            </span>
            <span className="font-mono-num text-[12px] text-[#475569]">vs Raw</span>
          </div>
          <div className="mt-1 font-mono-num text-[11px] text-[#475569]">
            vs H.264 baseline: {(telemetry?.bandwidth.h264_reduction_pct ?? 0).toFixed(2)}% &middot;
            Alerts: {telemetry?.alert_events ?? 0}
          </div>
        </div>
      </section>

      {/* Main Split: Stage Latency + Per-Stream Table | Fusion Badge + Throttled Preview */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          {/* Stage Latency Stacked Bar */}
          <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold text-[#0F172A]">
                  Stage Latency Breakdown (perf_counter_ns)
                </h2>
                <p className="text-[12px] text-[#475569]">
                  Measured decode, preprocess, ONNX Runtime inference, and cross-modal fusion time
                </p>
              </div>
              <div className="flex flex-wrap gap-3 font-mono-num text-[11px] text-[#475569]">
                <span>Dec: {(telemetry?.mean_latency_ms.decode_ms ?? 0).toFixed(2)}ms</span>
                <span>Pre: {(telemetry?.mean_latency_ms.preprocess_ms ?? 0).toFixed(2)}ms</span>
                <span>Inf: {(telemetry?.mean_latency_ms.infer_ms ?? 0).toFixed(2)}ms</span>
                <span>Fus: {(telemetry?.mean_latency_ms.fusion_ms ?? 0).toFixed(2)}ms</span>
              </div>
            </div>
            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={latencyChartData}
                  layout="vertical"
                  margin={{ top: 8, right: 20, left: 16, bottom: 8 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11, fill: '#475569', fontFamily: 'JetBrains Mono, monospace' }}
                    unit=" ms"
                  />
                  <YAxis
                    type="category"
                    dataKey="bucket"
                    width={96}
                    tick={{ fontSize: 12, fill: '#0F172A' }}
                  />
                  <Tooltip
                    formatter={(val) => `${Number(val ?? 0).toFixed(2)} ms`}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      border: '1px solid #E2E8F0',
                      borderRadius: '4px',
                      fontSize: '12px',
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar dataKey="Decode" stackId="lat" fill="#64748B" />
                  <Bar dataKey="Preprocess" stackId="lat" fill="#0EA5E9" />
                  <Bar dataKey="Infer" stackId="lat" fill="#0284C7" />
                  <Bar dataKey="Fusion" stackId="lat" fill="#059669" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Per-Stream Live Fusion Table */}
          <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-[#0F172A]">
                Per-Stream Cross-Modal Fusion State
              </h2>
              <span className="font-mono-num text-[11px] text-[#475569]">
                NORMAL 3 FPS &rarr; ALERT 15 FPS (3.0s burst)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[11px] uppercase tracking-wider text-[#475569]">
                    <th className="px-2.5 py-2 font-semibold">Stream</th>
                    <th className="px-2.5 py-2 font-semibold">State</th>
                    <th className="px-2.5 py-2 font-semibold">Target FPS</th>
                    <th className="px-2.5 py-2 font-semibold">Action Code</th>
                    <th className="px-2.5 py-2 font-semibold text-right">RMS dB</th>
                    <th className="px-2.5 py-2 font-semibold text-right">Anomaly</th>
                    <th className="px-2.5 py-2 font-semibold text-right">Frames</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] font-mono-num">
                  {telemetry && telemetry.streams.length > 0 ? (
                    telemetry.streams.map((s) => (
                      <tr key={s.stream_id} className="hover:bg-[#F8FAFC]">
                        <td className="px-2.5 py-2 font-medium text-[#0F172A]">{s.stream_id}</td>
                        <td className="px-2.5 py-2">
                          <span
                            className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                              s.fusion_state === 'ALERT'
                                ? 'border-[#DC2626]/40 bg-[#FEF2F2] text-[#B91C1C]'
                                : 'border-[#059669]/40 bg-[#ECFDF5] text-[#047857]'
                            }`}
                          >
                            {s.fusion_state}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 text-[#0F172A]">
                          {s.target_vision_fps.toFixed(0)} FPS
                        </td>
                        <td className="px-2.5 py-2 text-[#475569]">{s.recommended_action_code}</td>
                        <td className="px-2.5 py-2 text-right text-[#0F172A]">
                          {s.audio_metrics ? s.audio_metrics.rms_db.toFixed(1) : '—'}
                        </td>
                        <td className="px-2.5 py-2 text-right text-[#0F172A]">
                          {s.audio_metrics ? s.audio_metrics.anomaly_score.toFixed(2) : '—'}
                        </td>
                        <td className="px-2.5 py-2 text-right text-[#475569]">
                          {s.frames_processed}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={7} className="px-2.5 py-6 text-center font-sans text-[#475569]">
                        Start the live bench to inspect per-stream fusion state and audio telemetry.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right Column: Live Fusion State Badge + Throttled Preview Canvas */}
        <div className="space-y-4 lg:col-span-5">
          {/* Live Fusion State Badge Card */}
          <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                Live Fusion State
              </span>
              <span className="font-mono-num text-[11px] text-[#475569]">
                Wire: {formatBps(edgeBps)} ({telemetry?.bandwidth.json_bytes_sent ?? 0} B JSON /{' '}
                {telemetry?.bandwidth.keyframe_bytes_sent ?? 0} B KF)
              </span>
            </div>
            <div className="mt-2.5 flex items-center justify-between gap-3">
              <div
                className={`inline-flex items-center gap-2 rounded border px-3 py-1.5 font-mono-num text-[15px] font-bold ${
                  fusionState === 'ALERT'
                    ? 'border-[#DC2626] bg-[#FEF2F2] text-[#DC2626]'
                    : 'border-[#059669] bg-[#ECFDF5] text-[#059669]'
                }`}
              >
                {fusionState === 'ALERT' ? (
                  <ShieldAlert className="h-4 w-4" />
                ) : (
                  <ShieldCheck className="h-4 w-4" />
                )}
                <span>{fusionState}</span>
              </div>

              <div className="text-right font-mono-num text-[12px]">
                <div className="text-[#475569]">Recommended Action</div>
                <div className="font-semibold text-[#0F172A]">
                  {telemetry?.latest_event?.recommended_action_code ?? 'CONTINUE'}
                </div>
              </div>
            </div>
            {telemetry?.latest_event && telemetry.latest_event.triggers.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {telemetry.latest_event.triggers.map((trig) => (
                  <span
                    key={trig}
                    className="rounded border border-[#DC2626]/30 bg-[#FEF2F2] px-2 py-0.5 font-mono-num text-[11px] text-[#B91C1C]"
                  >
                    {trig}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Throttled Preview Canvas */}
          <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-[#0F172A]">
                Throttled Preview Canvas (cam_01)
              </h2>
              <span className="font-mono-num text-[11px] text-[#475569]">
                {previewMeta ? `${previewMeta.width}x${previewMeta.height} <=5 FPS` : 'Idle (<=480px)'}
              </span>
            </div>
            <div className="relative flex min-h-[280px] items-center justify-center overflow-hidden rounded border border-[#E2E8F0] bg-[#F8FAFC]">
              <canvas
                ref={canvasRef}
                className={`max-h-[340px] max-w-full object-contain ${
                  previewMeta ? 'block' : 'hidden'
                }`}
              />
              {!previewMeta && (
                <div className="px-4 text-center text-[12px] text-[#475569]">
                  Preview JPEG frames stream separately from JSON telemetry at &le;5 FPS and max
                  480px width while benchmark is running.
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Bottom: Live ROS2-Aligned JSON Payload Inspector */}
      <section className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold text-[#0F172A]">
              Live ROS2-Aligned Semantic Event Inspector
            </h2>
            <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 font-mono-num text-[11px] text-[#475569]">
              schema: 1.0-ros2-compat
            </span>
            {telemetry?.latest_event && (
              <span className="rounded border border-[#0284C7]/30 bg-[#F0F9FF] px-2 py-0.5 font-mono-num text-[11px] text-[#0369A1]">
                {telemetry.latest_event.payload_bytes} bytes UTF-8
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={!latestEventJson}
            onClick={handleCopyJson}
            className="flex items-center gap-1.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[12px] font-medium text-[#475569] hover:text-[#0F172A] disabled:opacity-40"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-[#059669]" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied' : 'Copy JSON'}</span>
          </button>
        </div>
        <pre className="max-h-[260px] overflow-auto rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3 font-mono-num text-[12px] leading-relaxed text-[#0F172A]">
          {latestEventJson ?? '// Waiting for live ROS2 semantic event payload...'}
        </pre>
      </section>
    </div>
  );
}
