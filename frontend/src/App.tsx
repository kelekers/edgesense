import { useEffect, useState } from 'react';
import { fetchHealth } from './api/client';
import { BandwidthScalingTab } from './components/BandwidthScalingTab';
import { HeroHeader } from './components/HeroHeader';
import { JetsonSizingTab } from './components/JetsonSizingTab';
import { LiveBenchTab } from './components/LiveBenchTab';
import { SettingsTab, type PipelineRuntimeSettings } from './components/SettingsTab';
import { Sidebar, type DashboardTab } from './components/Sidebar';
import type { HealthResponse } from './types/api';

const DEFAULT_SETTINGS: PipelineRuntimeSettings = {
  audioMode: 'dsp',
  previewMaxFps: 5,
  previewMaxWidth: 480,
};

export function App() {
  const [activeTab, setActiveTab] = useState<DashboardTab>('live');
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [liveMonitoring, setLiveMonitoring] = useState<boolean>(false);
  const [sparklineSamples, setSparklineSamples] = useState<number[]>([]);
  const [runtimeSettings, setRuntimeSettings] = useState<PipelineRuntimeSettings>(DEFAULT_SETTINGS);
  const [resultsRefreshToken, setResultsRefreshToken] = useState<number>(0);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await fetchHealth();
        if (active) {
          setHealth(res);
          setHealthError(null);
        }
      } catch (err) {
        if (active) {
          setHealthError(err instanceof Error ? err.message : 'API unreachable');
        }
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 10000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);

  const isMonitoring = liveMonitoring || Boolean(health?.bench_running);

  return (
    <div className="flex min-h-screen bg-[#F4F6FB] text-[#14223B]">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        health={health}
        healthError={healthError}
        isMonitoring={isMonitoring}
        sparklineSamples={sparklineSamples}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <HeroHeader
          activeTab={activeTab}
          health={health}
          healthError={healthError}
          isMonitoring={isMonitoring}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenSettings={() => setActiveTab('settings')}
        />

        <main className="mx-auto w-full max-w-[1400px] flex-1 px-5 py-5 sm:px-7">
          {activeTab === 'live' && (
            <LiveBenchTab
              deviceLabel={health?.device_name ?? 'RTX 3050'}
              runtimeSettings={runtimeSettings}
              onRunStopped={() => setResultsRefreshToken((n) => n + 1)}
              onMonitoringStateChange={setLiveMonitoring}
              onSparklineSamplesChange={setSparklineSamples}
            />
          )}
          {activeTab === 'scaling' && (
            <BandwidthScalingTab
              refreshToken={resultsRefreshToken}
              deviceLabel={health?.device_name ?? null}
            />
          )}
          {activeTab === 'jetson' && <JetsonSizingTab />}
          {activeTab === 'settings' && (
            <SettingsTab
              settings={runtimeSettings}
              onChangeSettings={setRuntimeSettings}
              health={health}
              healthError={healthError}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
