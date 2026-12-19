import { BarChart2, Box, LayoutGrid, Settings, X } from 'lucide-react';
import type { HealthResponse } from '../types/api';

export type DashboardTab = 'live' | 'scaling' | 'jetson' | 'settings';

interface SidebarProps {
  activeTab: DashboardTab;
  onSelectTab: (tab: DashboardTab) => void;
  health: HealthResponse | null;
  healthError: string | null;
  isMonitoring: boolean;
  sparklineSamples: number[];
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: { id: DashboardTab; label: string; icon: typeof LayoutGrid }[] = [
  { id: 'live', label: 'Dashboard', icon: LayoutGrid },
  { id: 'scaling', label: 'Analytics', icon: BarChart2 },
  { id: 'jetson', label: 'Jetson', icon: Box },
  { id: 'settings', label: 'Settings', icon: Settings },
];

function buildSmoothPath(values: number[], width: number, height: number): { line: string; area: string } {
  const padTop = 6;
  const padBottom = 6;
  const usableH = height - padTop - padBottom;

  if (values.length < 2) {
    const y = Math.round(height * 0.56);
    const line = `M 0 ${y} L ${width} ${y}`;
    return { line, area: `${line} L ${width} ${height} L 0 ${height} Z` };
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(max - min, 1);

  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const norm = (v - min) / span;
    const y = padTop + usableH * (1 - norm * 0.78 - 0.12);
    return { x, y };
  });

  let line = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const curr = pts[i];
    const next = pts[i + 1];
    const midX = ((curr.x + next.x) / 2).toFixed(1);
    line += ` C ${midX} ${curr.y.toFixed(1)}, ${midX} ${next.y.toFixed(1)}, ${next.x.toFixed(1)} ${next.y.toFixed(1)}`;
  }

  const area = `${line} L ${width} ${height} L 0 ${height} Z`;
  return { line, area };
}

function EdgeSenseMark() {
  return (
    <svg
      width="32"
      height="32"
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* Chamfered industrial hexagon outer frame in Safety Orange */}
      <path
        d="M18 3L31 10.5V14.8L26.5 17.4V13L18 8.1L9.5 13V23L18 27.9L26.5 23V20.5L31 17.9V25.5L18 33L5 25.5V10.5L18 3Z"
        fill="#F26522"
      />
      {/* Crisp interior diagonal slash / E bar in Deep Navy */}
      <path d="M13.5 18.2L22.5 13V17.4L13.5 22.6V18.2Z" fill="#14223B" />
    </svg>
  );
}

export function Sidebar({
  activeTab,
  onSelectTab,
  health,
  healthError,
  isMonitoring,
  sparklineSamples,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const isOnline = Boolean(health) && !healthError;
  const statusLabel = healthError
    ? 'Backend Offline'
    : health
      ? 'System Online'
      : 'Connecting…';
  const deviceSubtitle = health?.device_name ?? (healthError ? 'API Unreachable' : 'Detecting GPU…');

  const { line, area } = buildSmoothPath(sparklineSamples, 180, 34);

  const navContent = (
    <div className="flex h-full flex-col justify-between bg-[#F8FAFD] px-4 py-6">
      <div>
        {/* Brand Lockup */}
        <div className="flex items-center justify-between px-2">
          <button
            type="button"
            onClick={() => {
              onSelectTab('live');
              onCloseMobile();
            }}
            className="flex items-center gap-2.5 text-left focus:outline-none"
          >
            <EdgeSenseMark />
            <span className="text-[17px] font-bold tracking-[-0.025em] text-[#14223B]">
              EdgeSense
            </span>
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation"
            className="rounded-lg p-1 text-[#64748B] hover:bg-[#EBF0F7] hover:text-[#14223B] lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Links */}
        <nav aria-label="Primary navigation" className="mt-8 space-y-1.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectTab(item.id);
                  onCloseMobile();
                }}
                className={`flex w-full items-center gap-3 rounded-[12px] px-4 py-2.5 text-[13.5px] font-semibold transition-all ${
                  active
                    ? 'bg-[#14223B] text-white shadow-[0_6px_16px_rgba(20,34,59,0.16)]'
                    : 'text-[#4E5D78] hover:bg-[#EBF0F8] hover:text-[#14223B]'
                }`}
              >
                <Icon
                  className={`h-[17px] w-[17px] shrink-0 ${
                    active ? 'text-white' : 'text-[#5A6B88]'
                  }`}
                  strokeWidth={2}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="mx-2 mt-6 border-t border-[#E6EAF2]" />
      </div>

      {/* Bottom Hardware Online Card */}
      <div className="mt-6 overflow-hidden rounded-[16px] border border-[#E6EAF2] bg-white shadow-[0_2px_10px_rgba(20,34,59,0.04)]">
        <div className="px-3.5 pt-3.5 pb-1">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                healthError
                  ? 'bg-[#F26522]'
                  : isOnline
                    ? 'bg-[#22C55E]'
                    : 'bg-[#94A3B8]'
              }`}
            />
            <span className="text-[12.5px] font-semibold text-[#14223B]">{statusLabel}</span>
          </div>
          <div className="mt-0.5 pl-4 text-[11.5px] font-medium text-[#64748B]">
            {deviceSubtitle}
          </div>
        </div>

        {/* Live telemetry sparkline (flat baseline when idle; real latency activity when active) */}
        <div className="relative h-[34px] w-full overflow-hidden">
          <svg
            viewBox="0 0 180 34"
            preserveAspectRatio="none"
            className="block h-full w-full"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="esSidebarWaveGrad" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor="#2563EB"
                  stopOpacity={isMonitoring ? '0.18' : '0.10'}
                />
                <stop offset="100%" stopColor="#2563EB" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={area} fill="url(#esSidebarWaveGrad)" />
            <path
              d={line}
              fill="none"
              stroke={isMonitoring ? '#2563EB' : '#60A5FA'}
              strokeWidth="1.75"
              strokeLinecap="round"
            />
          </svg>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sticky Rail */}
      <aside className="sticky top-0 hidden h-screen w-[216px] shrink-0 border-r border-[#E6EAF2] bg-[#F8FAFD] lg:block">
        {navContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-[#14223B]/35"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full w-[248px] max-w-[82vw] border-r border-[#E6EAF2] bg-[#F8FAFD] shadow-xl">
            {navContent}
          </div>
        </div>
      )}
    </>
  );
}
