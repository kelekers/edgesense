import { useEffect } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { getIncidentSnapshotUrl } from '../api/client';
import type { ActionCode, IncidentRecord } from '../types/api';

interface IncidentSnapshotModalProps {
  incidents: IncidentRecord[];
  selectedId: string | null;
  onSelectId: (id: string | null) => void;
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

function formatTriggerLabel(raw: string): string {
  switch (raw) {
    case 'vision_zone_intrusion':
      return 'Safety zone intrusion';
    case 'vision_yolo_hazard':
      return 'Person in workcell';
    case 'audio_spectral_spike':
      return 'Motor vibration spike';
    case 'audio_autoencoder_anomaly':
      return 'Audio anomaly';
    default:
      return raw.replace(/_/g, ' ');
  }
}

function formatClock(timestampNs: number): string {
  const d = new Date(Math.floor(timestampNs / 1_000_000));
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatCauseTitle(incident: IncidentRecord): string {
  if (incident.cause === 'visual_obstacle') {
    return `Foreign object in ${incident.zone_name}`;
  }
  if (incident.cause === 'motor_vibration') {
    return `Abnormal motor vibration in ${incident.zone_name}`;
  }
  return `Safety hold in ${incident.zone_name}`;
}

export function IncidentSnapshotModal({
  incidents,
  selectedId,
  onSelectId,
}: IncidentSnapshotModalProps) {
  const currentIdx = selectedId ? incidents.findIndex((i) => i.incident_id === selectedId) : -1;
  const incident = currentIdx >= 0 ? incidents[currentIdx] : null;

  useEffect(() => {
    if (!incident) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onSelectId(null);
      } else if (e.key === 'ArrowLeft' && currentIdx > 0) {
        onSelectId(incidents[currentIdx - 1].incident_id);
      } else if (e.key === 'ArrowRight' && currentIdx < incidents.length - 1) {
        onSelectId(incidents[currentIdx + 1].incident_id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [incident, currentIdx, incidents, onSelectId]);

  if (!incident) return null;

  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx < incidents.length - 1;
  const keyframeKB = (incident.keyframe_bytes / 1000).toFixed(1);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#18181B]/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Incident snapshot for ${incident.zone_name}`}
      onClick={() => onSelectId(null)}
    >
      <div
        className="w-full max-w-[600px] overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF] shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E4E4E7] px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-[#EA580C]" />
              <h3 className="text-[15px] font-bold text-[#18181B]">
                {formatCauseTitle(incident)}
              </h3>
            </div>
            <p className="mt-0.5 text-[12px] text-[#71717A]">
              Captured at{' '}
              <span className="font-mono-num font-medium text-[#18181B]">
                {formatClock(incident.timestamp_ns)}
              </span>{' '}
              · Incident{' '}
              <span className="font-mono-num text-[#18181B]">
                {currentIdx + 1}/{incidents.length}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => onSelectId(null)}
            aria-label="Close snapshot viewer"
            className="rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F5] p-1.5 text-[#52525B] hover:text-[#18181B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Captured Real Keyframe JPEG */}
        <div className="bg-[#F7F7F5] p-4">
          <div className="mx-auto max-w-[460px] overflow-hidden rounded-[6px] border border-[#E4E4E7] bg-[#FFFFFF]">
            <img
              src={getIncidentSnapshotUrl(incident.incident_id)}
              alt={`Captured alert frame for ${incident.zone_name}`}
              className="block aspect-square w-full object-contain"
            />
          </div>
        </div>

        {/* Evidence Accounting Strip */}
        <div className="grid grid-cols-1 gap-3 border-t border-[#E4E4E7] px-5 py-3.5 text-[12px] sm:grid-cols-3">
          <div>
            <div className="text-[11px] font-medium text-[#71717A]">Robot Response</div>
            <div className="mt-0.5 font-semibold text-[#EA580C]">
              {formatActionLabel(incident.recommended_action_code)}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-[#71717A]">Data Sent to Server</div>
            <div className="mt-0.5 font-mono-num font-semibold text-[#15803D]">
              {incident.payload_bytes} B + {keyframeKB} KB
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-[#71717A]">Detection Signals</div>
            <div className="mt-0.5 font-medium text-[#18181B]">
              {incident.triggers.length > 0
                ? incident.triggers.map(formatTriggerLabel).join(', ')
                : 'Safety hold'}
            </div>
          </div>
        </div>

        {/* Navigation Footer */}
        <div className="flex items-center justify-between border-t border-[#E4E4E7] bg-[#F7F7F5] px-5 py-2.5 text-[12px]">
          <span className="text-[#71717A]">
            Only this alert snapshot was transmitted — continuous video stayed on the edge.
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!hasPrev}
              onClick={() => hasPrev && onSelectId(incidents[currentIdx - 1].incident_id)}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[#E4E4E7] bg-[#FFFFFF] px-2 py-1 font-medium text-[#18181B] hover:bg-[#F7F7F5] disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Newer</span>
            </button>
            <button
              type="button"
              disabled={!hasNext}
              onClick={() => hasNext && onSelectId(incidents[currentIdx + 1].incident_id)}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[#E4E4E7] bg-[#FFFFFF] px-2 py-1 font-medium text-[#18181B] hover:bg-[#F7F7F5] disabled:opacity-40"
            >
              <span>Older</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
