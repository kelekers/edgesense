import type {
  BenchResultsResponse,
  BenchStartRequest,
  BenchStatusResponse,
  HealthResponse,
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

export function fetchBenchResults(): Promise<BenchResultsResponse> {
  return requestJson<BenchResultsResponse>('/api/bench/results');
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
