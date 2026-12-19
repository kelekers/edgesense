import { BarChart2, Zap } from 'lucide-react';

interface SystemStatusPanelProps {
  isRunning: boolean;
  isAlert: boolean;
  hasMeasurements: boolean;
  activeCauseText: string;
  activeDevice: string;
  gpuCapacityFps: number;
  liveSamplingFps: number;
  exactTotalMs: number;
  bandwidthSavedPct: number;
  h264SavedPct: number;
  edgeRateLabel: string;
  rawRateLabel: string;
  statusSparkline: number[];
}

function buildStatusWave(values: number[], width: number, height: number): string {
  if (values.length < 2) {
    const mid = (height * 0.55).toFixed(1);
    return `M 2 ${mid} L ${width - 2} ${mid}`;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(max - min, 0.5);
  const padY = 6;
  const usableH = height - padY * 2;

  const pts = values.map((v, i) => {
    const x = 2 + (i / (values.length - 1)) * (width - 4);
    const norm = (v - min) / span;
    const y = padY + usableH * (1 - norm);
    return { x, y };
  });

  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const curr = pts[i];
    const next = pts[i + 1];
    const midX = ((curr.x + next.x) / 2).toFixed(1);
    d += ` C ${midX} ${curr.y.toFixed(1)}, ${midX} ${next.y.toFixed(1)}, ${next.x.toFixed(1)} ${next.y.toFixed(1)}`;
  }
  return d;
}

function StatusShieldEmblem({ state }: { state: 'standby' | 'normal' | 'alert' }) {
  const fill =
    state === 'normal' ? '#22C55E' : state === 'alert' ? '#F26522' : '#94A3B8';
  return (
    <svg
      width="30"
      height="30"
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M14 2.5L23.5 6.4V13.2C23.5 19.05 19.45 24.15 14 25.7C8.55 24.15 4.5 19.05 4.5 13.2V6.4L14 2.5Z"
        fill={fill}
      />
      {state === 'alert' ? (
        <>
          <rect x="12.8" y="8.2" width="2.4" height="7.4" rx="1.2" fill="#FFFFFF" />
          <circle cx="14" cy="18.6" r="1.35" fill="#FFFFFF" />
        </>
      ) : state === 'normal' ? (
        <path
          d="M9.7 14.1L12.6 17L18.4 11.2"
          stroke="#FFFFFF"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M10.5 14H17.5"
          stroke="#FFFFFF"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

export function SystemStatusPanel({
  isRunning,
  isAlert,
  hasMeasurements,
  activeCauseText,
  activeDevice,
  gpuCapacityFps,
  liveSamplingFps,
  exactTotalMs,
  bandwidthSavedPct,
  h264SavedPct,
  edgeRateLabel,
  rawRateLabel,
  statusSparkline,
}: SystemStatusPanelProps) {
  const wavePath = buildStatusWave(statusSparkline, 112, 42);
  const waveStroke = !isRunning ? '#CBD5E1' : isAlert ? '#F26522' : '#4ADE80';

  return (
    <section className="es-card overflow-hidden">
      {/* Top System Status Block */}
      <div className="flex items-center justify-between gap-3 px-4 py-3.5 2xl:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px] ${
              !isRunning
                ? 'bg-[#EEF2F7]'
                : isAlert
                  ? 'bg-[#FFEFE2]'
                  : 'bg-[#E3F7E9]'
            }`}
          >
            <StatusShieldEmblem
              state={!isRunning ? 'standby' : isAlert ? 'alert' : 'normal'}
            />
          </div>

          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-[#64748B]">System Status</div>
            <div
              className={`mt-0.5 text-[20px] font-extrabold leading-tight tracking-[-0.02em] ${
                isAlert ? 'text-[#EA580C]' : 'text-[#14223B]'
              }`}
            >
              {!isRunning ? 'Standby' : isAlert ? 'Alert' : 'Normal'}
            </div>
            {isRunning && (
              <p
                className="mt-0.5 truncate text-[11.5px] font-medium text-[#64748B]"
                title={activeCauseText}
              >
                {isAlert ? activeCauseText : 'All zones normal'}
              </p>
            )}
          </div>
        </div>

        {/* Live Health Sparkline */}
        <svg
          viewBox="0 0 112 42"
          className="hidden h-[36px] w-[88px] shrink-0 sm:block"
          aria-hidden="true"
        >
          <path
            d={wavePath}
            fill="none"
            stroke={waveStroke}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </div>

      {/* Bottom Dual Metrics Strip */}
      <div className="grid grid-cols-2 divide-x divide-[#EEF2F7] border-t border-[#EEF2F7]">
        {/* Throughput */}
        <div className="min-w-0 px-4 py-3 2xl:px-5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.01em] text-[#5A6A85]">
            <Zap className="h-3.5 w-3.5 text-[#2563EB]" strokeWidth={2.2} />
            <span>Throughput</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="font-kpi-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[#14223B] 2xl:text-[26px]">
              {hasMeasurements ? liveSamplingFps.toFixed(1) : '—'}
            </span>
            {hasMeasurements && (
              <span className="font-kpi-num text-[11.5px] font-semibold text-[#64748B]">FPS</span>
            )}
          </div>
          <div
            className="mt-1.5 truncate font-kpi-num text-[11px] font-medium text-[#7C8BA1]"
            title={
              hasMeasurements && gpuCapacityFps > 0
                ? `Est. single-frame capacity: ${gpuCapacityFps.toFixed(1)} FPS (${exactTotalMs.toFixed(1)} ms) on ${activeDevice}`
                : activeDevice
            }
          >
            {hasMeasurements && gpuCapacityFps > 0 ? (
              <>
                Max <span className="font-semibold text-[#4E5D78]">{gpuCapacityFps.toFixed(1)}</span>
                {' · '}
                <span className="font-semibold text-[#4E5D78]">{exactTotalMs.toFixed(1)} ms</span>
              </>
            ) : (
              activeDevice
            )}
          </div>
        </div>

        {/* Bandwidth */}
        <div className="min-w-0 px-4 py-3 2xl:px-5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.01em] text-[#5A6A85]">
            <BarChart2 className="h-3.5 w-3.5 text-[#2563EB]" strokeWidth={2.2} />
            <span>Bandwidth Saved</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-kpi-num text-[24px] font-bold leading-none tracking-[-0.03em] text-[#14223B] 2xl:text-[26px]">
              {hasMeasurements ? `${bandwidthSavedPct.toFixed(1)}%` : '—'}
            </span>
            {hasMeasurements && (
              <span
                className="rounded-md bg-[#ECFDF5] px-1.5 py-0.5 font-kpi-num text-[10.5px] font-semibold leading-none text-[#15803D]"
                title="Savings vs H.264 compressed stream"
              >
                {h264SavedPct.toFixed(0)}% H.264
              </span>
            )}
          </div>
          <div className="mt-1.5 flex items-center gap-1 truncate font-kpi-num text-[11px] font-medium text-[#7C8BA1]">
            {hasMeasurements ? (
              <>
                <span className="font-semibold text-[#4E5D78]">{edgeRateLabel}</span>
                <span>vs</span>
                <span>{rawRateLabel}</span>
              </>
            ) : (
              <span>vs raw video</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
