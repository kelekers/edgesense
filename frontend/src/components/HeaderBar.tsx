import { BarChart3, Cpu, Radio } from 'lucide-react';
import type { HealthResponse } from '../types/api';

export type DashboardTab = 'live' | 'scaling' | 'jetson';

interface HeaderBarProps {
  activeTab: DashboardTab;
  onSelectTab: (tab: DashboardTab) => void;
  health: HealthResponse | null;
  healthError: string | null;
}

const TABS: { id: DashboardTab; label: string }[] = [
  { id: 'live', label: 'Live Workcell' },
  { id: 'scaling', label: 'Scaling Benchmark' },
  { id: 'jetson', label: 'Jetson Hardware Sizing' },
];

export function HeaderBar({ activeTab, onSelectTab, health, healthError }: HeaderBarProps) {
  const isCuda = health?.execution_provider === 'CUDAExecutionProvider';

  return (
    <header className="sticky top-0 z-20 border-b border-[#E4E4E7] bg-[#FFFFFF]">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        {/* Brand Identity */}
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-[6px] bg-[#18181B] text-[#FFFFFF]">
            <span className="h-2.5 w-2.5 rounded-full bg-[#EA580C]" />
          </div>
          <div>
            <h1 className="text-[16px] font-bold tracking-[-0.015em] text-[#18181B]">
              EdgeSense
            </h1>
            <p className="text-[12px] text-[#52525B]">
              Real-Time Edge AI Monitor for Factory Workcells
            </p>
          </div>
        </div>

        {/* Minimal Hardware Status */}
        <div className="flex items-center gap-2 rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] px-3 py-1.5 text-[12px] font-medium text-[#18181B]">
          {health ? (
            <>
              <span
                className={`h-2 w-2 rounded-full ${
                  isCuda ? 'bg-[#15803D]' : 'bg-[#EA580C]'
                }`}
              />
              <span>{health.device_name}</span>
            </>
          ) : healthError ? (
            <>
              <span className="h-2 w-2 rounded-full bg-[#EA580C]" />
              <span className="text-[#EA580C]">Backend Offline</span>
            </>
          ) : (
            <>
              <span className="h-2 w-2 rounded-full bg-[#A1A1AA]" />
              <span className="text-[#71717A]">Connecting…</span>
            </>
          )}
        </div>
      </div>

      {/* Primary Navigation */}
      <div className="border-t border-[#E4E4E7] bg-[#FFFFFF]">
        <nav
          aria-label="Dashboard views"
          className="mx-auto flex max-w-[1440px] items-center gap-6 overflow-x-auto px-4 sm:px-6 lg:px-8"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            const Icon =
              tab.id === 'live' ? Radio : tab.id === 'scaling' ? BarChart3 : Cpu;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`relative flex items-center gap-2 border-b-2 py-3 text-[13px] font-semibold whitespace-nowrap transition-colors ${
                  active
                    ? 'border-[#EA580C] text-[#18181B]'
                    : 'border-transparent text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                <Icon
                  className={`h-3.5 w-3.5 ${active ? 'text-[#EA580C]' : 'text-[#71717A]'}`}
                  strokeWidth={2}
                />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
