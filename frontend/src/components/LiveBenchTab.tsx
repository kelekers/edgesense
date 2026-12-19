import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Play,
  Square,
  Volume2,
} from 'lucide-react';
import {
  fetchBenchIncidents,
  getTelemetryWsUrl,
  injectBenchFault,
  startBench,
  stopBench,
} from '../api/client';
import { EventLogCard, type WorkcellLogEntry } from './EventLogCard';
import { IncidentSnapshotModal } from './IncidentSnapshotModal';
import { LiveFeedCard } from './LiveFeedCard';
import {
  PerformanceOverviewCard,
  type LatencyHistoryPoint,
} from './PerformanceOverviewCard';
import type { PipelineRuntimeSettings } from './SettingsTab';
import { SystemStatusPanel } from './SystemStatusPanel';
import type {
  ActionCode,
  FaultType,
  FusionState,
  IncidentRecord,
  ModelPrecision,
  PreviewFrameMessage,
  StreamLiveState,
  TelemetryMessage,
  TelemetrySocketMessage,
} from '../types/api';

interface LiveBenchTabProps {
  deviceLabel: string;
  runtimeSettings: PipelineRuntimeSettings;
  onRunStopped?: () => void;
  onMonitoringStateChange?: (running: boolean) => void;
  onSparklineSamplesChange?: (samples: number[]) => void;
}

const ZONE_LABELS: Record<string, string> = {
  cam_01: 'Zone A',
  cam_02: 'Zone B',
  cam_03: 'Zone C',
  cam_04: 'Zone D',
};

function formatDataRate(bps: number): string {
  const kBps = bps / 8000;
  if (kBps >= 1000) {
    return `${(kBps / 1000).toFixed(1)} MB/s`;
  }
  return `${kBps.toFixed(1)} KB/s`;
}

function formatZoneName(streamId: string, explicitZone?: string): string {
  return explicitZone || ZONE_LABELS[streamId] || 'Zone A';
}

function formatIncidentLogMessage(inc: IncidentRecord): string {
  if (inc.cause === 'visual_obstacle') return `Foreign object · ${inc.zone_name}`;
  if (inc.cause === 'motor_vibration') return `Motor vibration · ${inc.zone_name}`;
  if (inc.cause === 'vision_occlusion') return `Vision occlusion · ${inc.zone_name}`;
  return `Advisory hold · ${inc.zone_name}`;
}

function formatElapsedShort(elapsedSec: number): string {
  const total = Math.max(0, Math.floor(elapsedSec));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatClockTime(timestampNs: number): string {
  const d = new Date(Math.floor(timestampNs / 1_000_000));
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatNowClock(): string {
  return new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function describeActiveCause(streams: StreamLiveState[], fallbackTriggers: string[]): string {
  const alertStreams = streams.filter((s) => s.fusion_state === 'ALERT');
  const normalCount = streams.length - alertStreams.length;
  const suffix = streams.length > 1 && normalCount > 0 ? ` · ${normalCount} normal` : '';

  if (alertStreams.length > 0) {
    const first = alertStreams[0];
    const zone = formatZoneName(first.stream_id, first.zone_name);
    const hasVision =
      first.triggers.includes('vision_zone_intrusion') ||
      first.triggers.includes('vision_yolo_hazard');
    const hasAudio =
      first.triggers.includes('audio_spectral_spike') ||
      first.triggers.includes('audio_autoencoder_anomaly');
    const hasOcclusion = first.triggers.includes('sensor_fault_vision_occlusion');
    if (hasVision) return `Foreign object · ${zone}${suffix}`;
    if (hasAudio) return `Motor vibration · ${zone}${suffix}`;
    if (hasOcclusion) return `Vision occlusion · ${zone}${suffix}`;
    return `Advisory hold · ${zone}${suffix}`;
  }

  const allTriggers = new Set<string>(fallbackTriggers);
  if (allTriggers.has('vision_zone_intrusion') || allTriggers.has('vision_yolo_hazard')) {
    return `Foreign object${suffix}`;
  }
  if (allTriggers.has('audio_spectral_spike') || allTriggers.has('audio_autoencoder_anomaly')) {
    return `Motor vibration${suffix}`;
  }
  if (allTriggers.has('sensor_fault_vision_occlusion')) {
    return `Vision occlusion${suffix}`;
  }
  return `Advisory hold${suffix}`;
}

export function LiveBenchTab({
  deviceLabel,
  runtimeSettings,
  onRunStopped,
  onMonitoringStateChange,
  onSparklineSamplesChange,
}: LiveBenchTabProps) {
  const [numStreams, setNumStreams] = useState<number>(1);
  const [precision, setPrecision] = useState<ModelPrecision>('fp16');
  const [wsState, setWsState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [telemetry, setTelemetry] = useState<TelemetryMessage | null>(null);
  const [previews, setPreviews] = useState<Record<string, PreviewFrameMessage>>({});
  const [eventLog, setEventLog] = useState<WorkcellLogEntry[]>([]);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [latencyHistory, setLatencyHistory] = useState<LatencyHistoryPoint[]>([]);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [jsonOpen, setJsonOpen] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth >= 1280,
  );
  const [copied, setCopied] = useState<boolean>(false);

  const switchingRef = useRef<boolean>(false);
  const activeRunIdRef = useRef<string | null>(null);
  const prevStreamStateRef = useRef<Record<string, { state: FusionState; causeKey: string }>>({});
  const readyLoggedRef = useRef<boolean>(false);

  useEffect(() => {
    let active = true;
    fetchBenchIncidents()
      .then((res) => {
        if (!active || res.incidents.length === 0) return;
        setIncidents(res.incidents);
        setEventLog((prev) => {
          if (prev.length > 0) return prev;
          return res.incidents.slice(0, 24).map((inc) => ({
            id: inc.incident_id,
            streamId: inc.stream_id,
            timeStr: formatClockTime(inc.timestamp_ns),
            severity: 'alert',
            message: formatIncidentLogMessage(inc),
            incident: inc,
          }));
        });
      })
      .catch(() => {
        // Ignore initial incident fetch failure if backend is still starting
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (!active) return;
      setWsState('connecting');
      ws = new WebSocket(getTelemetryWsUrl());

      ws.onopen = () => {
        if (!active) return;
        setWsState('connected');
        if (!readyLoggedRef.current) {
          readyLoggedRef.current = true;
          setEventLog((prev) => {
            if (prev.some((e) => e.id === 'sys-ready')) return prev;
            return [
              ...prev,
              {
                id: 'sys-ready',
                streamId: 'system',
                timeStr: formatNowClock(),
                severity: 'info',
                message: 'System ready',
              },
            ];
          });
        }
      };

      ws.onmessage = (event: MessageEvent<string>) => {
        if (!active) return;
        try {
          const msg = JSON.parse(event.data) as TelemetrySocketMessage;
          if (msg.type === 'telemetry') {
            setTelemetry(msg);
            if (msg.running && msg.num_streams >= 1 && !switchingRef.current) {
              setNumStreams(msg.num_streams);
            }
            if (msg.run_id && msg.run_id !== activeRunIdRef.current) {
              activeRunIdRef.current = msg.run_id;
              prevStreamStateRef.current = {};
              setLatencyHistory([]);
              setEventLog((prev) => {
                const startEntry: WorkcellLogEntry = {
                  id: `run-start-${msg.run_id}`,
                  streamId: 'system',
                  timeStr: formatClockTime(msg.timestamp_ns),
                  severity: 'info',
                  message: `Monitoring started (${msg.num_streams} ${
                    msg.num_streams === 1 ? 'camera' : 'cameras'
                  })`,
                };
                return [startEntry, ...prev.filter((e) => e.id !== startEntry.id)].slice(0, 32);
              });
            }

            // Append real wall-clock latency sample for Performance Overview
            if (msg.running && msg.frames_processed > 0) {
              const lat = msg.latest_latency_ms ?? msg.mean_latency_ms;
              const point: LatencyHistoryPoint = {
                elapsedSec: Number(msg.elapsed_sec.toFixed(1)),
                timeLabel: formatElapsedShort(msg.elapsed_sec),
                decodeMs: Number(lat.decode_ms.toFixed(2)),
                preprocessMs: Number(lat.preprocess_ms.toFixed(2)),
                inferMs: Number(lat.infer_ms.toFixed(2)),
                totalMs: Number(
                  (lat.decode_ms + lat.preprocess_ms + lat.infer_ms + lat.fusion_ms).toFixed(2),
                ),
              };
              setLatencyHistory((prev) => {
                const last = prev[prev.length - 1];
                if (last && Math.abs(last.elapsedSec - point.elapsedSec) < 0.25) {
                  return prev;
                }
                return [...prev.slice(-179), point];
              });
            }

            // Record human-readable state transitions without flooding
            if (msg.running && msg.streams.length > 0) {
              const additions: WorkcellLogEntry[] = [];
              const timeStr = formatClockTime(msg.timestamp_ns);
              for (const s of msg.streams) {
                const prev = prevStreamStateRef.current[s.stream_id];
                const hasVision =
                  s.triggers.includes('vision_zone_intrusion') ||
                  s.triggers.includes('vision_yolo_hazard');
                const hasAudio =
                  s.triggers.includes('audio_spectral_spike') ||
                  s.triggers.includes('audio_autoencoder_anomaly');
                const hasOcclusion = s.triggers.includes('sensor_fault_vision_occlusion');
                const causeKey = hasVision
                  ? 'vision'
                  : hasAudio
                    ? 'audio'
                    : hasOcclusion
                      ? 'occlusion'
                      : 'hold';
                const zoneName = formatZoneName(s.stream_id, s.zone_name);

                if (s.fusion_state === 'ALERT') {
                  const enteredAlert = !prev || prev.state !== 'ALERT';
                  const upgradedCause =
                    prev?.state === 'ALERT' &&
                    prev.causeKey !== causeKey &&
                    (causeKey === 'vision' || causeKey === 'audio' || causeKey === 'occlusion');
                  if (enteredAlert || upgradedCause) {
                    const summary =
                      causeKey === 'vision'
                        ? `Foreign object · ${zoneName}`
                        : causeKey === 'audio'
                          ? `Motor vibration · ${zoneName}`
                          : causeKey === 'occlusion'
                            ? `Vision occlusion · ${zoneName}`
                            : `Advisory hold · ${zoneName}`;
                    additions.push({
                      id: `${msg.timestamp_ns}-${s.stream_id}-${causeKey}`,
                      streamId: s.stream_id,
                      timeStr,
                      severity: 'alert',
                      message: summary,
                    });
                  }
                } else if (prev && prev.state === 'ALERT') {
                  additions.push({
                    id: `${msg.timestamp_ns}-${s.stream_id}-clear`,
                    streamId: s.stream_id,
                    timeStr,
                    severity: 'normal',
                    message: `${zoneName} cleared`,
                  });
                }

                prevStreamStateRef.current[s.stream_id] = {
                  state: s.fusion_state,
                  causeKey,
                };
              }

              if (additions.length > 0) {
                setEventLog((prev) => [...additions, ...prev].slice(0, 32));
              }
            }
          } else if (msg.type === 'preview') {
            setPreviews((prev) => ({
              ...prev,
              [msg.stream_id]: msg,
            }));
          } else if (msg.type === 'incident') {
            const inc = msg.incident;
            const incCauseKey =
              inc.cause === 'visual_obstacle'
                ? 'vision'
                : inc.cause === 'motor_vibration'
                  ? 'audio'
                  : inc.cause === 'vision_occlusion'
                    ? 'occlusion'
                    : 'hold';
            const cleanSummary = formatIncidentLogMessage(inc);

            setIncidents((prev) =>
              [inc, ...prev.filter((item) => item.incident_id !== inc.incident_id)].slice(0, 40),
            );
            setEventLog((prev) => {
              const matchIdx = prev.findIndex(
                (entry) =>
                  entry.severity === 'alert' &&
                  entry.streamId === inc.stream_id &&
                  !entry.incident,
              );
              if (matchIdx >= 0 && matchIdx < 6) {
                const updated = [...prev];
                updated[matchIdx] = {
                  ...updated[matchIdx],
                  message: cleanSummary,
                  incident: inc,
                };
                return updated;
              }
              prevStreamStateRef.current[inc.stream_id] = {
                state: 'ALERT',
                causeKey: incCauseKey,
              };
              const newEntry: WorkcellLogEntry = {
                id: inc.incident_id,
                streamId: inc.stream_id,
                timeStr: formatClockTime(inc.timestamp_ns),
                severity: 'alert',
                message: cleanSummary,
                incident: inc,
              };
              return [newEntry, ...prev.filter((entry) => entry.id !== inc.incident_id)].slice(
                0,
                32,
              );
            });
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        if (!active) return;
        setWsState('disconnected');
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
  }, []);

  const isRunning = telemetry?.running ?? false;

  useEffect(() => {
    onMonitoringStateChange?.(isRunning);
  }, [isRunning, onMonitoringStateChange]);

  useEffect(() => {
    if (!onSparklineSamplesChange) return;
    if (!isRunning || latencyHistory.length === 0) {
      onSparklineSamplesChange([]);
      return;
    }
    onSparklineSamplesChange(latencyHistory.slice(-24).map((p) => p.totalMs));
  }, [isRunning, latencyHistory, onSparklineSamplesChange]);

  const prunePreviewsForCount = (count: number) => {
    const allowed = new Set(Array.from({ length: count }, (_, i) => `cam_0${i + 1}`));
    setPreviews((prev) => {
      const next: Record<string, PreviewFrameMessage> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (allowed.has(k)) next[k] = v;
      }
      return next;
    });
  };

  const launchMonitor = async (targetStreams: number, targetPrecision: ModelPrecision) => {
    switchingRef.current = true;
    setBusy(true);
    setError(null);
    prunePreviewsForCount(targetStreams);
    try {
      await startBench({
        num_streams: targetStreams,
        precision: targetPrecision,
        audio_mode: runtimeSettings.audioMode,
        include_preview: true,
        preview_max_fps: runtimeSettings.previewMaxFps,
        preview_max_width:
          targetStreams === 1
            ? runtimeSettings.previewMaxWidth
            : Math.min(360, runtimeSettings.previewMaxWidth),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start workcell monitor');
    } finally {
      setBusy(false);
      window.setTimeout(() => {
        switchingRef.current = false;
      }, 250);
    }
  };

  const handleSelectStreams = async (n: number) => {
    setNumStreams(n);
    prunePreviewsForCount(n);
    if (isRunning) {
      await launchMonitor(n, precision);
    }
  };

  const handleSelectPrecision = async (p: ModelPrecision) => {
    setPrecision(p);
    if (isRunning) {
      await launchMonitor(numStreams, p);
    }
  };

  const handleToggleBench = async () => {
    if (isRunning) {
      setBusy(true);
      setError(null);
      try {
        await stopBench();
        setEventLog((prev) => {
          const stopEntry: WorkcellLogEntry = {
            id: `run-stop-${Date.now()}`,
            streamId: 'system',
            timeStr: formatNowClock(),
            severity: 'info',
            message: 'Monitoring stopped',
          };
          return [stopEntry, ...prev].slice(0, 32);
        });
        onRunStopped?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to stop workcell monitor');
      } finally {
        setBusy(false);
      }
    } else {
      prevStreamStateRef.current = {};
      setLatencyHistory([]);
      await launchMonitor(numStreams, precision);
    }
  };

  const handleInjectFault = async (streamId: string, faultType: FaultType) => {
    if (!isRunning) return;
    setError(null);
    try {
      await injectBenchFault({ stream_id: streamId, fault_type: faultType, duration_sec: 3.2 });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to trigger test event');
    }
  };

  const displayedStreamCount =
    isRunning && !busy ? telemetry?.num_streams || numStreams : numStreams;

  const activeStreamIds = useMemo(
    () => Array.from({ length: displayedStreamCount }, (_, i) => `cam_0${i + 1}`),
    [displayedStreamCount],
  );

  const streamById = useMemo(() => {
    const map: Record<string, StreamLiveState> = {};
    for (const s of telemetry?.streams ?? []) {
      map[s.stream_id] = s;
    }
    return map;
  }, [telemetry?.streams]);

  const fusionState: FusionState = isRunning ? (telemetry?.overall_fusion_state ?? 'NORMAL') : 'NORMAL';
  const isAlert = isRunning && fusionState === 'ALERT';
  const hasMeasurements = isRunning && (telemetry?.frames_processed ?? 0) > 0;

  const rawTotalBps =
    (telemetry?.bandwidth.raw_video_bps ?? 0) + (telemetry?.bandwidth.raw_audio_bps ?? 0);
  const edgeBps = telemetry?.bandwidth.filtered_edge_bps ?? 0;
  const bandwidthSavedPct = hasMeasurements ? (telemetry?.bandwidth.reduction_pct ?? 0) : 0;
  const h264SavedPct = hasMeasurements ? (telemetry?.bandwidth.h264_reduction_pct ?? 0) : 0;

  const meanLat = telemetry?.mean_latency_ms;
  const decodeMs = hasMeasurements ? (meanLat?.decode_ms ?? 0) : 0;
  const prepMs = hasMeasurements ? (meanLat?.preprocess_ms ?? 0) : 0;
  const modelMs = hasMeasurements ? (meanLat?.infer_ms ?? 0) : 0;
  const decisionMs = hasMeasurements ? (meanLat?.fusion_ms ?? 0) : 0;
  const exactTotalMs = decodeMs + prepMs + modelMs + decisionMs;
  const gpuCapacityFps = hasMeasurements && exactTotalMs > 0 ? 1000 / exactTotalMs : 0;

  const activeDevice = telemetry?.device_name || deviceLabel;

  const waveform = useMemo(() => {
    const raw = telemetry?.audio_waveform;
    if (raw && raw.length > 0) return raw;
    return Array.from({ length: 32 }, () => 0);
  }, [telemetry?.audio_waveform]);

  const latestAudioDb = useMemo(() => {
    for (const s of telemetry?.streams ?? []) {
      if (s.audio_metrics) return s.audio_metrics.rms_db;
    }
    return null;
  }, [telemetry?.streams]);

  const audioAlertActive = useMemo(
    () =>
      isRunning &&
      ((telemetry?.streams ?? []).some(
        (s) =>
          s.triggers.includes('audio_spectral_spike') ||
          s.triggers.includes('audio_autoencoder_anomaly'),
      ) ||
        waveform.slice(-4).some((v) => v >= 0.22)),
    [isRunning, telemetry?.streams, waveform],
  );

  const activeCauseText = useMemo(
    () => describeActiveCause(telemetry?.streams ?? [], telemetry?.latest_event?.triggers ?? []),
    [telemetry?.streams, telemetry?.latest_event?.triggers],
  );

  const activeAdvisoryAction: ActionCode = useMemo(() => {
    if (!isAlert) return 'CONTINUE';
    const alertStreams = (telemetry?.streams ?? []).filter((s) => s.fusion_state === 'ALERT');
    if (alertStreams.some((s) => s.recommended_action_code === 'HOLD_TRAJECTORY')) {
      return 'HOLD_TRAJECTORY';
    }
    if (alertStreams.some((s) => s.recommended_action_code === 'REDUCE_SPEED')) {
      return 'REDUCE_SPEED';
    }
    return telemetry?.latest_event?.recommended_action_code ?? 'HOLD_TRAJECTORY';
  }, [isAlert, telemetry?.streams, telemetry?.latest_event?.recommended_action_code]);

  const statusSparkline = useMemo(
    () => latencyHistory.slice(-18).map((pt) => pt.inferMs),
    [latencyHistory],
  );

  const latestEvent = telemetry?.latest_event ?? null;
  const latestEventJson = useMemo(() => {
    if (!latestEvent) return null;
    return JSON.stringify(latestEvent, null, 2);
  }, [latestEvent]);

  const handleCopyJson = async () => {
    if (!latestEventJson) return;
    try {
      await navigator.clipboard.writeText(latestEventJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="space-y-5">
      {/* Floating Control Toolbar Row matching reference */}
      <section className="flex flex-wrap items-center justify-between gap-4">
        {/* Left: Cameras & Precision Pill Controls */}
        <div className="flex flex-wrap items-center gap-4">
          {/* Cameras 1-4 */}
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#4E5D78]">
              <Camera className="h-4 w-4 text-[#4E5D78]" strokeWidth={2} />
              <span>Cameras</span>
            </div>
            <div className="inline-flex items-center gap-1 rounded-full border border-[#E5EAF2] bg-white p-1 shadow-[0_2px_8px_rgba(20,34,59,0.03)]">
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSelectStreams(n)}
                  className={`flex h-7 w-7 items-center justify-center rounded-full font-mono-num text-[12px] font-bold transition-all disabled:opacity-50 ${
                    displayedStreamCount === n
                      ? 'bg-[#14223B] text-white shadow-xs'
                      : 'text-[#5A6A85] hover:bg-[#EFF3F9] hover:text-[#14223B]'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <div className="hidden h-5 w-px bg-[#DCE3EF] sm:block" />

          {/* Precision FP32 / FP16 */}
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#4E5D78]">
              <Crosshair className="h-4 w-4 text-[#4E5D78]" strokeWidth={2} />
              <span>Precision</span>
            </div>
            <div className="inline-flex items-center gap-1 rounded-full border border-[#E5EAF2] bg-white p-1 shadow-[0_2px_8px_rgba(20,34,59,0.03)]">
              {(['fp32', 'fp16'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSelectPrecision(p)}
                  className={`rounded-full px-3 py-1 text-[11.5px] font-bold uppercase transition-all disabled:opacity-50 ${
                    precision === p
                      ? 'bg-[#14223B] text-white shadow-xs'
                      : 'text-[#5A6A85] hover:bg-[#EFF3F9] hover:text-[#14223B]'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Reconnecting Status (only when offline) + Primary Orange CTA */}
        <div className="flex items-center gap-3">
          {wsState !== 'connected' && (
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#F26522]">
              <span className="h-2 w-2 rounded-full bg-[#F26522]" />
              <span>Reconnecting</span>
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleToggleBench()}
            className="inline-flex items-center gap-2 rounded-[12px] bg-[#F26522] px-5 py-2.5 text-[13px] font-bold text-white shadow-[0_6px_16px_rgba(242,101,34,0.28)] transition-all hover:bg-[#DC5415] active:scale-[0.99] disabled:opacity-60"
          >
            {isRunning ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop Monitor</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Start Monitor</span>
              </>
            )}
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-[12px] border border-[#F26522]/35 bg-[#FFF3EB] px-4 py-2.5 text-[13px] font-medium text-[#9A3412]">
          {error}
        </div>
      )}

      {/* Primary 2-Column Bento (independent vertical stacks prevent card stretching voids) */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.58fr)_minmax(0,1fr)]">
        {/* Left Column: Live Feed + Performance Overview */}
        <div className="flex min-w-0 flex-col gap-5">
          <LiveFeedCard
            isRunning={isRunning}
            isAlert={isAlert}
            activeAdvisoryAction={activeAdvisoryAction}
            elapsedSec={telemetry?.elapsed_sec ?? 0}
            displayedStreamCount={displayedStreamCount}
            activeStreamIds={activeStreamIds}
            previews={previews}
            streamById={streamById}
            onInjectFault={(camId, faultType) => void handleInjectFault(camId, faultType)}
          />

          <PerformanceOverviewCard
            history={latencyHistory}
            decodeMs={decodeMs}
            preprocessMs={prepMs}
            inferMs={modelMs}
            exactTotalMs={exactTotalMs}
            p95Ms={telemetry?.p95_total_latency_ms ?? 0}
            hasMeasurements={hasMeasurements}
          />
        </div>

        {/* Right Column: System Status + Recent Alert + Audio + Event Log */}
        <div className="flex min-w-0 flex-col gap-5">
          <SystemStatusPanel
            isRunning={isRunning}
            isAlert={isAlert}
            hasMeasurements={hasMeasurements}
            activeCauseText={activeCauseText}
            activeDevice={activeDevice}
            gpuCapacityFps={gpuCapacityFps}
            liveSamplingFps={telemetry?.achieved_total_fps ?? 0}
            exactTotalMs={exactTotalMs}
            bandwidthSavedPct={bandwidthSavedPct}
            h264SavedPct={h264SavedPct}
            edgeRateLabel={formatDataRate(edgeBps)}
            rawRateLabel={formatDataRate(rawTotalBps)}
            statusSparkline={statusSparkline}
            latestIncident={incidents[0] ?? null}
            onInspectIncident={(id) => setSelectedIncidentId(id)}
          />

          {/* Compact Workcell Audio Waveform */}
          <section className="es-card p-4">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Volume2
                  className={`h-4 w-4 ${audioAlertActive ? 'text-[#F26522]' : 'text-[#2563EB]'}`}
                />
                <h2 className="text-[14px] font-bold text-[#14223B]">Audio</h2>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    audioAlertActive
                      ? 'bg-[#FFF1E6] text-[#EA580C]'
                      : isRunning
                        ? 'bg-[#ECFDF5] text-[#15803D]'
                        : 'bg-[#EEF2F7] text-[#64748B]'
                  }`}
                >
                  {audioAlertActive ? 'Spike' : isRunning ? 'Normal' : 'Idle'}
                </span>
              </div>
              <span className="font-mono-num text-[12px] font-bold text-[#14223B]">
                {latestAudioDb !== null ? `${latestAudioDb.toFixed(1)} dB` : '—'}
              </span>
            </div>

            <div className="relative flex h-[52px] items-end gap-[3px] rounded-[10px] border border-[#E6EAF2] bg-[#F8FAFD] px-2 py-2">
              <div
                className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[#F26522]/45"
                style={{ bottom: '28%' }}
              />
              {waveform.map((amp, idx) => {
                const clamped = Math.max(0.05, Math.min(1, amp));
                const isSpike = amp >= 0.22;
                return (
                  <div
                    key={idx}
                    className="flex h-full flex-1 items-end"
                    title={`${(amp * 100).toFixed(0)}%`}
                  >
                    <div
                      className={`w-full rounded-[2px] transition-[height,background-color] duration-100 ${
                        isSpike
                          ? 'bg-[#F26522]'
                          : isRunning
                            ? 'bg-[#2563EB]/75'
                            : 'bg-[#CBD5E1]'
                      }`}
                      style={{ height: `${Math.round(clamped * 100)}%` }}
                    />
                  </div>
                );
              })}
            </div>
          </section>

          <EventLogCard
            entries={eventLog}
            onSelectIncident={(id) => setSelectedIncidentId(id)}
          />
        </div>
      </div>

      {/* Collapsible ROS 2 Output Payload Inspector (Expanded by default on desktop >= 1280px) */}
      <section className="es-card overflow-hidden">
        <button
          type="button"
          onClick={() => setJsonOpen((prev) => !prev)}
          aria-expanded={jsonOpen}
          className="flex w-full flex-wrap items-center justify-between gap-2 px-5 py-3 text-left transition-colors hover:bg-[#F8FAFD]"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            {jsonOpen ? (
              <ChevronDown className="h-4 w-4 text-[#5A6A85]" />
            ) : (
              <ChevronRight className="h-4 w-4 text-[#5A6A85]" />
            )}
            <span className="text-[13.5px] font-bold text-[#14223B]">ROS 2 Event JSON</span>
            <code className="rounded-md border border-[#E5EAF2] bg-[#F4F7FC] px-2 py-0.5 font-mono-num text-[11px] font-semibold text-[#5A6A85]">
              1.0-ros2-compat
            </code>
            <span
              className="rounded-full border border-[#DCE6F5] bg-[#EFF6FF] px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#2563EB]"
              title="Exact serialized UTF-8 byte length of emitted ROS 2 payload"
            >
              {latestEvent ? `payload_bytes: ${latestEvent.payload_bytes} B` : 'payload_bytes: —'}
            </span>
            <span
              className={`rounded-full border px-2.5 py-0.5 font-mono-num text-[10.5px] font-bold ${
                latestEvent?.escalation_gate === 'ESCALATE_SERVER'
                  ? 'border-[#FED7AA] bg-[#FFF3EB] text-[#C2410C]'
                  : 'border-[#DCE3EF] bg-[#F1F5F9] text-[#475569]'
              }`}
              title="Uncertainty-gated transmission policy: LOCAL_ONLY heartbeat JSON vs ESCALATE_SERVER keyframe + semantic event"
            >
              {latestEvent?.escalation_gate ?? 'LOCAL_ONLY'}
            </span>
            <span
              className="rounded-full border border-[#DCE3EF] bg-[#F8FAFD] px-2.5 py-0.5 text-[10.5px] font-semibold text-[#4E5D78]"
              title="In-RAM Gaussian blur over detected person boxes + non-invertible scalar audio statistics"
            >
              Privacy: In-RAM Redacted
            </span>
          </div>
          <span className="rounded-lg border border-[#E5EAF2] bg-[#F4F7FC] px-2.5 py-1 text-[11.5px] font-semibold text-[#4E5D78]">
            {jsonOpen ? 'Hide' : 'Show'}
          </span>
        </button>

        {jsonOpen && (
          <div className="border-t border-[#EEF2F7] p-4">
            {latestEvent && (
              <div className="mb-3 grid grid-cols-2 gap-2 rounded-[12px] border border-[#E6EAF2] bg-[#F8FAFD] px-3.5 py-2.5 font-mono-num text-[11.5px] sm:grid-cols-4">
                <div>
                  <span className="block text-[10px] font-sans font-semibold uppercase tracking-wide text-[#7C8BA1]">
                    stream_id
                  </span>
                  <span className="font-bold text-[#14223B]">{latestEvent.stream_id}</span>
                </div>
                <div>
                  <span className="block text-[10px] font-sans font-semibold uppercase tracking-wide text-[#7C8BA1]">
                    fusion_state
                  </span>
                  <span
                    className={`font-bold ${
                      latestEvent.fusion_state === 'ALERT' ? 'text-[#F26522]' : 'text-[#16A34A]'
                    }`}
                  >
                    {latestEvent.fusion_state}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-sans font-semibold uppercase tracking-wide text-[#7C8BA1]">
                    recommended_action_code
                  </span>
                  <span
                    className={`font-bold ${
                      latestEvent.recommended_action_code === 'CONTINUE'
                        ? 'text-[#16A34A]'
                        : 'text-[#F26522]'
                    }`}
                  >
                    {latestEvent.recommended_action_code}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="block text-[10px] font-sans font-semibold uppercase tracking-wide text-[#7C8BA1]">
                      payload_bytes
                    </span>
                    <span className="font-bold text-[#2563EB]">
                      {latestEvent.payload_bytes} B UTF-8
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={!latestEventJson}
                    onClick={() => void handleCopyJson()}
                    className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#E2E8F0] bg-white px-2.5 py-1 font-sans text-[11.5px] font-semibold text-[#14223B] hover:bg-[#EEF2F7] disabled:opacity-40"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-[#16A34A]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-[#5A6A85]" />
                    )}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>
            )}

            {!latestEvent && (
              <div className="mb-2.5 flex items-center justify-between">
                <span className="font-mono-num text-[11.5px] text-[#64748B]">
                  Waiting for live ROS 2 semantic event stream…
                </span>
                <button
                  type="button"
                  disabled
                  className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#E2E8F0] bg-[#F8FAFD] px-2.5 py-1 text-[11.5px] font-semibold text-[#14223B] opacity-40"
                >
                  <Copy className="h-3.5 w-3.5 text-[#5A6A85]" />
                  <span>Copy</span>
                </button>
              </div>
            )}

            <pre className="max-h-[260px] overflow-auto rounded-[12px] border border-[#E6EAF2] bg-[#FAFBFD] p-4 font-mono-num text-[12px] leading-relaxed text-[#14223B]">
              {latestEventJson ?? '// Start monitor to inspect live 1.0-ros2-compat JSON payload'}
            </pre>
          </div>
        )}
      </section>

      <IncidentSnapshotModal
        incidents={incidents}
        selectedId={selectedIncidentId}
        onSelectId={setSelectedIncidentId}
      />
    </div>
  );
}
