import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Image as ImageIcon,
  Play,
  RotateCcw,
  Square,
  Volume2,
  Waves,
} from 'lucide-react';
import {
  fetchBenchIncidents,
  getTelemetryWsUrl,
  injectBenchFault,
  startBench,
  stopBench,
} from '../api/client';
import { IncidentSnapshotModal } from './IncidentSnapshotModal';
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
  onRunStopped?: () => void;
}

interface WorkcellLogEntry {
  id: string;
  streamId: string;
  timeStr: string;
  severity: 'alert' | 'normal';
  message: string;
  incident?: IncidentRecord;
}

function formatDataRate(bps: number): string {
  const kBps = bps / 8000;
  if (kBps >= 1000) {
    return `${(kBps / 1000).toFixed(1)} MB/s`;
  }
  return `${kBps.toFixed(1)} KB/s`;
}

const ZONE_LABELS: Record<string, string> = {
  cam_01: 'Zone A',
  cam_02: 'Zone B',
  cam_03: 'Zone C',
  cam_04: 'Zone D',
};

function formatCameraName(streamId: string): string {
  const match = streamId.match(/(\d+)$/);
  if (match) {
    return `Camera ${Number(match[1])}`;
  }
  return streamId;
}

function formatZoneName(streamId: string, explicitZone?: string): string {
  return explicitZone || ZONE_LABELS[streamId] || 'Zone A';
}

function formatActionLabel(code: ActionCode): string {
  switch (code) {
    case 'HOLD_TRAJECTORY':
      return 'Robot Paused';
    case 'REDUCE_SPEED':
      return 'Speed Reduced';
    default:
      return 'Normal Motion';
  }
}

function describeActiveCause(streams: StreamLiveState[], fallbackTriggers: string[]): string {
  const alertStreams = streams.filter((s) => s.fusion_state === 'ALERT');
  const normalCount = streams.length - alertStreams.length;
  const suffix =
    streams.length > 1 && normalCount > 0
      ? ` · ${normalCount} other ${normalCount === 1 ? 'zone' : 'zones'} normal`
      : '';

  if (alertStreams.length > 0) {
    const first = alertStreams[0];
    const zone = formatZoneName(first.stream_id, first.zone_name);
    const hasVision =
      first.triggers.includes('vision_zone_intrusion') ||
      first.triggers.includes('vision_yolo_hazard');
    const hasAudio =
      first.triggers.includes('audio_spectral_spike') ||
      first.triggers.includes('audio_autoencoder_anomaly');
    if (hasVision) return `Foreign object in ${zone}${suffix}`;
    if (hasAudio) return `Abnormal motor vibration in ${zone}${suffix}`;
    return `Safety hold clearing in ${zone}${suffix}`;
  }

  const allTriggers = new Set<string>(fallbackTriggers);
  if (allTriggers.has('vision_zone_intrusion') || allTriggers.has('vision_yolo_hazard')) {
    return `Foreign object detected${suffix}`;
  }
  if (allTriggers.has('audio_spectral_spike') || allTriggers.has('audio_autoencoder_anomaly')) {
    return `Abnormal motor vibration sound${suffix}`;
  }
  return `Safety hold clearing before resuming motion${suffix}`;
}

function niceScaleMax(totalMs: number): number {
  if (totalMs <= 0) return 20;
  const padded = totalMs * 1.18;
  const step = padded <= 25 ? 5 : padded <= 80 ? 10 : 20;
  return Math.ceil(padded / step) * step;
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

export function LiveBenchTab({ deviceLabel, onRunStopped }: LiveBenchTabProps) {
  const [numStreams, setNumStreams] = useState<number>(1);
  const [precision, setPrecision] = useState<ModelPrecision>('fp16');
  const [wsState, setWsState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [telemetry, setTelemetry] = useState<TelemetryMessage | null>(null);
  const [previews, setPreviews] = useState<Record<string, PreviewFrameMessage>>({});
  const [eventLog, setEventLog] = useState<WorkcellLogEntry[]>([]);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [jsonOpen, setJsonOpen] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const switchingRef = useRef<boolean>(false);
  const activeRunIdRef = useRef<string | null>(null);
  const prevStreamStateRef = useRef<Record<string, { state: FusionState; causeKey: string }>>({});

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
            message: inc.summary,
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
        if (active) setWsState('connected');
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
                const causeKey = hasVision ? 'vision' : hasAudio ? 'audio' : 'hold';
                const zoneName = formatZoneName(s.stream_id, s.zone_name);

                if (s.fusion_state === 'ALERT') {
                  const enteredAlert = !prev || prev.state !== 'ALERT';
                  const upgradedCause =
                    prev?.state === 'ALERT' &&
                    prev.causeKey !== causeKey &&
                    (causeKey === 'vision' || causeKey === 'audio');
                  if (enteredAlert || upgradedCause) {
                    const summary =
                      causeKey === 'vision'
                        ? `Obstacle detected in ${zoneName} → Robot paused, 1 event sent to server`
                        : causeKey === 'audio'
                          ? `Abnormal motor vibration in ${zoneName} → Robot paused, 1 event sent to server`
                          : `Safety hold active in ${zoneName} → Monitoring at 15 FPS`;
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
                    message: `${zoneName} clear → Resumed normal 3 FPS standby`,
                  });
                }

                prevStreamStateRef.current[s.stream_id] = {
                  state: s.fusion_state,
                  causeKey,
                };
              }

              if (additions.length > 0) {
                setEventLog((prev) => [...additions, ...prev].slice(0, 24));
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
                  : 'hold';
            setIncidents((prev) => [
              inc,
              ...prev.filter((item) => item.incident_id !== inc.incident_id),
            ].slice(0, 40));
            setEventLog((prev) => {
              // Attach snapshot to matching recent alert row for this stream if already logged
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
                  message: inc.summary,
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
                message: inc.summary,
                incident: inc,
              };
              return [
                newEntry,
                ...prev.filter((entry) => entry.id !== inc.incident_id),
              ].slice(0, 24);
            });
          }
        } catch {
          // Ignore malformed message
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
        audio_mode: 'dsp',
        include_preview: true,
        preview_max_fps: 5.0,
        preview_max_width: targetStreams === 1 ? 480 : 360,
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
        onRunStopped?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to stop workcell monitor');
      } finally {
        setBusy(false);
      }
    } else {
      setEventLog([]);
      prevStreamStateRef.current = {};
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

  // Keep UI stream count, camera grid, KPIs, and table 100% synchronized
  const displayedStreamCount = isRunning && !busy ? telemetry?.num_streams || numStreams : numStreams;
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

  // Exact bandwidth numbers
  const rawTotalBps =
    (telemetry?.bandwidth.raw_video_bps ?? 0) + (telemetry?.bandwidth.raw_audio_bps ?? 0);
  const edgeBps = telemetry?.bandwidth.filtered_edge_bps ?? 0;
  const hasMeasurements = isRunning && (telemetry?.frames_processed ?? 0) > 0;
  const bandwidthSavedPct = hasMeasurements ? (telemetry?.bandwidth.reduction_pct ?? 0) : 0;
  const h264SavedPct = hasMeasurements ? (telemetry?.bandwidth.h264_reduction_pct ?? 0) : 0;

  // Bug #4 fix: exact sum of the 4 stages, mathematically guaranteed bar widths
  const meanLat = telemetry?.mean_latency_ms;
  const decodeMs = hasMeasurements ? (meanLat?.decode_ms ?? 0) : 0;
  const prepMs = hasMeasurements ? (meanLat?.preprocess_ms ?? 0) : 0;
  const modelMs = hasMeasurements ? (meanLat?.infer_ms ?? 0) : 0;
  const decisionMs = hasMeasurements ? (meanLat?.fusion_ms ?? 0) : 0;
  const exactTotalMs = decodeMs + prepMs + modelMs + decisionMs;
  const scaleMaxMs = niceScaleMax(exactTotalMs);
  const scaleTicks = [0, scaleMaxMs * 0.25, scaleMaxMs * 0.5, scaleMaxMs * 0.75, scaleMaxMs];

  const activeDevice = telemetry?.device_name || deviceLabel;

  // Audio waveform (32 real RMS samples)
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

  const latestEventJson = useMemo(() => {
    if (!telemetry?.latest_event) return null;
    return JSON.stringify(telemetry.latest_event, null, 2);
  }, [telemetry?.latest_event]);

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
      {/* Compact Instrument Control Bar */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF] px-4 py-3">
        <div className="flex flex-wrap items-center gap-5">
          {/* Cameras 1-4 (always interactive; hot-switches live when running) */}
          <div className="flex items-center gap-2.5">
            <span className="text-[12px] font-semibold text-[#52525B]">Cameras</span>
            <div className="inline-flex rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] p-0.5">
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSelectStreams(n)}
                  className={`min-w-[34px] rounded-[4px] px-2.5 py-1 font-mono-num text-[12px] font-semibold transition-colors disabled:opacity-50 ${
                    displayedStreamCount === n
                      ? 'bg-[#18181B] text-[#FFFFFF]'
                      : 'text-[#52525B] hover:text-[#18181B]'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          {/* Model Precision */}
          <div className="flex items-center gap-2.5">
            <span className="text-[12px] font-semibold text-[#52525B]">Precision</span>
            <div className="inline-flex rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] p-0.5">
              {(['fp32', 'fp16'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSelectPrecision(p)}
                  className={`rounded-[4px] px-2.5 py-1 text-[12px] font-semibold uppercase transition-colors disabled:opacity-50 ${
                    precision === p
                      ? 'bg-[#18181B] text-[#FFFFFF]'
                      : 'text-[#52525B] hover:text-[#18181B]'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 text-[12px] text-[#52525B]">
            <span
              className={`h-2 w-2 rounded-full ${
                wsState === 'connected'
                  ? isRunning
                    ? 'bg-[#15803D]'
                    : 'bg-[#A1A1AA]'
                  : 'bg-[#EA580C]'
              }`}
            />
            <span>
              {wsState === 'connected' ? (isRunning ? 'Live' : 'Ready') : 'Reconnecting…'}
            </span>
            {isRunning && (
              <>
                <span className="text-[#D4D4D8]">·</span>
                <span className="font-mono-num text-[#18181B]">
                  {(telemetry?.elapsed_sec ?? 0).toFixed(1)}s
                </span>
              </>
            )}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleToggleBench()}
            className={`inline-flex items-center gap-2 rounded-[6px] px-4 py-2 text-[13px] font-semibold text-[#FFFFFF] transition-colors disabled:opacity-60 ${
              isRunning
                ? 'bg-[#18181B] hover:bg-[#27272A]'
                : 'bg-[#EA580C] hover:bg-[#C2410C]'
            }`}
          >
            {isRunning ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current text-[#EA580C]" />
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
        <div className="rounded-[6px] border border-[#EA580C]/40 bg-[#FFF7ED] px-4 py-2.5 text-[13px] font-medium text-[#9A3412]">
          {error}
        </div>
      )}

      {/* Hero-First Composition: Left 60% Camera + Audio | Right 40% KPIs + Frame Time + Event Log */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        {/* LEFT 60% */}
        <div className="flex flex-col gap-5 lg:col-span-3">
          {/* Live Workcell Camera Feed + Live Audio Strip */}
          <div className="overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
            <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
              <div>
                <h2 className="text-[14px] font-semibold text-[#18181B]">
                  Live Workcell Camera Feed
                </h2>
                <p className="text-[12px] text-[#71717A]">
                  Overhead safety-zone monitoring with adaptive frame rate
                </p>
              </div>
              <span className="text-[12px] font-medium text-[#52525B]">
                <span className="font-mono-num font-semibold text-[#18181B]">
                  {displayedStreamCount}
                </span>{' '}
                {displayedStreamCount === 1 ? 'active camera' : 'active cameras'}
              </span>
            </div>

            {/* Camera Surface */}
            <div className="bg-[#F7F7F5] p-3.5">
              {isRunning ? (
                displayedStreamCount === 1 ? (
                  <div className="mx-auto max-w-[540px] overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
                    {previews.cam_01 ? (
                      <img
                        src={`data:image/jpeg;base64,${previews.cam_01.jpeg_b64}`}
                        alt="Zone A Camera 1 live feed"
                        className="block aspect-square w-full object-contain"
                      />
                    ) : (
                      <div className="flex aspect-square items-center justify-center text-[13px] text-[#71717A]">
                        Starting Zone A stream…
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E4E7] px-3.5 py-2 text-[12px]">
                      <span className="font-semibold text-[#18181B]">Camera 1 · Zone A</span>
                      <div className="flex items-center gap-1.5">
                        <span className="mr-1 text-[11px] text-[#71717A]">Test fault:</span>
                        <button
                          type="button"
                          onClick={() => void handleInjectFault('cam_01', 'visual_obstacle')}
                          className="inline-flex items-center gap-1 rounded-[4px] border border-[#E4E4E7] bg-[#F7F7F5] px-2 py-1 text-[11px] font-medium text-[#18181B] hover:border-[#EA580C] hover:text-[#EA580C]"
                        >
                          <AlertTriangle className="h-3 w-3" />
                          <span>Obstacle</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleInjectFault('cam_01', 'motor_vibration')}
                          className="inline-flex items-center gap-1 rounded-[4px] border border-[#E4E4E7] bg-[#F7F7F5] px-2 py-1 text-[11px] font-medium text-[#18181B] hover:border-[#EA580C] hover:text-[#EA580C]"
                        >
                          <Waves className="h-3 w-3" />
                          <span>Vibration</span>
                        </button>
                        <button
                          type="button"
                          disabled={streamById.cam_01?.fusion_state !== 'ALERT'}
                          onClick={() => void handleInjectFault('cam_01', 'clear')}
                          className={`inline-flex items-center gap-1 rounded-[4px] border px-2 py-1 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                            streamById.cam_01?.fusion_state === 'ALERT'
                              ? 'border-[#15803D]/50 bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]'
                              : 'border-[#E4E4E7] bg-[#F7F7F5] text-[#71717A]'
                          }`}
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>Clear</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {activeStreamIds.map((camId) => {
                      const frame = previews[camId];
                      const st = streamById[camId];
                      const camAlert = st?.fusion_state === 'ALERT';
                      const zone = formatZoneName(camId, st?.zone_name);
                      return (
                        <div
                          key={camId}
                          className={`overflow-hidden rounded-[6px] border bg-[#FFFFFF] transition-colors ${
                            camAlert ? 'border-[#EA580C]' : 'border-[#E4E4E7]'
                          }`}
                        >
                          <div className="aspect-square bg-[#F4F4F2]">
                            {frame ? (
                              <img
                                src={`data:image/jpeg;base64,${frame.jpeg_b64}`}
                                alt={`${zone} live feed`}
                                className="block h-full w-full object-contain"
                              />
                            ) : (
                              <div className="flex h-full items-center justify-center text-[12px] text-[#71717A]">
                                Connecting {zone}…
                              </div>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[#E4E4E7] px-3 py-2 text-[12px]">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[#18181B]">{zone}</span>
                              <span
                                className={`font-medium ${
                                  camAlert ? 'text-[#EA580C]' : 'text-[#15803D]'
                                }`}
                              >
                                {camAlert ? 'Alert · ' : 'Normal · '}
                                <span className="font-mono-num">
                                  {(st?.target_vision_fps ?? 3).toFixed(0)} FPS
                                </span>
                              </span>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                title={`Drop foreign object in ${zone}`}
                                onClick={() => void handleInjectFault(camId, 'visual_obstacle')}
                                className="rounded-[4px] border border-[#E4E4E7] bg-[#F7F7F5] px-1.5 py-0.5 text-[11px] font-medium text-[#52525B] hover:border-[#EA580C] hover:text-[#EA580C]"
                              >
                                Obstacle
                              </button>
                              <button
                                type="button"
                                title={`Trigger motor vibration in ${zone}`}
                                onClick={() => void handleInjectFault(camId, 'motor_vibration')}
                                className="rounded-[4px] border border-[#E4E4E7] bg-[#F7F7F5] px-1.5 py-0.5 text-[11px] font-medium text-[#52525B] hover:border-[#EA580C] hover:text-[#EA580C]"
                              >
                                Vibration
                              </button>
                              <button
                                type="button"
                                title={`Clear active alert in ${zone}`}
                                disabled={!camAlert}
                                onClick={() => void handleInjectFault(camId, 'clear')}
                                className={`rounded-[4px] border px-1.5 py-0.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                                  camAlert
                                    ? 'border-[#15803D]/50 bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]'
                                    : 'border-[#E4E4E7] bg-[#F7F7F5] text-[#71717A]'
                                }`}
                              >
                                Clear
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <div className="flex min-h-[380px] flex-col items-center justify-center rounded-[6px] border border-dashed border-[#D4D4D8] bg-[#FFFFFF] px-6 text-center">
                  <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] text-[#52525B]">
                    <Camera className="h-5 w-5" />
                  </div>
                  <p className="text-[14px] font-semibold text-[#18181B]">
                    Workcell Monitor Ready ({displayedStreamCount}{' '}
                    {displayedStreamCount === 1 ? 'camera' : 'cameras'} selected)
                  </p>
                  <p className="mt-1 max-w-md text-[13px] text-[#71717A]">
                    Press Start Monitor to watch the live pick-and-place robot, conveyor line,
                    safety perimeter, and real-time audio anomaly detection.
                  </p>
                </div>
              )}
            </div>

            {/* Live Scrolling Audio Waveform Strip */}
            <div className="border-t border-[#E4E4E7] bg-[#FFFFFF] px-4 py-3.5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Volume2
                    className={`h-4 w-4 ${audioAlertActive ? 'text-[#EA580C]' : 'text-[#52525B]'}`}
                  />
                  <span className="text-[13px] font-semibold text-[#18181B]">
                    Workcell Microphone
                  </span>
                  <span
                    className={`text-[12px] font-medium ${
                      audioAlertActive
                        ? 'text-[#EA580C]'
                        : isRunning
                          ? 'text-[#15803D]'
                          : 'text-[#71717A]'
                    }`}
                  >
                    {audioAlertActive
                      ? 'Abnormal motor vibration spike'
                      : isRunning
                        ? 'Steady ambient motor hum'
                        : 'Idle'}
                  </span>
                </div>
                <div className="text-[12px] text-[#71717A]">
                  Level:{' '}
                  <span className="font-mono-num font-semibold text-[#18181B]">
                    {latestAudioDb !== null ? `${latestAudioDb.toFixed(1)} dB` : '—'}
                  </span>
                </div>
              </div>

              {/* 32-Sample Rolling Waveform */}
              <div className="relative flex h-[58px] items-end gap-[3px] rounded-[4px] border border-[#E4E4E7] bg-[#F7F7F5] px-2 py-2">
                {/* Alert threshold reference hairline (~22% height) */}
                <div
                  className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[#EA580C]/45"
                  style={{ bottom: '28%' }}
                />
                {waveform.map((amp, idx) => {
                  const clamped = Math.max(0.04, Math.min(1, amp));
                  const isSpike = amp >= 0.22;
                  return (
                    <div
                      key={idx}
                      className="flex h-full flex-1 items-end"
                      title={`Sample ${idx + 1}: ${(amp * 100).toFixed(0)}%`}
                    >
                      <div
                        className={`w-full rounded-[2px] transition-[height,background-color] duration-100 ${
                          isSpike
                            ? 'bg-[#EA580C]'
                            : isRunning
                              ? 'bg-[#15803D]/70'
                              : 'bg-[#D4D4D8]'
                        }`}
                        style={{ height: `${Math.round(clamped * 100)}%` }}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#71717A]">
                <span>3.2 s rolling audio history</span>
                <span>Orange bars indicate vibration anomalies above threshold</span>
              </div>
            </div>
          </div>

          {/* Synchronized Active Cameras Table */}
          <div className="overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
            <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
              <h2 className="text-[14px] font-semibold text-[#18181B]">Active Workcell Cameras</h2>
              <span className="text-[12px] text-[#71717A]">
                <span className="font-mono-num font-semibold text-[#18181B]">
                  {displayedStreamCount}
                </span>{' '}
                configured
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E4E4E7] bg-[#F7F7F5] text-[12px] font-semibold text-[#52525B]">
                    <th className="px-4 py-2.5">Station / Zone</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Sampling Rate</th>
                    <th className="px-3 py-2.5">Robot Response</th>
                    <th className="px-3 py-2.5 text-right">Audio</th>
                    <th className="px-4 py-2.5 text-right">Frames</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E4E7]">
                  {activeStreamIds.map((camId) => {
                    const row = streamById[camId];
                    const rowAlert = isRunning && row?.fusion_state === 'ALERT';
                    const zone = formatZoneName(camId, row?.zone_name);
                    return (
                      <tr key={camId} className="hover:bg-[#F7F7F5]/60">
                        <td className="px-4 py-2.5 font-semibold text-[#18181B]">
                          {formatCameraName(camId)}{' '}
                          <span className="font-normal text-[#71717A]">· {zone}</span>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex items-center gap-1.5 text-[12px] font-semibold ${
                              !isRunning
                                ? 'text-[#71717A]'
                                : rowAlert
                                  ? 'text-[#EA580C]'
                                  : 'text-[#15803D]'
                            }`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full ${
                                !isRunning
                                  ? 'bg-[#D4D4D8]'
                                  : rowAlert
                                    ? 'bg-[#EA580C]'
                                    : 'bg-[#15803D]'
                              }`}
                            />
                            {!isRunning ? 'Standby' : rowAlert ? 'Alert' : 'Normal'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono-num text-[12px] text-[#18181B]">
                          {isRunning && row ? `${row.target_vision_fps.toFixed(0)} FPS` : '3 FPS'}
                        </td>
                        <td className="px-3 py-2.5 text-[12px] text-[#52525B]">
                          {isRunning && row
                            ? formatActionLabel(row.recommended_action_code)
                            : 'Ready'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num text-[12px] text-[#18181B]">
                          {isRunning && row?.audio_metrics
                            ? `${row.audio_metrics.rms_db.toFixed(1)} dB`
                            : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-num text-[12px] text-[#52525B]">
                          {isRunning && row ? row.frames_processed : 0}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* RIGHT 40% */}
        <div className="flex flex-col gap-5 lg:col-span-2">
          {/* 3 Hero Impact KPIs */}
          <div className="divide-y divide-[#E4E4E7] overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
            {/* KPI 1: Bandwidth Saved */}
            <div className="p-5">
              <div className="text-[12px] font-semibold text-[#52525B]">Bandwidth Saved</div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="font-mono-num text-[34px] font-semibold leading-none tracking-tight text-[#15803D]">
                  {hasMeasurements ? `${bandwidthSavedPct.toFixed(1)}%` : '—'}
                </span>
                {hasMeasurements && (
                  <span className="text-[12px] font-medium text-[#15803D]">less traffic</span>
                )}
              </div>
              <p className="mt-2 text-[13px] text-[#52525B]">
                {hasMeasurements ? (
                  <>
                    Sending{' '}
                    <span className="font-mono-num font-semibold text-[#18181B]">
                      {formatDataRate(edgeBps)}
                    </span>{' '}
                    instead of{' '}
                    <span className="font-mono-num font-semibold text-[#18181B]">
                      {formatDataRate(rawTotalBps)}
                    </span>{' '}
                    raw video
                    <span className="block text-[12px] text-[#71717A]">
                      Also{' '}
                      <span className="font-mono-num font-medium text-[#52525B]">
                        {h264SavedPct.toFixed(1)}%
                      </span>{' '}
                      lower than compressed H.264 streams
                    </span>
                  </>
                ) : (
                  'Only safety events and alert snapshots leave the edge device.'
                )}
              </p>
            </div>

            {/* KPI 2: Processing Speed (Real GPU Capacity + Adaptive Sampling Rate) */}
            <div className="p-5">
              <div className="text-[12px] font-semibold text-[#52525B]">Processing Speed</div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="font-mono-num text-[34px] font-semibold leading-none tracking-tight text-[#18181B]">
                  {hasMeasurements && exactTotalMs > 0
                    ? (1000 / exactTotalMs).toFixed(1)
                    : '—'}
                </span>
                {hasMeasurements && exactTotalMs > 0 && (
                  <span className="text-[13px] font-medium text-[#52525B]">FPS capacity</span>
                )}
              </div>
              <p className="mt-2 text-[13px] text-[#52525B]">
                {hasMeasurements ? (
                  <>
                    <span className="font-mono-num font-semibold text-[#18181B]">
                      {exactTotalMs.toFixed(1)} ms
                    </span>{' '}
                    per frame on {activeDevice}
                    <span className="block text-[12px] text-[#71717A]">
                      Sampling{' '}
                      <span className="font-mono-num font-medium text-[#52525B]">
                        {(telemetry?.achieved_total_fps ?? 0).toFixed(1)} FPS
                      </span>{' '}
                      (adaptive 3–15 FPS across{' '}
                      <span className="font-mono-num font-medium text-[#52525B]">
                        {displayedStreamCount}
                      </span>{' '}
                      {displayedStreamCount === 1 ? 'camera' : 'cameras'})
                    </span>
                  </>
                ) : (
                  `Measured live on ${activeDevice} when monitoring starts.`
                )}
              </p>
            </div>

            {/* KPI 3: Workcell Status */}
            <div className={`p-5 transition-colors ${isAlert ? 'bg-[#FFF7ED]' : 'bg-[#FFFFFF]'}`}>
              <div className="text-[12px] font-semibold text-[#52525B]">Workcell Status</div>
              <div className="mt-2 flex items-center gap-2.5">
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                    !isRunning ? 'bg-[#A1A1AA]' : isAlert ? 'bg-[#EA580C]' : 'bg-[#15803D]'
                  }`}
                />
                <span
                  className={`text-[20px] font-bold tracking-tight ${
                    !isRunning ? 'text-[#52525B]' : isAlert ? 'text-[#EA580C]' : 'text-[#15803D]'
                  }`}
                >
                  {!isRunning
                    ? 'Standby'
                    : isAlert
                      ? 'Alert · Robot Paused'
                      : 'Normal · 3 FPS Standby'}
                </span>
              </div>
              <p className="mt-1.5 text-[13px] text-[#52525B]">
                {!isRunning
                  ? 'Select 1–4 cameras above and press Start Monitor.'
                  : isAlert
                    ? activeCauseText
                    : 'Safety zone clear and motor acoustics within normal range.'}
              </p>
            </div>
          </div>

          {/* Time per Frame — Exact Proportional Horizontal Bar (Bug #4 Fix) */}
          <div className="rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF] p-5">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold text-[#18181B]">Time per Frame</h2>
                <p className="text-[12px] text-[#71717A]">
                  Average processing breakdown across each stage
                </p>
              </div>
              <div className="text-right">
                <span className="font-mono-num text-[18px] font-semibold text-[#18181B]">
                  {exactTotalMs.toFixed(1)}
                </span>
                <span className="ml-1 text-[12px] text-[#71717A]">ms total</span>
              </div>
            </div>

            {/* Calibrated Proportional Stacked Bar */}
            <div className="mt-4">
              <div
                className="flex h-7 w-full overflow-hidden rounded-[4px] border border-[#E4E4E7] bg-[#F7F7F5]"
                role="img"
                aria-label={`Time per frame total ${exactTotalMs.toFixed(1)} ms`}
              >
                {[
                  { label: 'Decode', ms: decodeMs, color: '#71717A' },
                  { label: 'Prep', ms: prepMs, color: '#A1A1AA' },
                  { label: 'AI Model', ms: modelMs, color: '#18181B' },
                  { label: 'Decision', ms: decisionMs, color: '#EA580C' },
                ].map((seg) => {
                  const pct = Math.max(0, Math.min(100, (seg.ms / scaleMaxMs) * 100));
                  return (
                    <div
                      key={seg.label}
                      style={{ width: `${pct}%`, backgroundColor: seg.color }}
                      title={`${seg.label}: ${seg.ms.toFixed(2)} ms`}
                      className="h-full transition-[width] duration-150"
                    />
                  );
                })}
              </div>

              {/* Exact Pixel-Aligned Ruler Ticks matching bar percentages */}
              <div className="relative mt-1.5 h-4 font-mono-num text-[10px] text-[#71717A]">
                {scaleTicks.map((tick, i) => {
                  const pct = (i / (scaleTicks.length - 1)) * 100;
                  const alignClass =
                    i === 0
                      ? 'translate-x-0'
                      : i === scaleTicks.length - 1
                        ? '-translate-x-full'
                        : '-translate-x-1/2';
                  return (
                    <span
                      key={i}
                      style={{ left: `${pct}%` }}
                      className={`absolute top-0 whitespace-nowrap ${alignClass}`}
                    >
                      {tick.toFixed(0)}
                      {i === scaleTicks.length - 1 ? ' ms' : ''}
                    </span>
                  );
                })}
              </div>
            </div>

            {/* 4-Stage Exact Numbers */}
            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-[#E4E4E7] pt-3.5 sm:grid-cols-4">
              {[
                { label: 'Decode', ms: decodeMs, color: '#71717A' },
                { label: 'Prep', ms: prepMs, color: '#A1A1AA' },
                { label: 'AI Model', ms: modelMs, color: '#18181B' },
                { label: 'Decision', ms: decisionMs, color: '#EA580C' },
              ].map((seg) => (
                <div key={seg.label}>
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#52525B]">
                    <span
                      className="h-2 w-2 rounded-[2px]"
                      style={{ backgroundColor: seg.color }}
                    />
                    <span>{seg.label}</span>
                  </div>
                  <div className="mt-0.5 font-mono-num text-[13px] font-semibold text-[#18181B]">
                    {seg.ms.toFixed(1)} ms
                  </div>
                </div>
              ))}
            </div>

            {hasMeasurements && (
              <div className="mt-3 border-t border-[#E4E4E7] pt-2.5 text-[12px] text-[#71717A]">
                95% of frames finish under{' '}
                <span className="font-mono-num font-semibold text-[#18181B]">
                  {(telemetry?.p95_total_latency_ms ?? 0).toFixed(1)} ms
                </span>
              </div>
            )}
          </div>

          {/* Human-Readable Workcell Event Log */}
          <div className="flex flex-1 flex-col overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
            <div className="flex items-center justify-between border-b border-[#E4E4E7] px-5 py-3">
              <h2 className="text-[14px] font-semibold text-[#18181B]">Workcell Event Log</h2>
              <span className="text-[12px] text-[#71717A]">
                <span className="font-mono-num font-semibold text-[#18181B]">
                  {eventLog.length}
                </span>{' '}
                {eventLog.length === 1 ? 'event' : 'events'}
              </span>
            </div>

            <div className="max-h-[250px] flex-1 overflow-y-auto divide-y divide-[#E4E4E7]">
              {eventLog.length > 0 ? (
                eventLog.map((entry) => {
                  const inc = entry.incident;
                  if (inc) {
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => setSelectedIncidentId(inc.incident_id)}
                        className="flex w-full items-start justify-between gap-3 px-5 py-3 text-left text-[12px] transition-colors hover:bg-[#FFF7ED]/70"
                      >
                        <div className="flex min-w-0 items-start gap-3">
                          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#EA580C]" />
                          <div className="min-w-0 leading-relaxed text-[#18181B]">
                            <span className="font-mono-num text-[11px] font-medium text-[#71717A]">
                              {entry.timeStr}
                            </span>
                            <span className="mx-1.5 text-[#D4D4D8]">—</span>
                            <span>{entry.message}</span>
                          </div>
                        </div>
                        <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[#E4E4E7] bg-[#F7F7F5] px-2 py-0.5 text-[11px] font-medium text-[#52525B]">
                          <ImageIcon className="h-3 w-3 text-[#EA580C]" />
                          <span className="font-mono-num">
                            {(inc.keyframe_bytes / 1000).toFixed(1)} KB
                          </span>
                        </span>
                      </button>
                    );
                  }
                  return (
                    <div key={entry.id} className="flex items-start gap-3 px-5 py-3 text-[12px]">
                      <span
                        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                          entry.severity === 'alert' ? 'bg-[#EA580C]' : 'bg-[#15803D]'
                        }`}
                      />
                      <div className="min-w-0 leading-relaxed text-[#18181B]">
                        <span className="font-mono-num text-[11px] font-medium text-[#71717A]">
                          {entry.timeStr}
                        </span>
                        <span className="mx-1.5 text-[#D4D4D8]">—</span>
                        <span>{entry.message}</span>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="px-5 py-8 text-center text-[13px] text-[#71717A]">
                  {isRunning
                    ? 'Workcell operating normally. Safety alerts and snapshots will appear here.'
                    : 'Start monitoring to record live safety events and alert snapshots.'}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Bottom Collapsible Drawer: Robot Output Payload (ROS 2 JSON) — Collapsed by default */}
      <section className="overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
        <button
          type="button"
          onClick={() => setJsonOpen((prev) => !prev)}
          aria-expanded={jsonOpen}
          className="flex w-full items-center justify-between px-4 py-3 text-left transition-colors hover:bg-[#F7F7F5]"
        >
          <div className="flex items-center gap-2.5">
            {jsonOpen ? (
              <ChevronDown className="h-4 w-4 text-[#52525B]" />
            ) : (
              <ChevronRight className="h-4 w-4 text-[#52525B]" />
            )}
            <span className="text-[13px] font-semibold text-[#18181B]">
              Robot Output Payload (ROS 2 JSON)
            </span>
            <span className="hidden text-[12px] text-[#71717A] sm:inline">
              Structured message emitted for robot controllers
            </span>
          </div>
          <span className="text-[12px] font-medium text-[#52525B]">
            {jsonOpen ? 'Hide' : 'Inspect'}
          </span>
        </button>

        {jsonOpen && (
          <div className="border-t border-[#E4E4E7] p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-[12px] text-[#71717A]">
                {telemetry?.latest_event ? (
                  <>
                    Latest event size:{' '}
                    <span className="font-mono-num font-semibold text-[#18181B]">
                      {telemetry.latest_event.payload_bytes}
                    </span>{' '}
                    bytes UTF-8
                  </>
                ) : (
                  'Waiting for live robot event payload…'
                )}
              </span>
              <button
                type="button"
                disabled={!latestEventJson}
                onClick={() => void handleCopyJson()}
                className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] px-2.5 py-1 text-[12px] font-medium text-[#18181B] hover:bg-[#EFEFED] disabled:opacity-40"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-[#15803D]" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-[#52525B]" />
                )}
                <span>{copied ? 'Copied' : 'Copy JSON'}</span>
              </button>
            </div>
            <pre className="max-h-[260px] overflow-auto rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] p-3.5 font-mono-num text-[12px] leading-relaxed text-[#18181B]">
              {latestEventJson ?? '// Start monitoring to view live ROS 2 JSON event messages.'}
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
