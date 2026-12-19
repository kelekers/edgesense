import { estimateJetsonMatrixLocal } from '../demo/jetsonRoofline';
import {
  IS_DEMO_MODE,
  demoReplay,
  downloadDemoExport,
  loadDemoHealth,
  loadDemoResults,
} from '../demo/replayEngine';
import type {
  BenchInjectFaultRequest,
  BenchResultsResponse,
  BenchStartRequest,
  BenchStatusResponse,
  HealthResponse,
  IncidentsListResponse,
  JetsonSizingMatrixResponse,
  JetsonSizingRequest,
  TelemetrySocketMessage,
} from '../types/api';

export { IS_DEMO_MODE };

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? '';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`${res.status} ${res.statusText}: ${detail}`);
  }
  return (await res.json()) as T;
}

export function fetchHealth(): Promise<HealthResponse> {
  if (IS_DEMO_MODE) return loadDemoHealth();
  return requestJson<HealthResponse>('/api/health');
}

export function fetchBenchStatus(): Promise<BenchStatusResponse> {
  if (IS_DEMO_MODE) return demoReplay.getStatus();
  return requestJson<BenchStatusResponse>('/api/bench/status');
}

export function startBench(payload: BenchStartRequest): Promise<BenchStatusResponse> {
  if (IS_DEMO_MODE) return demoReplay.start(payload);
  return requestJson<BenchStatusResponse>('/api/bench/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function stopBench(): Promise<BenchStatusResponse> {
  if (IS_DEMO_MODE) return demoReplay.stop();
  return requestJson<BenchStatusResponse>('/api/bench/stop', {
    method: 'POST',
  });
}

export function injectBenchFault(payload: BenchInjectFaultRequest): Promise<{ ok: boolean }> {
  if (IS_DEMO_MODE) return demoReplay.injectFault(payload);
  return requestJson<{ ok: boolean }>('/api/bench/inject', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchBenchIncidents(): Promise<IncidentsListResponse> {
  if (IS_DEMO_MODE) return demoReplay.getIncidents();
  return requestJson<IncidentsListResponse>('/api/bench/incidents');
}

export function getIncidentSnapshotUrl(incidentId: string): string {
  if (IS_DEMO_MODE) {
    return `/demo/incidents/${encodeURIComponent(incidentId)}.jpg`;
  }
  return `${API_BASE}/api/bench/incidents/${encodeURIComponent(incidentId)}/snapshot`;
}

export function fetchBenchResults(): Promise<BenchResultsResponse> {
  if (IS_DEMO_MODE) return loadDemoResults();
  return requestJson<BenchResultsResponse>('/api/bench/results');
}

export type BenchExportFormat = 'md' | 'csv' | 'json';

export async function downloadBenchExport(
  format: BenchExportFormat,
  source: 'saved' | 'live' = 'saved',
): Promise<void> {
  if (IS_DEMO_MODE) {
    await downloadDemoExport(format);
    return;
  }
  const params = new URLSearchParams({ format, source });
  const res = await fetch(`${API_BASE}/api/bench/export?${params.toString()}`);
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`${res.status} ${res.statusText}: ${detail}`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `edgesense_benchmark_report.${format}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function estimateJetsonMatrix(
  payload: JetsonSizingRequest,
): Promise<JetsonSizingMatrixResponse> {
  if (IS_DEMO_MODE) {
    return Promise.resolve(estimateJetsonMatrixLocal(payload));
  }
  return requestJson<JetsonSizingMatrixResponse>('/api/jetson/estimate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function getTelemetryWsUrl(): string {
  if (API_BASE) {
    const wsBase = API_BASE.replace(/^http/, 'ws');
    return `${wsBase}/ws/telemetry`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/telemetry`;
}

export function subscribeTelemetry(
  onMessage: (msg: TelemetrySocketMessage) => void,
  onStateChange: (state: 'connecting' | 'connected' | 'disconnected') => void,
): () => void {
  if (IS_DEMO_MODE) {
    return demoReplay.subscribe(onMessage, onStateChange);
  }

  let active = true;
  let ws: WebSocket | null = null;
  let reconnectTimer: number | null = null;

  const connect = () => {
    if (!active) return;
    onStateChange('connecting');
    ws = new WebSocket(getTelemetryWsUrl());

    ws.onopen = () => {
      if (!active) return;
      onStateChange('connected');
    };

    ws.onmessage = (event: MessageEvent<string>) => {
      if (!active) return;
      try {
        const msg = JSON.parse(event.data) as TelemetrySocketMessage;
        onMessage(msg);
      } catch {
        // Ignore malformed WS message
      }
    };

    ws.onclose = () => {
      if (!active) return;
      onStateChange('disconnected');
      reconnectTimer = window.setTimeout(connect, 2000);
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    active = false;
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    ws?.close();
  };
}
