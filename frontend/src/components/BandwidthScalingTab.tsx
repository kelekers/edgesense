import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, RefreshCw } from 'lucide-react';
import {
  downloadBenchExport,
  fetchBenchResults,
  type BenchExportFormat,
} from '../api/client';
import type { BenchResultsResponse, BenchmarkRunSummary } from '../types/api';

interface BandwidthScalingTabProps {
  refreshToken: number;
  deviceLabel: string | null;
}

function bpsToKBps(bps: number): number {
  return Number((bps / 8000).toFixed(2));
}

function formatBandwidthKBps(kbps: number, decimals = 1): string {
  if (kbps >= 1_000_000) return `${(kbps / 1_000_000).toFixed(decimals)} GB/s`;
  if (kbps >= 1_000) return `${(kbps / 1_000).toFixed(decimals)} MB/s`;
  return `${kbps.toFixed(kbps >= 100 ? 0 : decimals)} KB/s`;
}

function formatLogAxisTick(v: number | string): string {
  const num = Number(v);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(0)} GB/s`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(0)} MB/s`;
  return `${num} KB/s`;
}

function cleanHardwareLabel(
  provider: string | undefined,
  hostCpu: string | undefined,
  liveDevice: string | null,
): string {
  if (provider === 'CUDAExecutionProvider') {
    if (hostCpu && !/family\s+\d+|stepping\s+\d+/i.test(hostCpu)) {
      return hostCpu;
    }
    return liveDevice || 'NVIDIA GPU';
  }
  if (hostCpu && !/family\s+\d+|stepping\s+\d+/i.test(hostCpu)) {
    return hostCpu;
  }
  return 'CPU Mode';
}

interface IndexedRun {
  run: BenchmarkRunSummary;
  chartLabel: string;
  runIndexInGroup: number;
  groupTotal: number;
}

export function BandwidthScalingTab({ refreshToken, deviceLabel }: BandwidthScalingTabProps) {
  const [data, setData] = useState<BenchResultsResponse | null>(null);
  const [sourceMode, setSourceMode] = useState<'saved' | 'live'>('saved');
  const [exportFormat, setExportFormat] = useState<BenchExportFormat>('md');
  const [exporting, setExporting] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchBenchResults();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load benchmark results');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchBenchResults()
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load benchmark results');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  const indexedRuns: IndexedRun[] = useMemo(() => {
    const raw =
      sourceMode === 'live' && data?.live_runs.length
        ? data.live_runs
        : (data?.latest_report?.runs ?? []);
    const sorted = [...raw].sort((a, b) => a.num_streams - b.num_streams);

    const counts = new Map<number, number>();
    for (const r of sorted) {
      counts.set(r.num_streams, (counts.get(r.num_streams) ?? 0) + 1);
    }

    const seen = new Map<number, number>();
    const compact = sorted.length > 5;
    return sorted.map((run) => {
      const idx = (seen.get(run.num_streams) ?? 0) + 1;
      seen.set(run.num_streams, idx);
      const total = counts.get(run.num_streams) ?? 1;
      const base = `${run.num_streams} ${run.num_streams === 1 ? 'Cam' : 'Cams'}`;
      const chartLabel =
        total > 1 ? (compact ? `${run.num_streams}c #${idx}` : `${base} #${idx}`) : base;
      return { run, chartLabel, runIndexInGroup: idx, groupTotal: total };
    });
  }, [data, sourceMode]);

  const scalingChartData = useMemo(
    () =>
      indexedRuns.map(({ run: r, chartLabel }) => ({
        cameras: chartLabel,
        totalFps: Number(r.achieved_total_fps.toFixed(2)),
        perStreamFps: Number(r.achieved_per_stream_fps.toFixed(2)),
        meanLatencyMs: Number(r.mean_latency_ms.total_ms.toFixed(2)),
        p95LatencyMs: Number(r.p95_total_latency_ms.toFixed(2)),
      })),
    [indexedRuns],
  );

  const bandwidthChartData = useMemo(
    () =>
      indexedRuns.map(({ run: r, chartLabel }) => ({
        cameras: chartLabel,
        rawRgbKBps: bpsToKBps(r.bandwidth.raw_video_bps + r.bandwidth.raw_audio_bps),
        h264EstKBps: bpsToKBps(r.bandwidth.encoded_h264_est_bps + r.bandwidth.raw_audio_bps),
        filteredEdgeKBps: bpsToKBps(r.bandwidth.filtered_edge_bps),
      })),
    [indexedRuns],
  );

  const bandwidthYAxis = useMemo(() => {
    const allVals = bandwidthChartData
      .flatMap((d) => [d.rawRgbKBps, d.h264EstKBps, d.filteredEdgeKBps])
      .filter((v) => v > 0);
    const minVal = allVals.length > 0 ? Math.min(...allVals) : 10;
    const maxVal = allVals.length > 0 ? Math.max(...allVals) : 150_000;
    const yMin = minVal < 10 ? 1 : 10;
    // Use strict powers of 10 so every log10 gridline has uniform spacing and never clips.
    const yMax = maxVal > 1_000_000 ? 10_000_000 : 1_000_000;
    const ticks: number[] = [];
    for (let t = yMin; t <= yMax; t *= 10) {
      ticks.push(t);
    }
    return { domain: [yMin, yMax] as [number, number], ticks };
  }, [bandwidthChartData]);

  const reportMeta = data?.latest_report;
  const hwLabel = cleanHardwareLabel(
    reportMeta?.execution_provider,
    reportMeta?.host_cpu,
    deviceLabel,
  );

  const handleExport = useCallback(async () => {
    setExporting(true);
    setError(null);
    try {
      await downloadBenchExport(exportFormat, sourceMode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export benchmark report');
    } finally {
      setExporting(false);
    }
  }, [exportFormat, sourceMode]);

  return (
    <div className="space-y-5">
      {/* Compact Action Bar */}
      <section className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex h-[36px] items-center gap-2 rounded-[10px] border border-[#E6EAF2] bg-white px-3.5 text-[12px] font-semibold text-[#14223B] shadow-[0_1px_4px_rgba(20,34,59,0.03)]">
            <span className="h-2 w-2 rounded-full bg-[#16A34A]" />
            {hwLabel}
          </span>

          {data && data.live_runs.length > 0 && (
            <div className="inline-flex h-[36px] items-center rounded-[10px] border border-[#E6EAF2] bg-white p-1 text-[12px] shadow-[0_1px_4px_rgba(20,34,59,0.03)]">
              <button
                type="button"
                onClick={() => setSourceMode('saved')}
                className={`rounded-[7px] px-3 py-1 font-semibold transition-colors ${
                  sourceMode === 'saved'
                    ? 'bg-[#14223B] text-white shadow-2xs'
                    : 'text-[#5A6A85] hover:text-[#14223B]'
                }`}
              >
                Saved (<span className="font-mono-num">{data.latest_report?.runs.length ?? 0}</span>)
              </button>
              <button
                type="button"
                onClick={() => setSourceMode('live')}
                className={`rounded-[7px] px-3 py-1 font-semibold transition-colors ${
                  sourceMode === 'live'
                    ? 'bg-[#14223B] text-white shadow-2xs'
                    : 'text-[#5A6A85] hover:text-[#14223B]'
                }`}
              >
                Session (<span className="font-mono-num">{data.live_runs.length}</span>)
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex h-[36px] items-stretch overflow-hidden rounded-[10px] border border-[#E6EAF2] bg-white shadow-[0_1px_4px_rgba(20,34,59,0.03)]">
            <select
              aria-label="Export format"
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as BenchExportFormat)}
              className="cursor-pointer bg-transparent px-3 text-[12px] font-semibold text-[#14223B] focus:outline-none"
            >
              <option value="md">Markdown</option>
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
            </select>
            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={exporting || indexedRuns.length === 0}
              className="inline-flex items-center gap-1.5 bg-[#F26522] px-3.5 text-[12px] font-bold text-white transition-colors hover:bg-[#DC5415] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exporting ? 'Exporting…' : 'Export'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex h-[36px] items-center gap-1.5 rounded-[10px] border border-[#E6EAF2] bg-white px-3.5 text-[12px] font-semibold text-[#14223B] shadow-[0_1px_4px_rgba(20,34,59,0.03)] transition-colors hover:bg-[#F8FAFD] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-[12px] border border-[#F26522]/35 bg-[#FFF3EB] px-4 py-2.5 text-[13px] font-medium text-[#9A3412]">
          {error}
        </div>
      )}

      {/* Charts */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Throughput & Latency */}
        <div className="es-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[14.5px] font-bold text-[#14223B]">Throughput &amp; Latency</h3>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px] font-medium text-[#4E5D78]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[3px] bg-[#14223B]" />
                Total FPS
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[3px] bg-[#93C5FD]" />
                FPS/Cam
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-[2.5px] w-3.5 rounded-full bg-[#F26522]" />
                Avg ms
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3.5 border-t-2 border-dashed border-[#2563EB]" />
                P95 ms
              </span>
            </div>
          </div>

          <div className="h-[272px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={scalingChartData}
                margin={{ top: 12, right: 8, left: 4, bottom: 4 }}
              >
                <CartesianGrid vertical={false} stroke="#EEF2F7" />
                <XAxis
                  dataKey="cameras"
                  axisLine={false}
                  tickLine={false}
                  interval={0}
                  tickMargin={8}
                  tick={{
                    fontSize: 11.5,
                    fill: '#4E5D78',
                    fontWeight: 500,
                    fontFamily: 'Plus Jakarta Sans, sans-serif',
                  }}
                />
                <YAxis
                  yAxisId="fps"
                  width={46}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  label={{
                    value: 'FPS',
                    angle: -90,
                    position: 'insideLeft',
                    offset: 4,
                    style: { fontSize: 11, fill: '#64748B', fontWeight: 500 },
                  }}
                />
                <YAxis
                  yAxisId="ms"
                  orientation="right"
                  width={54}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: '#F26522', fontFamily: 'JetBrains Mono, monospace' }}
                  label={{
                    value: 'Frame Time (ms)',
                    angle: 90,
                    position: 'insideRight',
                    offset: 4,
                    style: { fontSize: 11, fill: '#F26522', fontWeight: 500 },
                  }}
                />
                <Tooltip
                  formatter={(val, name) => {
                    const num = Number(val ?? 0);
                    const label = String(name ?? '');
                    if (label.includes('ms')) return [`${num.toFixed(1)} ms`, label];
                    return [`${num.toFixed(1)} FPS`, label];
                  }}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E6EAF2',
                    borderRadius: '12px',
                    boxShadow: '0 8px 24px rgba(20, 34, 59, 0.10)',
                    fontSize: '12px',
                    fontFamily: 'Plus Jakarta Sans, sans-serif',
                  }}
                />
                <Bar
                  yAxisId="fps"
                  dataKey="totalFps"
                  name="Total FPS"
                  fill="#14223B"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={22}
                />
                <Bar
                  yAxisId="fps"
                  dataKey="perStreamFps"
                  name="FPS/Cam"
                  fill="#93C5FD"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={22}
                />
                <Line
                  yAxisId="ms"
                  type="monotone"
                  dataKey="meanLatencyMs"
                  name="Avg (ms)"
                  stroke="#F26522"
                  strokeWidth={2.2}
                  dot={{ r: 3.5, fill: '#F26522', stroke: '#FFFFFF', strokeWidth: 1.5 }}
                  activeDot={{ r: 5 }}
                />
                <Line
                  yAxisId="ms"
                  type="monotone"
                  dataKey="p95LatencyMs"
                  name="P95 (ms)"
                  stroke="#2563EB"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  dot={{ r: 3, fill: '#2563EB', stroke: '#FFFFFF', strokeWidth: 1.5 }}
                  activeDot={{ r: 4.5 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Bandwidth (Log Scale) */}
        <div className="es-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[14.5px] font-bold text-[#14223B]">Bandwidth (Log Scale)</h3>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px] font-medium text-[#4E5D78]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[3px] bg-[#CBD5E1]" />
                Raw Video
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[3px] bg-[#2563EB]" />
                H.264
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[3px] bg-[#16A34A]" />
                Edge Events
              </span>
            </div>
          </div>

          <div className="h-[272px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={bandwidthChartData}
                barGap={3}
                margin={{ top: 12, right: 12, left: 4, bottom: 4 }}
              >
                <CartesianGrid vertical={false} stroke="#EEF2F7" />
                <XAxis
                  dataKey="cameras"
                  axisLine={false}
                  tickLine={false}
                  interval={0}
                  tickMargin={8}
                  tick={{
                    fontSize: 11.5,
                    fill: '#4E5D78',
                    fontWeight: 500,
                    fontFamily: 'Plus Jakarta Sans, sans-serif',
                  }}
                />
                <YAxis
                  scale="log"
                  domain={bandwidthYAxis.domain}
                  ticks={bandwidthYAxis.ticks}
                  width={72}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  tickFormatter={formatLogAxisTick}
                />
                <Tooltip
                  formatter={(val, name) => [
                    formatBandwidthKBps(Number(val ?? 0)),
                    String(name ?? ''),
                  ]}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E6EAF2',
                    borderRadius: '12px',
                    boxShadow: '0 8px 24px rgba(20, 34, 59, 0.10)',
                    fontSize: '12px',
                    fontFamily: 'Plus Jakarta Sans, sans-serif',
                  }}
                />
                <Bar
                  dataKey="rawRgbKBps"
                  name="Raw Video"
                  fill="#CBD5E1"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={20}
                />
                <Bar
                  dataKey="h264EstKBps"
                  name="H.264"
                  fill="#2563EB"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={20}
                />
                <Bar
                  dataKey="filteredEdgeKBps"
                  name="Edge Events"
                  fill="#16A34A"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={20}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Measured Data Table */}
      <section className="es-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#EEF2F7] px-5 py-3.5">
          <h3 className="text-[14.5px] font-bold text-[#14223B]">Benchmark Runs</h3>
          <span className="rounded-full border border-[#E6EAF2] bg-[#F8FAFD] px-2.5 py-0.5 font-mono-num text-[11.5px] font-semibold text-[#5A6A85]">
            {indexedRuns.length} {indexedRuns.length === 1 ? 'run' : 'runs'}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[#EEF2F7] bg-[#F8FAFD] text-[11px] font-semibold tracking-[0.02em] text-[#5A6A85]">
                <th className="whitespace-nowrap px-5 py-3">Workload</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">Frames</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">Total FPS</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">FPS/Cam</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">Infer</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">Avg</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">P95</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">Raw</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">H.264</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">Edge</th>
                <th className="whitespace-nowrap px-3 py-3 text-right">vs Raw</th>
                <th className="whitespace-nowrap px-5 py-3 text-right">vs H.264</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF2F7]">
              {indexedRuns.length > 0 ? (
                indexedRuns.map(({ run: r, runIndexInGroup, groupTotal }, i) => (
                  <tr
                    key={`${r.num_streams}-${r.duration_sec}-${i}`}
                    className="transition-colors hover:bg-[#F8FAFD]"
                  >
                    <td className="whitespace-nowrap px-5 py-3 font-semibold text-[#14223B]">
                      <span className="font-mono-num">{r.num_streams}</span>{' '}
                      <span className="text-[#4E5D78]">
                        {r.num_streams === 1 ? 'Cam' : 'Cams'}
                      </span>
                      {groupTotal > 1 && (
                        <span className="ml-1.5 rounded bg-[#F1F5F9] px-1.5 py-0.5 font-mono-num text-[10.5px] font-semibold text-[#64748B]">
                          #{runIndexInGroup}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num text-[#5A6A85]">
                      {r.frames_processed.toLocaleString()}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num font-bold text-[#14223B]">
                      {r.achieved_total_fps.toFixed(1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num text-[#5A6A85]">
                      {r.achieved_per_stream_fps.toFixed(1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num text-[#14223B]">
                      {r.mean_latency_ms.infer_ms.toFixed(1)} ms
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num text-[#14223B]">
                      {r.mean_latency_ms.total_ms.toFixed(1)} ms
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num font-semibold text-[#F26522]">
                      {r.p95_total_latency_ms.toFixed(1)} ms
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num text-[#5A6A85]">
                      {formatBandwidthKBps(
                        bpsToKBps(r.bandwidth.raw_video_bps + r.bandwidth.raw_audio_bps),
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num text-[#5A6A85]">
                      {formatBandwidthKBps(
                        bpsToKBps(r.bandwidth.encoded_h264_est_bps + r.bandwidth.raw_audio_bps),
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num font-bold text-[#14223B]">
                      {formatBandwidthKBps(bpsToKBps(r.bandwidth.filtered_edge_bps))}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono-num font-semibold text-[#15803D]">
                      {r.bandwidth.reduction_pct.toFixed(2)}%
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right">
                      <span className="inline-block rounded-md bg-[#ECFDF5] px-2 py-0.5 font-mono-num text-[12px] font-bold text-[#15803D]">
                        {r.bandwidth.h264_reduction_pct.toFixed(1)}%
                      </span>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={12} className="px-5 py-8 text-center text-[13px] text-[#7C8BA1]">
                    {loading ? 'Loading…' : 'No benchmark runs yet.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
