import { useEffect, useState } from 'react';
import { fetchHealth } from './api/client';
import { BandwidthScalingTab } from './components/BandwidthScalingTab';
import { HeaderBar, type DashboardTab } from './components/HeaderBar';
import { JetsonSizingTab } from './components/JetsonSizingTab';
import { LiveBenchTab } from './components/LiveBenchTab';
import type { HealthResponse } from './types/api';

export function App() {
  const [activeTab, setActiveTab] = useState<DashboardTab>('live');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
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

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      <HeaderBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        health={health}
        healthError={healthError}
      />
      <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
        {activeTab === 'live' && (
          <LiveBenchTab onRunStopped={() => setResultsRefreshToken((n) => n + 1)} />
        )}
        {activeTab === 'scaling' && <BandwidthScalingTab refreshToken={resultsRefreshToken} />}
        {activeTab === 'jetson' && <JetsonSizingTab />}
      </main>
    </div>
  );
}

export default App;
