import { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AudioWaveform } from 'lucide-react';

export interface LatencyHistoryPoint {
  elapsedSec: number;
  timeLabel: string;
  decodeMs: number;
  preprocessMs: number;
  inferMs: number;
  totalMs: number;
}

type WindowPreset = '30s' | '1m' | '5m' | 'all';

interface PerformanceOverviewCardProps {
  history: LatencyHistoryPoint[];
  decodeMs: number;
  preprocessMs: number;
  inferMs: number;
  exactTotalMs: number;
  p95Ms: number;
  hasMeasurements: boolean;
}

const WINDOW_OPTIONS: { id: WindowPreset; label: string; seconds: number | null }[] = [
  { id: '30s', label: '30s', seconds: 30 },
  { id: '1m', label: '1m', seconds: 60 },
  { id: '5m', label: '5m', seconds: 300 },
  { id: 'all', label: 'All', seconds: null },
];

export function PerformanceOverviewCard({
  history,
  decodeMs,
  preprocessMs,
  inferMs,
  exactTotalMs,
  p95Ms,
  hasMeasurements,
}: PerformanceOverviewCardProps) {
  const [windowPreset, setWindowPreset] = useState<WindowPreset>('1m');

  const visibleHistory = useMemo(() => {
    if (history.length === 0) return [];
    const opt = WINDOW_OPTIONS.find((o) => o.id === windowPreset);
    if (!opt || opt.seconds === null) return history;
    const latestSec = history[history.length - 1].elapsedSec;
    const cutoff = Math.max(0, latestSec - opt.seconds);
    return history.filter((pt) => pt.elapsedSec >= cutoff);
  }, [history, windowPreset]);

  return (
    <section className="es-card flex h-full flex-col p-5">
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <AudioWaveform className="h-[17px] w-[17px] text-[#14223B]" strokeWidth={2.2} />
          <h2 className="text-[14.5px] font-bold tracking-[-0.01em] text-[#14223B]">
            Performance Overview
          </h2>
        </div>

        {/* Time Window Segmented Pills */}
        <div className="inline-flex items-center gap-1 rounded-[10px] bg-[#F4F7FC] p-1">
          {WINDOW_OPTIONS.map((opt) => {
            const active = windowPreset === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setWindowPreset(opt.id)}
                className={`rounded-[7px] px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                  active
                    ? 'bg-[#14223B] text-white shadow-2xs'
                    : 'text-[#64748B] hover:text-[#14223B]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Chart + Right Stage Readouts */}
      <div className="grid flex-1 grid-cols-1 items-center gap-4 sm:grid-cols-[minmax(0,1fr)_132px]">
        <div className="h-[188px] w-full">
          {visibleHistory.length >= 2 ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={visibleHistory}
                margin={{ top: 10, right: 10, left: -12, bottom: 2 }}
              >
                <CartesianGrid vertical={false} stroke="#EEF2F7" />
                <XAxis
                  dataKey="timeLabel"
                  axisLine={false}
                  tickLine={false}
                  minTickGap={28}
                  tick={{
                    fontSize: 11,
                    fill: '#7C8BA1',
                    fontFamily: 'JetBrains Mono, monospace',
                  }}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  width={42}
                  tick={{
                    fontSize: 11,
                    fill: '#7C8BA1',
                    fontFamily: 'JetBrains Mono, monospace',
                  }}
                />
                <Tooltip
                  formatter={(value, name) => [`${Number(value ?? 0).toFixed(2)} ms`, String(name)]}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E6EAF2',
                    borderRadius: '12px',
                    boxShadow: '0 8px 24px rgba(20, 34, 59, 0.10)',
                    fontSize: '12px',
                    fontFamily: 'Plus Jakarta Sans, sans-serif',
                  }}
                  labelStyle={{
                    fontFamily: 'JetBrains Mono, monospace',
                    fontSize: '11px',
                    color: '#64748B',
                    marginBottom: '4px',
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="inferMs"
                  name="Inference"
                  stroke="#2563EB"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, fill: '#2563EB', strokeWidth: 0 }}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="preprocessMs"
                  name="Preprocess"
                  stroke="#F26522"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, fill: '#F26522', strokeWidth: 0 }}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="decodeMs"
                  name="Decode"
                  stroke="#94A3B8"
                  strokeWidth={1.6}
                  dot={false}
                  activeDot={{ r: 3.5, fill: '#94A3B8', strokeWidth: 0 }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className="flex h-full items-center justify-center rounded-[12px] border border-dashed border-[#E2E8F0] bg-[#FAFBFD] px-4 text-center">
              <p className="text-[12.5px] font-medium text-[#7C8BA1]">
                {hasMeasurements ? 'Collecting samples…' : 'Latency plots once running'}
              </p>
            </div>
          )}
        </div>

        {/* Vertical Stage Legend matching reference */}
        <div className="flex flex-row flex-wrap justify-between gap-3 border-t border-[#EEF2F7] pt-3 sm:flex-col sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4">
          <div className="flex items-start gap-2.5">
            <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[#2563EB]" />
            <div>
              <div className="text-[11.5px] font-medium text-[#64748B]">Inference</div>
              <div className="font-mono-num text-[13.5px] font-bold text-[#14223B]">
                {inferMs.toFixed(1)} ms
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[#F26522]" />
            <div>
              <div className="text-[11.5px] font-medium text-[#64748B]">Preprocess</div>
              <div className="font-mono-num text-[13.5px] font-bold text-[#14223B]">
                {preprocessMs.toFixed(1)} ms
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[#94A3B8]" />
            <div>
              <div className="text-[11.5px] font-medium text-[#64748B]">Decode</div>
              <div className="font-mono-num text-[13.5px] font-bold text-[#14223B]">
                {decodeMs.toFixed(1)} ms
              </div>
            </div>
          </div>

          {hasMeasurements && (
            <div className="w-full space-y-0.5 border-t border-[#EEF2F7] pt-2 text-[11px] text-[#7C8BA1]">
              <div className="flex items-center justify-between gap-2">
                <span>Total</span>
                <span className="font-mono-num font-semibold text-[#14223B]">
                  {exactTotalMs.toFixed(1)} ms
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>P95</span>
                <span className="font-mono-num font-semibold text-[#4E5D78]">
                  {p95Ms.toFixed(1)} ms
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
