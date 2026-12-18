import { Activity, BarChart3, Cpu, Server } from 'lucide-react';
import type { HealthResponse } from '../types/api';

export type DashboardTab = 'live' | 'scaling' | 'jetson';

interface HeaderBarProps {
  activeTab: DashboardTab;
  onSelectTab: (tab: DashboardTab) => void;
  health: HealthResponse | null;
  healthError: string | null;
}

const TABS: { id: DashboardTab; label: string; epistemic: 'empirical' | 'analytical' }[] = [
  { id: 'live', label: 'Live Multi-Stream Bench', epistemic: 'empirical' },
  { id: 'scaling', label: 'Bandwidth & Scaling', epistemic: 'empirical' },
  { id: 'jetson', label: 'Jetson Sizing Matrix', epistemic: 'analytical' },
];

export function HeaderBar({ activeTab, onSelectTab, health, healthError }: HeaderBarProps) {
  const isAnalytical = activeTab === 'jetson';
  const isCuda = health?.execution_provider === 'CUDAExecutionProvider';

  return (
    <header className="sticky top-0 z-20 border-b border-[#E2E8F0] bg-[#FFFFFF]">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded border border-[#E2E8F0] bg-[#F8FAFC] text-[#0284C7]">
            <Activity className="h-4 w-4" strokeWidth={2} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[16px] font-semibold tracking-tight text-[#0F172A]">
                EdgeSense-Bench
              </h1>
              <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 font-mono-num text-[11px] text-[#475569]">
                v0.3
              </span>
            </div>
            <p className="text-[12px] text-[#475569]">
              Multi-Stream Edge Perception Profiler &amp; Analytical Capacity Modeler
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Active Local Device Badge */}
          <div
            className="flex items-center gap-2 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-[12px]"
            title={
              health
                ? `Active ORT Provider: ${health.execution_provider} | Available: ${health.available_providers.join(', ')}`
                : 'Backend health status'
            }
          >
            <Server className="h-3.5 w-3.5 text-[#475569]" />
            <span className="text-[#475569]">Local Device:</span>
            {health ? (
              <span className="flex items-center gap-1.5 font-mono-num font-medium text-[#0F172A]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    isCuda ? 'bg-[#059669]' : 'bg-[#D97706]'
                  }`}
                />
                <span>{health.device_name}</span>
                <span className="rounded border border-[#E2E8F0] bg-[#FFFFFF] px-1.5 py-0.5 text-[10px] text-[#475569]">
                  {health.execution_provider.replace('ExecutionProvider', '')}
                </span>
              </span>
            ) : healthError ? (
              <span className="font-mono-num font-medium text-[#DC2626]">API Offline</span>
            ) : (
              <span className="font-mono-num text-[#475569]">Probing...</span>
            )}
          </div>

          {/* Explicit Epistemic Pill */}
          <div
            className={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-mono-num text-[11px] font-semibold tracking-wide ${
              isAnalytical
                ? 'border-[#D97706]/40 bg-[#FFFBEB] text-[#B45309]'
                : 'border-[#0284C7]/40 bg-[#F0F9FF] text-[#0369A1]'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                isAnalytical ? 'bg-[#D97706]' : 'bg-[#0284C7]'
              }`}
            />
            {isAnalytical ? 'ANALYTICAL JETSON MODEL' : 'EMPIRICAL LOCAL'}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="border-t border-[#E2E8F0] bg-[#F8FAFC]">
        <nav
          aria-label="Dashboard views"
          className="mx-auto flex max-w-[1440px] items-center gap-1 overflow-x-auto px-4 sm:px-6"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            const Icon =
              tab.id === 'live' ? Activity : tab.id === 'scaling' ? BarChart3 : Cpu;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'border-[#0284C7] bg-[#FFFFFF] text-[#0F172A]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#0284C7]' : 'text-[#64748B]'}`} />
                <span>{tab.label}</span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono-num text-[10px] ${
                    tab.epistemic === 'analytical'
                      ? 'bg-[#FEF3C7] text-[#92400E]'
                      : 'bg-[#E0F2FE] text-[#075985]'
                  }`}
                >
                  {tab.epistemic === 'analytical' ? 'MODEL' : 'LOCAL'}
                </span>
              </button>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
