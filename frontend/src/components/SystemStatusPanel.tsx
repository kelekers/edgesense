import { ArrowRight, BarChart2, Zap } from 'lucide-react';
import type { IncidentRecord } from '../types/api';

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
  latestIncident: IncidentRecord | null;
  onInspectIncident: (incidentId: string) => void;
}

function formatClockTime(timestampNs: number): string {
  const d = new Date(Math.floor(timestampNs / 1_000_000));
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatIncidentTitle(incident: IncidentRecord): string {
  if (incident.cause === 'visual_obstacle') return 'Foreign Object Detected';
  if (incident.cause === 'motor_vibration') return 'Abnormal Motor Vibration';
  if (incident.cause === 'vision_occlusion') return 'Vision Occlusion Detected';
  return 'Advisory Hold (Read-Only)';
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

function SolidAlertTriangle() {
  return (
    <svg
      width="34"
      height="34"
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        d="M15.42 5.45C16.57 3.45 19.43 3.45 20.58 5.45L32.16 25.5C33.31 27.5 31.87 30 29.58 30H6.42C4.13 30 2.69 27.5 3.84 25.5L15.42 5.45Z"
        fill="#F26522"
      />
      <rect x="16.6" y="12.5" width="2.8" height="8.5" rx="1.4" fill="#FFFFFF" />
      <circle cx="18" cy="24.6" r="1.6" fill="#FFFFFF" />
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
  latestIncident,
  onInspectIncident,
}: SystemStatusPanelProps) {
  const wavePath = buildStatusWave(statusSparkline, 112, 42);
  const waveStroke = !isRunning ? '#CBD5E1' : isAlert ? '#F26522' : '#4ADE80';

  return (
    <div className="flex flex-col gap-4">
      {/* Upper White KPI Card: System Status + Processing Speed + Bandwidth */}
      <section className="es-card overflow-hidden">
        {/* Top System Status Block */}
        <div className="flex items-center justify-between gap-3.5 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] ${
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
              <div className="text-[11.5px] font-semibold text-[#64748B]">System Status</div>
              <div
                className={`mt-0.5 text-[22px] font-extrabold leading-tight tracking-[-0.02em] ${
                  isAlert ? 'text-[#EA580C]' : 'text-[#14223B]'
                }`}
              >
                {!isRunning ? 'Standby' : isAlert ? 'Alert' : 'Normal'}
              </div>
              {isRunning && (
                <p
                  className="mt-0.5 truncate text-[12px] font-medium text-[#64748B]"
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
            className="hidden h-[40px] w-[96px] shrink-0 sm:block"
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
          <div className="px-4 py-3.5 2xl:px-5">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#4E5D78]">
              <Zap className="h-3.5 w-3.5 text-[#2563EB]" strokeWidth={2.3} />
              <span>Throughput</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span className="font-mono-num text-[23px] font-bold leading-none tracking-[-0.02em] text-[#14223B] 2xl:text-[26px]">
                {hasMeasurements ? liveSamplingFps.toFixed(1) : '—'}
              </span>
              {hasMeasurements && (
                <span className="text-[11.5px] font-semibold text-[#4E5D78]">FPS</span>
              )}
            </div>
            <div
              className="mt-1.5 text-[11px] leading-snug font-medium text-[#7C8BA1]"
              title={
                hasMeasurements && gpuCapacityFps > 0
                  ? `Sequential single-frame capacity: ${gpuCapacityFps.toFixed(1)} FPS (${exactTotalMs.toFixed(1)} ms) on ${activeDevice}`
                  : activeDevice
              }
            >
              {hasMeasurements && gpuCapacityFps > 0 ? (
                <>
                  Est. Capacity{' '}
                  <span className="font-mono-num text-[#4E5D78]">
                    {gpuCapacityFps.toFixed(1)} FPS
                  </span>
                  {' · '}
                  <span className="font-mono-num text-[#4E5D78]">{exactTotalMs.toFixed(1)} ms</span>
                  {' · '}
                  {activeDevice}
                </>
              ) : (
                activeDevice
              )}
            </div>
          </div>

          {/* Bandwidth */}
          <div className="px-4 py-3.5 2xl:px-5">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#4E5D78]">
              <BarChart2 className="h-3.5 w-3.5 text-[#2563EB]" strokeWidth={2.3} />
              <span>Bandwidth Saved</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span className="font-mono-num text-[23px] font-bold leading-none tracking-[-0.02em] text-[#14223B] 2xl:text-[26px]">
                {hasMeasurements ? `${bandwidthSavedPct.toFixed(1)}%` : '—'}
              </span>
              {hasMeasurements && (
                <span
                  className="font-mono-num text-[11px] font-semibold text-[#16A34A]"
                  title="Savings vs H.264 stream"
                >
                  {h264SavedPct.toFixed(0)}% H.264
                </span>
              )}
            </div>
            <div className="mt-1.5 truncate text-[11px] font-medium text-[#7C8BA1]">
              {hasMeasurements ? (
                <>
                  <span className="font-mono-num text-[#4E5D78]">{edgeRateLabel}</span>
                  {' vs '}
                  <span className="font-mono-num">{rawRateLabel}</span>
                </>
              ) : (
                'vs raw video'
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Lower Highlight Card: Recent Alert */}
      <section
        className={`relative flex items-center justify-between gap-3 overflow-hidden rounded-[16px] border py-3.5 pr-4 pl-5 transition-colors ${
          latestIncident
            ? 'border-[#FCE1CC] bg-[#FFF6EE] shadow-[0_2px_12px_rgba(242,101,34,0.06)]'
            : 'border-[#E6EAF2] bg-white shadow-[0_2px_12px_rgba(20,34,59,0.04)]'
        }`}
      >
        <div
          aria-hidden="true"
          className={`absolute inset-y-0 left-0 w-[4px] ${
            latestIncident ? 'bg-[#F26522]' : 'bg-[#CBD5E1]'
          }`}
        />
        <div className="flex min-w-0 items-center gap-3">
          <SolidAlertTriangle />
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-[#64748B]">Recent Alert</div>
            <div className="mt-0.5 truncate text-[14px] font-bold text-[#14223B]">
              {latestIncident ? formatIncidentTitle(latestIncident) : 'None'}
            </div>
            {latestIncident && (
              <div className="mt-0.5 font-mono-num text-[11.5px] text-[#64748B]">
                {latestIncident.zone_name} · {formatClockTime(latestIncident.timestamp_ns)}
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={!latestIncident}
          onClick={() => latestIncident && onInspectIncident(latestIncident.incident_id)}
          className="inline-flex shrink-0 items-center gap-1 rounded-[10px] border border-[#E2E8F0] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#14223B] shadow-2xs transition-colors hover:border-[#CBD5E1] hover:bg-[#F8FAFD] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <span>Details</span>
          <ArrowRight className="h-3.5 w-3.5 text-[#4E5D78]" />
        </button>
      </section>
    </div>
  );
}
