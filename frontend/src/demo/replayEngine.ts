/**
 * Recorded RTX 3050 empirical replay controller for static Vercel deployments.
 *
 * Strictly active ONLY when `VITE_DEMO_MODE === 'true'`.
 * Never fabricates telemetry: replays real recorded JSON telemetry, preview JPEGs,
 * incident snapshots, and saved benchmark results from `/demo/`.
 */

import type {
  BenchInjectFaultRequest,
  BenchResultsResponse,
  BenchStartRequest,
  BenchStatusResponse,
  BenchmarkRunSummary,
  FaultType,
  HealthResponse,
  IncidentRecord,
  IncidentsListResponse,
  TelemetryMessage,
  TelemetrySocketMessage,
} from '../types/api';

export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';

interface RecordedEvent {
  t_ms: number;
  msg: TelemetrySocketMessage;
}

interface ReplayBundle {
  recorded_device: string;
  execution_provider: string;
  num_streams: number;
  duration_ms: number;
  markers_ms: Partial<Record<FaultType, number>>;
  incidents: IncidentRecord[];
  events: RecordedEvent[];
}

type WsState = 'connecting' | 'connected' | 'disconnected';

interface Subscriber {
  onMessage: (msg: TelemetrySocketMessage) => void;
  onStateChange: (state: WsState) => void;
}

let healthPromise: Promise<HealthResponse> | null = null;
let resultsPromise: Promise<BenchResultsResponse> | null = null;
const replayPromises = new Map<number, Promise<ReplayBundle>>();

async function loadJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) {
    throw new Error(`Failed to load demo asset ${path}: ${res.status}`);
  }
  return (await res.json()) as T;
}

export function loadDemoHealth(): Promise<HealthResponse> {
  if (!healthPromise) {
    healthPromise = loadJson<HealthResponse>('/demo/health.json');
  }
  return healthPromise;
}

export function loadDemoResults(): Promise<BenchResultsResponse> {
  if (!resultsPromise) {
    resultsPromise = loadJson<BenchResultsResponse>('/demo/results.json');
  }
  return resultsPromise;
}

function clampStreamCount(n: number): number {
  return Math.max(1, Math.min(4, Math.round(n)));
}

function loadDemoReplay(numStreams: number): Promise<ReplayBundle> {
  const count = clampStreamCount(numStreams);
  const existing = replayPromises.get(count);
  if (existing) return existing;
  const p = loadJson<ReplayBundle>(`/demo/replay_${count}.json`);
  replayPromises.set(count, p);
  return p;
}

class DemoReplayController {
  private subscribers = new Set<Subscriber>();
  private bundle: ReplayBundle | null = null;
  private activeStreams = 1;
  private running = false;
  private playheadMs = 0;
  private nextEventIdx = 0;
  private lastTickPerfMs = 0;
  private timerId: number | null = null;
  private lastTelemetry: TelemetryMessage | null = null;
  private loopCounter = 1;

  subscribe(
    onMessage: (msg: TelemetrySocketMessage) => void,
    onStateChange: (state: WsState) => void,
  ): () => void {
    const sub: Subscriber = { onMessage, onStateChange };
    this.subscribers.add(sub);
    onStateChange('connecting');

    void loadDemoReplay(this.activeStreams)
      .then((bundle) => {
        if (!this.subscribers.has(sub)) return;
        this.bundle = bundle;
        onStateChange('connected');

        if (!this.running) {
          this.startPlayback();
        } else if (this.lastTelemetry) {
          onMessage(this.lastTelemetry);
        }
      })
      .catch(() => {
        if (this.subscribers.has(sub)) {
          onStateChange('disconnected');
        }
      });

    return () => {
      this.subscribers.delete(sub);
      if (this.subscribers.size === 0) {
        this.stopTimer();
      }
    };
  }

  private emit(msg: TelemetrySocketMessage): void {
    if (msg.type === 'telemetry') {
      this.lastTelemetry = msg;
    }
    for (const sub of this.subscribers) {
      sub.onMessage(msg);
    }
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private seekToMs(targetMs: number): void {
    if (!this.bundle) return;
    const clamped = Math.max(0, Math.min(targetMs, Math.max(0, this.bundle.duration_ms - 100)));
    this.playheadMs = clamped;
    this.lastTickPerfMs = performance.now();

    // Find the first event at or after targetMs
    let idx = this.bundle.events.findIndex((ev) => ev.t_ms >= clamped);
    if (idx < 0) idx = 0;
    this.nextEventIdx = idx;

    // Emit the closest prior telemetry + latest preview per stream immediately so UI updates cleanly
    const latestPreviews = new Map<string, TelemetrySocketMessage>();
    let latestTel: TelemetryMessage | null = null;
    for (let i = 0; i <= idx && i < this.bundle.events.length; i += 1) {
      const ev = this.bundle.events[i].msg;
      if (ev.type === 'telemetry') latestTel = ev;
      if (ev.type === 'preview') latestPreviews.set(ev.stream_id, ev);
    }
    for (const preview of latestPreviews.values()) {
      this.emit(preview);
    }
    if (latestTel) {
      this.emit(this.stampTelemetry(latestTel));
    }
  }

  private stampTelemetry(msg: TelemetryMessage): TelemetryMessage {
    return {
      ...msg,
      run_id: `demo-replay-${this.activeStreams}c-${this.loopCounter}`,
      running: this.running,
    };
  }

  private startPlayback(): void {
    if (!this.bundle) return;
    this.running = true;
    this.lastTickPerfMs = performance.now();
    if (this.nextEventIdx >= this.bundle.events.length) {
      this.playheadMs = 0;
      this.nextEventIdx = 0;
    }

    this.stopTimer();
    this.tick();
    this.timerId = window.setInterval(() => this.tick(), 80);
  }

  private tick(): void {
    if (!this.running || !this.bundle) return;
    const now = performance.now();
    const dt = Math.min(250, Math.max(0, now - this.lastTickPerfMs));
    this.lastTickPerfMs = now;
    this.playheadMs += dt;

    while (
      this.nextEventIdx < this.bundle.events.length &&
      this.bundle.events[this.nextEventIdx].t_ms <= this.playheadMs
    ) {
      const ev = this.bundle.events[this.nextEventIdx].msg;
      this.nextEventIdx += 1;
      if (ev.type === 'telemetry') {
        this.emit(this.stampTelemetry(ev));
      } else {
        this.emit(ev);
      }
    }

    if (this.playheadMs >= this.bundle.duration_ms) {
      this.loopCounter += 1;
      this.playheadMs = 0;
      this.nextEventIdx = 0;
    }
  }

  async start(payload: BenchStartRequest): Promise<BenchStatusResponse> {
    const nextStreams = clampStreamCount(payload.num_streams);
    const streamChanged = nextStreams !== this.activeStreams || this.bundle?.num_streams !== nextStreams;
    this.activeStreams = nextStreams;
    this.bundle = await loadDemoReplay(nextStreams);
    if (streamChanged) {
      this.loopCounter += 1;
      this.playheadMs = 0;
      this.nextEventIdx = 0;
      this.lastTelemetry = null;
    }
    this.startPlayback();
    return this.getStatus();
  }

  async stop(): Promise<BenchStatusResponse> {
    this.running = false;
    this.stopTimer();
    if (this.lastTelemetry) {
      this.emit({
        ...this.lastTelemetry,
        running: false,
      });
    }
    return this.getStatus();
  }

  async injectFault(payload: BenchInjectFaultRequest): Promise<{ ok: boolean }> {
    this.bundle = await loadDemoReplay(this.activeStreams);
    if (!this.running) {
      this.startPlayback();
    }
    const markerMs = this.bundle.markers_ms[payload.fault_type];
    if (typeof markerMs === 'number') {
      this.seekToMs(markerMs);
    }
    return { ok: true };
  }

  async getStatus(): Promise<BenchStatusResponse> {
    const health = await loadDemoHealth();
    return {
      measurement_source: 'empirical_local',
      running: this.running,
      run_id: `demo-replay-${this.activeStreams}c-${this.loopCounter}`,
      num_streams: this.activeStreams,
      precision: 'fp16',
      audio_mode: 'dsp',
      execution_provider: health.execution_provider,
      device_name: health.device_name,
      elapsed_sec: Number((this.playheadMs / 1000).toFixed(2)),
      frames_processed: this.lastTelemetry?.frames_processed ?? 0,
      last_summary: null,
    };
  }

  async getIncidents(): Promise<IncidentsListResponse> {
    const bundle = await loadDemoReplay(this.activeStreams);
    return {
      measurement_source: 'empirical_local',
      incidents: bundle.incidents,
    };
  }
}

export const demoReplay = new DemoReplayController();

export async function downloadDemoExport(format: 'md' | 'csv' | 'json'): Promise<void> {
  const results = await loadDemoResults();
  const report = results.latest_report;
  const runs: BenchmarkRunSummary[] = report?.runs ?? [];

  let content: string;
  let mime: string;

  if (format === 'json') {
    content = JSON.stringify(report ?? results, null, 2);
    mime = 'application/json';
  } else if (format === 'csv') {
    const header = [
      'num_streams',
      'duration_sec',
      'model_precision',
      'execution_provider',
      'achieved_total_fps',
      'mean_total_ms',
      'p95_total_latency_ms',
      'filtered_edge_kbps',
      'raw_reduction_pct',
      'h264_reduction_pct',
    ].join(',');
    const rows = runs.map((r) =>
      [
        r.num_streams,
        r.duration_sec,
        r.model_precision,
        r.execution_provider,
        r.achieved_total_fps.toFixed(2),
        r.mean_latency_ms.total_ms.toFixed(2),
        r.p95_total_latency_ms.toFixed(2),
        (r.bandwidth.filtered_edge_bps / 1000).toFixed(2),
        r.bandwidth.reduction_pct.toFixed(3),
        r.bandwidth.h264_reduction_pct.toFixed(2),
      ].join(','),
    );
    content = [header, ...rows].join('\n');
    mime = 'text/csv;charset=utf-8';
  } else {
    const lines = [
      '# EdgeSense-Bench Empirical Report (Recorded RTX 3050)',
      '',
      `Provider: \`${report?.execution_provider ?? 'CUDAExecutionProvider'}\``,
      '',
      '| Streams | Total FPS | Mean Latency (ms) | P95 Latency (ms) | Edge kbps | Raw Reduction | H.264 Reduction |',
      '|---:|---:|---:|---:|---:|---:|---:|',
      ...runs.map(
        (r) =>
          `| ${r.num_streams} | ${r.achieved_total_fps.toFixed(2)} | ${r.mean_latency_ms.total_ms.toFixed(2)} | ${r.p95_total_latency_ms.toFixed(2)} | ${(r.bandwidth.filtered_edge_bps / 1000).toFixed(1)} | ${r.bandwidth.reduction_pct.toFixed(3)}% | ${r.bandwidth.h264_reduction_pct.toFixed(2)}% |`,
      ),
    ];
    content = lines.join('\n');
    mime = 'text/markdown;charset=utf-8';
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `edgesense_benchmark_report.${format}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
