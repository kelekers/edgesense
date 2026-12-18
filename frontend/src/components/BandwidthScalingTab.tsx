import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { RefreshCw } from 'lucide-react';
import { fetchBenchResults } from '../api/client';
import type { BenchResultsResponse, BenchmarkRunSummary } from '../types/api';

interface BandwidthScalingTabProps {
  refreshToken: number;
}

function bpsToKBps(bps: number): number {
  return Number((bps / 8000).toFixed(2));
}

export function BandwidthScalingTab({ refreshToken }: BandwidthScalingTabProps) {
  const [data, setData] = useState<BenchResultsResponse | null>(null);
  const [sourceMode, setSourceMode] = useState<'saved' | 'live'>('saved');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchBenchResults();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load benchmark results');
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
          setError(err instanceof Error ? err.message : 'Failed to load benchmark results');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  const runs: BenchmarkRunSummary[] = useMemo(() => {
    const raw =
      sourceMode === 'live' && data?.live_runs.length
        ? data.live_runs
        : (data?.latest_report?.runs ?? []);
    return [...raw].sort((a, b) => a.num_streams - b.num_streams);
  }, [data, sourceMode]);

  const scalingChartData = useMemo(
    () =>
      runs.map((r) => ({
        streams: `${r.num_streams}x`,
        numStreams: r.num_streams,
        totalFps: r.achieved_total_fps,
        perStreamFps: r.achieved_per_stream_fps,
        meanLatencyMs: Number(r.mean_latency_ms.total_ms.toFixed(2)),
        p95LatencyMs: r.p95_total_latency_ms,
      })),
    [runs],
  );

  const bandwidthChartData = useMemo(
    () =>
      runs.map((r) => ({
        streams: `${r.num_streams}x`,
        rawRgbKBps: bpsToKBps(r.bandwidth.raw_video_bps + r.bandwidth.raw_audio_bps),
        h264EstKBps: bpsToKBps(r.bandwidth.encoded_h264_est_bps + r.bandwidth.raw_audio_bps),
        filteredEdgeKBps: bpsToKBps(r.bandwidth.filtered_edge_bps),
      })),
    [runs],
  );

  const reportMeta = data?.latest_report;

  return (
    <div className="space-y-4">
      {/* Header / Source Strip */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-4 py-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[14px] font-semibold text-[#0F172A]">
              Empirical Multi-Stream Scaling &amp; Bandwidth Accounting
            </h2>
            {reportMeta && (
              <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 font-mono-num text-[11px] text-[#475569]">
                {reportMeta.execution_provider} &middot; {reportMeta.host_cpu}
              </span>
            )}
          </div>
          <p className="font-mono-num text-[11px] text-[#475569]">
            {reportMeta
              ? `Saved report: ${reportMeta.created_at_utc} | Files: ${data?.available_files.length ?? 0}`
              : 'No saved JSON report found in benchmarks/results/'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {data && data.live_runs.length > 0 && (
            <div className="inline-flex rounded border border-[#E2E8F0] bg-[#F8FAFC] p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => setSourceMode('saved')}
                className={`rounded px-2.5 py-1 font-medium ${
                  sourceMode === 'saved'
                    ? 'bg-[#0284C7] text-[#FFFFFF]'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                Saved CLI Runs ({data.latest_report?.runs.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setSourceMode('live')}
                className={`rounded px-2.5 py-1 font-medium ${
                  sourceMode === 'live'
                    ? 'bg-[#0284C7] text-[#FFFFFF]'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                Session Live Runs ({data.live_runs.length})
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="flex items-center gap-1.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-[12px] font-medium text-[#0F172A] hover:bg-[#F1F5F9] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-md border border-[#DC2626]/40 bg-[#FEF2F2] px-4 py-2.5 text-[12px] text-[#991B1B]">
          {error}
        </div>
      )}

      {/* Comparison Charts */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Chart 1: Stream Count vs FPS & Latency */}
        <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div className="mb-3">
            <h3 className="text-[14px] font-semibold text-[#0F172A]">
              Stream Count vs Throughput &amp; Latency
            </h3>
            <p className="text-[12px] text-[#475569]">
              Aggregate / per-stream achieved FPS (left axis) vs mean &amp; P95 latency ms (right axis)
            </p>
          </div>
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={scalingChartData} margin={{ top: 10, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis
                  dataKey="streams"
                  tick={{ fontSize: 12, fill: '#0F172A', fontFamily: 'JetBrains Mono, monospace' }}
                />
                <YAxis
                  yAxisId="fps"
                  tick={{ fontSize: 11, fill: '#0284C7', fontFamily: 'JetBrains Mono, monospace' }}
                  label={{
                    value: 'FPS',
                    angle: -90,
                    position: 'insideLeft',
                    style: { fontSize: 11, fill: '#0284C7' },
                  }}
                />
                <YAxis
                  yAxisId="ms"
                  orientation="right"
                  tick={{ fontSize: 11, fill: '#D97706', fontFamily: 'JetBrains Mono, monospace' }}
                  label={{
                    value: 'Latency (ms)',
                    angle: 90,
                    position: 'insideRight',
                    style: { fontSize: 11, fill: '#D97706' },
                  }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E2E8F0',
                    borderRadius: '4px',
                    fontSize: '12px',
                    fontFamily: 'JetBrains Mono, monospace',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar yAxisId="fps" dataKey="totalFps" name="Total FPS" fill="#0284C7" barSize={28} />
                <Bar
                  yAxisId="fps"
                  dataKey="perStreamFps"
                  name="FPS / Stream"
                  fill="#7DD3FC"
                  barSize={28}
                />
                <Line
                  yAxisId="ms"
                  type="monotone"
                  dataKey="meanLatencyMs"
                  name="Mean Latency (ms)"
                  stroke="#0F172A"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
                <Line
                  yAxisId="ms"
                  type="monotone"
                  dataKey="p95LatencyMs"
                  name="P95 Latency (ms)"
                  stroke="#D97706"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Chart 2: Raw RGB vs H.264 vs Filtered Edge KB/s */}
        <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div className="mb-3">
            <h3 className="text-[14px] font-semibold text-[#0F172A]">
              Raw RGB vs H.264 Est vs Filtered Edge (KB/s, Log Scale)
            </h3>
            <p className="text-[12px] text-[#475569]">
              Explicit accounting: uncompressed RGB+PCM vs 1.5 Mbps/cam H.264+PCM vs actual JSON+ALERT keyframes
            </p>
          </div>
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bandwidthChartData} margin={{ top: 10, right: 12, left: 8, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis
                  dataKey="streams"
                  tick={{ fontSize: 12, fill: '#0F172A', fontFamily: 'JetBrains Mono, monospace' }}
                />
                <YAxis
                  scale="log"
                  domain={[10, 'auto']}
                  allowDataOverflow
                  tick={{ fontSize: 11, fill: '#475569', fontFamily: 'JetBrains Mono, monospace' }}
                  tickFormatter={(v) => {
                    const num = Number(v);
                    if (num >= 1000) return `${(num / 1000).toFixed(0)} MB/s`;
                    return `${num} KB/s`;
                  }}
                />
                <Tooltip
                  formatter={(val) => `${Number(val ?? 0).toLocaleString()} KB/s`}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E2E8F0',
                    borderRadius: '4px',
                    fontSize: '12px',
                    fontFamily: 'JetBrains Mono, monospace',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar dataKey="rawRgbKBps" name="Raw RGB + Audio (KB/s)" fill="#94A3B8" />
                <Bar dataKey="h264EstKBps" name="H.264 Est + Audio (KB/s)" fill="#D97706" />
                <Bar dataKey="filteredEdgeKBps" name="Filtered Edge (KB/s)" fill="#059669" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Empirical Data Table */}
      <section className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-4">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-[#0F172A]">
            Saved Benchmark Runs — Tabular Telemetry
          </h3>
          <span className="font-mono-num text-[11px] text-[#475569]">
            {runs.length} run(s) loaded
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[11px] uppercase tracking-wider text-[#475569]">
                <th className="px-2.5 py-2 font-semibold">Streams</th>
                <th className="px-2.5 py-2 font-semibold text-right">Frames</th>
                <th className="px-2.5 py-2 font-semibold text-right">Total FPS</th>
                <th className="px-2.5 py-2 font-semibold text-right">FPS/Str</th>
                <th className="px-2.5 py-2 font-semibold text-right">Infer ms</th>
                <th className="px-2.5 py-2 font-semibold text-right">Mean ms</th>
                <th className="px-2.5 py-2 font-semibold text-right">P95 ms</th>
                <th className="px-2.5 py-2 font-semibold text-right">Raw KB/s</th>
                <th className="px-2.5 py-2 font-semibold text-right">H.264 KB/s</th>
                <th className="px-2.5 py-2 font-semibold text-right">Edge KB/s</th>
                <th className="px-2.5 py-2 font-semibold text-right">Raw Red%</th>
                <th className="px-2.5 py-2 font-semibold text-right">H.264 Red%</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] font-mono-num">
              {runs.length > 0 ? (
                runs.map((r, i) => (
                  <tr key={`${r.num_streams}-${r.duration_sec}-${i}`} className="hover:bg-[#F8FAFC]">
                    <td className="px-2.5 py-2 font-semibold text-[#0F172A]">{r.num_streams}</td>
                    <td className="px-2.5 py-2 text-right text-[#475569]">{r.frames_processed}</td>
                    <td className="px-2.5 py-2 text-right font-medium text-[#0284C7]">
                      {r.achieved_total_fps.toFixed(2)}
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#0F172A]">
                      {r.achieved_per_stream_fps.toFixed(2)}
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#0F172A]">
                      {r.mean_latency_ms.infer_ms.toFixed(2)}
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#0F172A]">
                      {r.mean_latency_ms.total_ms.toFixed(2)}
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#D97706]">
                      {r.p95_total_latency_ms.toFixed(2)}
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#475569]">
                      {bpsToKBps(r.bandwidth.raw_video_bps + r.bandwidth.raw_audio_bps).toLocaleString()}
                    </td>
                    <td className="px-2.5 py-2 text-right text-[#475569]">
                      {bpsToKBps(
                        r.bandwidth.encoded_h264_est_bps + r.bandwidth.raw_audio_bps,
                      ).toLocaleString()}
                    </td>
                    <td className="px-2.5 py-2 text-right font-medium text-[#059669]">
                      {bpsToKBps(r.bandwidth.filtered_edge_bps).toFixed(2)}
                    </td>
                    <td className="px-2.5 py-2 text-right font-medium text-[#059669]">
                      {r.bandwidth.reduction_pct.toFixed(3)}%
                    </td>
                    <td className="px-2.5 py-2 text-right font-medium text-[#059669]">
                      {r.bandwidth.h264_reduction_pct.toFixed(2)}%
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={12} className="px-2.5 py-6 text-center font-sans text-[#475569]">
                    {loading
                      ? 'Loading real benchmark runs...'
                      : 'No empirical benchmark runs available. Run benchmarks/scripts/run_cli_bench.py or a live bench.'}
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
