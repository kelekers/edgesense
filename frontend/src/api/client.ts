import type {
  BenchInjectFaultRequest,
  BenchResultsResponse,
  BenchStartRequest,
  BenchStatusResponse,
  HealthResponse,
  IncidentsListResponse,
  JetsonSizingMatrixResponse,
  JetsonSizingRequest,
} from '../types/api';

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
  return requestJson<HealthResponse>('/api/health');
}

export function fetchBenchStatus(): Promise<BenchStatusResponse> {
  return requestJson<BenchStatusResponse>('/api/bench/status');
}

export function startBench(payload: BenchStartRequest): Promise<BenchStatusResponse> {
  return requestJson<BenchStatusResponse>('/api/bench/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function stopBench(): Promise<BenchStatusResponse> {
  return requestJson<BenchStatusResponse>('/api/bench/stop', {
    method: 'POST',
  });
}

export function injectBenchFault(payload: BenchInjectFaultRequest): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/bench/inject', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchBenchIncidents(): Promise<IncidentsListResponse> {
  return requestJson<IncidentsListResponse>('/api/bench/incidents');
}

export function getIncidentSnapshotUrl(incidentId: string): string {
  return `${API_BASE}/api/bench/incidents/${encodeURIComponent(incidentId)}/snapshot`;
}

export function fetchBenchResults(): Promise<BenchResultsResponse> {
  return requestJson<BenchResultsResponse>('/api/bench/results');
}

export type BenchExportFormat = 'md' | 'csv' | 'json';

export async function downloadBenchExport(
  format: BenchExportFormat,
  source: 'saved' | 'live' = 'saved',
): Promise<void> {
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
