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
        cameras: `${r.num_streams} ${r.num_streams === 1 ? 'Cam' : 'Cams'}`,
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
        cameras: `${r.num_streams} ${r.num_streams === 1 ? 'Cam' : 'Cams'}`,
        rawRgbKBps: bpsToKBps(r.bandwidth.raw_video_bps + r.bandwidth.raw_audio_bps),
        h264EstKBps: bpsToKBps(r.bandwidth.encoded_h264_est_bps + r.bandwidth.raw_audio_bps),
        filteredEdgeKBps: bpsToKBps(r.bandwidth.filtered_edge_bps),
      })),
    [runs],
  );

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
      {/* Header & Controls */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF] px-5 py-4">
        <div>
          <h2 className="text-[16px] font-bold tracking-tight text-[#18181B]">
            Multi-Camera Scaling &amp; Network Savings
          </h2>
          <p className="mt-0.5 text-[13px] text-[#52525B]">
            Measured directly on {hwLabel} across 1 to 4 concurrent workcell cameras.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {data && data.live_runs.length > 0 && (
            <div className="inline-flex rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => setSourceMode('saved')}
                className={`rounded-[4px] px-3 py-1 font-semibold transition-colors ${
                  sourceMode === 'saved'
                    ? 'bg-[#18181B] text-[#FFFFFF]'
                    : 'text-[#52525B] hover:text-[#18181B]'
                }`}
              >
                Saved Runs (<span className="font-mono-num">{data.latest_report?.runs.length ?? 0}</span>)
              </button>
              <button
                type="button"
                onClick={() => setSourceMode('live')}
                className={`rounded-[4px] px-3 py-1 font-semibold transition-colors ${
                  sourceMode === 'live'
                    ? 'bg-[#18181B] text-[#FFFFFF]'
                    : 'text-[#52525B] hover:text-[#18181B]'
                }`}
              >
                This Session (<span className="font-mono-num">{data.live_runs.length}</span>)
              </button>
            </div>
          )}

          <div className="inline-flex items-center overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
            <select
              aria-label="Export format"
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as BenchExportFormat)}
              className="bg-transparent px-2.5 py-1.5 text-[12px] font-medium text-[#18181B] focus:outline-none"
            >
              <option value="md">Markdown</option>
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
            </select>
            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={exporting || runs.length === 0}
              className="inline-flex items-center gap-1.5 border-l border-[#E4E4E7] bg-[#EA580C] px-3 py-1.5 text-[12px] font-semibold text-[#FFFFFF] hover:bg-[#C2410C] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exporting ? 'Exporting…' : 'Export'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] px-3 py-1.5 text-[12px] font-semibold text-[#18181B] hover:bg-[#EFEFED] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-[6px] border border-[#EA580C]/40 bg-[#FFF7ED] px-4 py-2.5 text-[13px] text-[#9A3412]">
          {error}
        </div>
      )}

      {/* Charts */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF] p-5">
          <div className="mb-4">
            <h3 className="text-[14px] font-semibold text-[#18181B]">
              Speed &amp; Frame Time by Camera Count
            </h3>
            <p className="text-[12px] text-[#71717A]">
              Frames processed per second vs average and 95th-percentile frame latency
            </p>
          </div>
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={scalingChartData}
                margin={{ top: 10, right: 12, left: 0, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E4E4E7" />
                <XAxis
                  dataKey="cameras"
                  tick={{ fontSize: 12, fill: '#18181B', fontFamily: 'Plus Jakarta Sans, sans-serif' }}
                />
                <YAxis
                  yAxisId="fps"
                  tick={{ fontSize: 11, fill: '#52525B', fontFamily: 'JetBrains Mono, monospace' }}
                  label={{
                    value: 'FPS',
                    angle: -90,
                    position: 'insideLeft',
                    style: { fontSize: 11, fill: '#52525B' },
                  }}
                />
                <YAxis
                  yAxisId="ms"
                  orientation="right"
                  tick={{ fontSize: 11, fill: '#EA580C', fontFamily: 'JetBrains Mono, monospace' }}
                  label={{
                    value: 'Frame Time (ms)',
                    angle: 90,
                    position: 'insideRight',
                    style: { fontSize: 11, fill: '#EA580C' },
                  }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E4E4E7',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontFamily: 'Plus Jakarta Sans, sans-serif',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar yAxisId="fps" dataKey="totalFps" name="Total FPS" fill="#18181B" barSize={26} />
                <Bar
                  yAxisId="fps"
                  dataKey="perStreamFps"
                  name="FPS / Camera"
                  fill="#A1A1AA"
                  barSize={26}
                />
                <Line
                  yAxisId="ms"
                  type="monotone"
                  dataKey="meanLatencyMs"
                  name="Avg Frame Time (ms)"
                  stroke="#EA580C"
                  strokeWidth={2}
                  dot={{ r: 3.5 }}
                />
                <Line
                  yAxisId="ms"
                  type="monotone"
                  dataKey="p95LatencyMs"
                  name="95th Percentile (ms)"
                  stroke="#71717A"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF] p-5">
          <div className="mb-4">
            <h3 className="text-[14px] font-semibold text-[#18181B]">
              Network Traffic Comparison (Log Scale)
            </h3>
            <p className="text-[12px] text-[#71717A]">
              Uncompressed video vs standard H.264 cameras vs EdgeSense event output
            </p>
          </div>
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={bandwidthChartData}
                margin={{ top: 10, right: 12, left: 8, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E4E4E7" />
                <XAxis
                  dataKey="cameras"
                  tick={{ fontSize: 12, fill: '#18181B', fontFamily: 'Plus Jakarta Sans, sans-serif' }}
                />
                <YAxis
                  scale="log"
                  domain={[10, 'auto']}
                  allowDataOverflow
                  tick={{ fontSize: 11, fill: '#52525B', fontFamily: 'JetBrains Mono, monospace' }}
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
                    border: '1px solid #E4E4E7',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontFamily: 'Plus Jakarta Sans, sans-serif',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar dataKey="rawRgbKBps" name="Raw Video + Audio" fill="#D4D4D8" />
                <Bar dataKey="h264EstKBps" name="Compressed H.264" fill="#71717A" />
                <Bar dataKey="filteredEdgeKBps" name="EdgeSense Events" fill="#15803D" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Clean Data Table */}
      <section className="overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
        <div className="flex items-center justify-between border-b border-[#E4E4E7] px-5 py-3.5">
          <h3 className="text-[14px] font-semibold text-[#18181B]">Measured Benchmark Runs</h3>
          <span className="text-[12px] text-[#71717A]">
            <span className="font-mono-num font-semibold text-[#18181B]">{runs.length}</span>{' '}
            {runs.length === 1 ? 'run' : 'runs'} loaded
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#E4E4E7] bg-[#F7F7F5] text-[12px] font-semibold text-[#52525B]">
                <th className="px-4 py-2.5">Cameras</th>
                <th className="px-3 py-2.5 text-right">Frames</th>
                <th className="px-3 py-2.5 text-right">Total FPS</th>
                <th className="px-3 py-2.5 text-right">FPS / Cam</th>
                <th className="px-3 py-2.5 text-right">AI Time</th>
                <th className="px-3 py-2.5 text-right">Avg Frame</th>
                <th className="px-3 py-2.5 text-right">P95 Frame</th>
                <th className="px-3 py-2.5 text-right">Raw Video</th>
                <th className="px-3 py-2.5 text-right">H.264 Est.</th>
                <th className="px-3 py-2.5 text-right">Edge Sent</th>
                <th className="px-3 py-2.5 text-right">Saved vs Raw</th>
                <th className="px-4 py-2.5 text-right">Saved vs H.264</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E4E4E7]">
              {runs.length > 0 ? (
                runs.map((r, i) => (
                  <tr key={`${r.num_streams}-${r.duration_sec}-${i}`} className="hover:bg-[#F7F7F5]/60">
                    <td className="px-4 py-2.5 font-mono-num font-semibold text-[#18181B]">
                      {r.num_streams}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num text-[#52525B]">
                      {r.frames_processed}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num font-semibold text-[#18181B]">
                      {r.achieved_total_fps.toFixed(1)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num text-[#52525B]">
                      {r.achieved_per_stream_fps.toFixed(1)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num text-[#18181B]">
                      {r.mean_latency_ms.infer_ms.toFixed(1)} ms
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num text-[#18181B]">
                      {r.mean_latency_ms.total_ms.toFixed(1)} ms
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num text-[#EA580C]">
                      {r.p95_total_latency_ms.toFixed(1)} ms
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num text-[#52525B]">
                      {(bpsToKBps(r.bandwidth.raw_video_bps + r.bandwidth.raw_audio_bps) / 1000).toFixed(1)} MB/s
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num text-[#52525B]">
                      {bpsToKBps(r.bandwidth.encoded_h264_est_bps + r.bandwidth.raw_audio_bps).toFixed(0)} KB/s
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num font-semibold text-[#15803D]">
                      {bpsToKBps(r.bandwidth.filtered_edge_bps).toFixed(1)} KB/s
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num font-semibold text-[#15803D]">
                      {r.bandwidth.reduction_pct.toFixed(2)}%
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono-num font-semibold text-[#15803D]">
                      {r.bandwidth.h264_reduction_pct.toFixed(1)}%
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={12} className="px-4 py-8 text-center text-[13px] text-[#71717A]">
                    {loading
                      ? 'Loading measured benchmark runs…'
                      : 'No benchmark runs recorded yet. Start a live monitoring run or run the CLI benchmark.'}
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
