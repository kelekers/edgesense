import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Menu } from 'lucide-react';
import { IS_DEMO_MODE } from '../api/client';
import type { DashboardTab } from './Sidebar';
import type { HealthResponse } from '../types/api';

interface HeroHeaderProps {
  activeTab: DashboardTab;
  health: HealthResponse | null;
  healthError: string | null;
  isMonitoring: boolean;
  onOpenMobileMenu: () => void;
  onOpenSettings: () => void;
}

const TAB_COPY: Record<DashboardTab, { overline: string; title: string }> = {
  live: {
    overline: 'EMPIRICAL · LOCAL',
    title: 'EdgeSense',
  },
  scaling: {
    overline: 'EMPIRICAL · LOCAL',
    title: 'Analytics',
  },
  jetson: {
    overline: 'ANALYTICAL ROOFLINE',
    title: 'Jetson Sizing',
  },
  settings: {
    overline: 'CONFIGURATION',
    title: 'Settings',
  },
};

export function HeroHeader({
  activeTab,
  health,
  healthError,
  isMonitoring,
  onOpenMobileMenu,
  onOpenSettings,
}: HeroHeaderProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [popoverOpen]);

  const copy = TAB_COPY[activeTab];
  const overlineText =
    IS_DEMO_MODE && (activeTab === 'live' || activeTab === 'scaling')
      ? `RECORDED REPLAY · ${health?.device_name ?? 'RTX 3050'}`
      : copy.overline;
  const isOnline = Boolean(health) && !healthError;
  const pillLabel = healthError
    ? 'Offline'
    : isMonitoring
      ? IS_DEMO_MODE
        ? `Replay · ${health?.device_name ?? 'RTX 3050'}`
        : 'Live'
      : isOnline
        ? IS_DEMO_MODE
          ? 'Replay Paused'
          : 'Ready'
        : 'Connecting';
  const dotColor = healthError
    ? 'bg-[#F26522]'
    : isMonitoring
      ? 'bg-[#22C55E]'
      : isOnline
        ? 'bg-[#16A34A]'
        : 'bg-[#94A3B8]';

  const modelFile = health?.model_path
    ? health.model_path.split(/[\\/]/).pop() ?? health.model_path
    : 'Not loaded';

  return (
    <header className="relative z-20 bg-[#F4F6FB]">
      {/* Architectural Diagonal Accent Banner (Right Top) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <svg
          aria-hidden="true"
          viewBox="0 0 760 124"
          preserveAspectRatio="xMaxYMid slice"
          className="absolute inset-y-0 right-0 h-full w-[76%] max-w-[820px] select-none"
        >
        <defs>
          <linearGradient id="esBannerFade" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#F4F6FB" stopOpacity="1" />
            <stop offset="32%" stopColor="#F4F6FB" stopOpacity="0" />
            <stop offset="100%" stopColor="#F4F6FB" stopOpacity="0" />
          </linearGradient>
        </defs>
        {/* Soft industrial steel-blue geometric diagonal slabs */}
        <polygon points="150,0 410,0 296,124 36,124" fill="#EDF1F8" />
        <polygon points="392,0 564,0 452,124 280,124" fill="#DFE6F2" />
        <polygon points="562,0 760,0 760,124 450,124" fill="#EAEFF7" />
        {/* Crisp angled Safety Orange accent ribbon */}
        <polygon points="528,0 594,0 520,86 454,86" fill="#F26522" />
        {/* Crisp architectural edge highlight */}
        <line
          x1="452"
          y1="124"
          x2="564"
          y2="0"
          stroke="#FFFFFF"
          strokeWidth="1.5"
          strokeOpacity="0.9"
        />
        {/* Soft left fade so title always stays crisp */}
        <rect x="0" y="0" width="240" height="124" fill="url(#esBannerFade)" />
        </svg>
      </div>

      <div className="relative mx-auto flex max-w-[1400px] items-start justify-between gap-4 px-5 pt-5 pb-4 sm:px-7">
        {/* Left Brand Title Block */}
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="mt-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E6EAF2] bg-white text-[#14223B] shadow-xs hover:bg-[#F8FAFD] lg:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>

          <div>
            <div className="text-[10.5px] font-bold tracking-[0.13em] text-[#64748B] uppercase">
              {overlineText}
            </div>
            <h1 className="mt-0.5 text-[26px] font-extrabold leading-[1.12] tracking-[-0.03em] text-[#14223B] sm:text-[30px]">
              {copy.title}
            </h1>
          </div>
        </div>

        {/* Right Floating Status Pill & Operator Circle */}
        <div className="relative flex shrink-0 items-center gap-2.5 pt-1" ref={popoverRef}>
          <button
            type="button"
            onClick={() => setPopoverOpen((prev) => !prev)}
            aria-expanded={popoverOpen}
            className="inline-flex items-center gap-2 rounded-full border border-[#E5EAF2] bg-white px-3.5 py-1.5 text-[12.5px] font-semibold text-[#14223B] shadow-[0_2px_10px_rgba(20,34,59,0.05)] transition-colors hover:border-[#CBD5E1]"
          >
            <span className={`h-2 w-2 rounded-full ${dotColor}`} />
            <span>{pillLabel}</span>
            <ChevronDown className="h-3.5 w-3.5 text-[#64748B]" />
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title="Open System Settings"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-[#14223B] text-[12px] font-bold tracking-wide text-white shadow-[0_3px_10px_rgba(20,34,59,0.18)] transition-transform hover:scale-[1.03]"
          >
            ES
          </button>

          {popoverOpen && (
            <div className="absolute top-12 right-0 z-30 w-[270px] rounded-[14px] border border-[#E6EAF2] bg-white p-3.5 text-[12px] shadow-[0_12px_32px_rgba(20,34,59,0.12)]">
              <div className="flex items-center justify-between border-b border-[#EEF2F7] pb-2">
                <span className="font-bold text-[#14223B]">Runtime</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    healthError
                      ? 'bg-[#FFF1E6] text-[#EA580C]'
                      : isMonitoring
                        ? 'bg-[#DCFCE7] text-[#15803D]'
                        : 'bg-[#EEF2F7] text-[#475569]'
                  }`}
                >
                  {pillLabel}
                </span>
              </div>
              {health ? (
                <dl className="mt-2.5 space-y-1.5 text-[11.5px]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Device</dt>
                    <dd className="font-semibold text-[#14223B]">{health.device_name}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Provider</dt>
                    <dd className="font-mono-num text-[#14223B]">
                      {health.execution_provider.replace('ExecutionProvider', '')}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Model</dt>
                    <dd className="truncate font-mono-num text-[#14223B]" title={modelFile}>
                      {modelFile}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#64748B]">Streams</dt>
                    <dd className="font-mono-num font-semibold text-[#14223B]">
                      {health.active_num_streams ?? 0}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="mt-2 text-[#64748B]">{healthError ?? 'Connecting…'}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
