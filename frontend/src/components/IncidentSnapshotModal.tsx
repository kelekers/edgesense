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
      return 'ADVISORY: HOLD_TRAJECTORY (Read-Only)';
    case 'REDUCE_SPEED':
      return 'ADVISORY: REDUCE_SPEED';
    default:
      return 'ADVISORY: CONTINUE';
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
    case 'sensor_fault_vision_occlusion':
      return 'Camera lens occlusion';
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
    return `Foreign Object in ${incident.zone_name}`;
  }
  if (incident.cause === 'motor_vibration') {
    return `Abnormal Motor Vibration in ${incident.zone_name}`;
  }
  if (incident.cause === 'vision_occlusion') {
    return `Vision Occlusion in ${incident.zone_name}`;
  }
  return `Advisory Hold in ${incident.zone_name}`;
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#14223B]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Incident snapshot for ${incident.zone_name}`}
      onClick={() => onSelectId(null)}
    >
      <div
        className="w-full max-w-[620px] overflow-hidden rounded-[20px] border border-[#E6EAF2] bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#EEF2F7] px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-[#F26522]" />
              <h3 className="text-[15.5px] font-bold text-[#14223B]">
                {formatCauseTitle(incident)}
              </h3>
            </div>
            <p className="mt-0.5 font-mono-num text-[12px] text-[#64748B]">
              {formatClock(incident.timestamp_ns)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onSelectId(null)}
            aria-label="Close snapshot viewer"
            className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFD] p-1.5 text-[#5A6A85] hover:text-[#14223B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Captured Real Keyframe JPEG */}
        <div className="bg-[#F4F6FB] p-4">
          <div className="mx-auto max-w-[460px] overflow-hidden rounded-[14px] border border-[#DCE3EF] bg-white">
            <img
              src={getIncidentSnapshotUrl(incident.incident_id)}
              alt={`Captured alert frame for ${incident.zone_name}`}
              className="block aspect-square w-full object-contain"
            />
          </div>
        </div>

        {/* Evidence Accounting Strip */}
        <div className="grid grid-cols-1 gap-3 border-t border-[#EEF2F7] px-5 py-3.5 text-[12px] sm:grid-cols-3">
          <div>
            <div className="text-[11px] font-semibold text-[#7C8BA1]">Action</div>
            <div className="mt-0.5 font-bold text-[#F26522]">
              {formatActionLabel(incident.recommended_action_code)}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-[#7C8BA1]">Payload</div>
            <div className="mt-0.5 font-mono-num font-bold text-[#16A34A]">
              {incident.payload_bytes} B + {keyframeKB} KB
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-[#7C8BA1]">Triggers</div>
            <div className="mt-0.5 font-semibold text-[#14223B]">
              {incident.triggers.length > 0
                ? incident.triggers.map(formatTriggerLabel).join(', ')
                : 'Advisory hold'}
            </div>
          </div>
        </div>

        {/* Navigation Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-[#EEF2F7] bg-[#F8FAFD] px-5 py-3 text-[12px]">
          <span className="font-mono-num text-[#64748B]">
            {currentIdx + 1} / {incidents.length}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!hasPrev}
              onClick={() => hasPrev && onSelectId(incidents[currentIdx - 1].incident_id)}
              className="inline-flex items-center gap-1 rounded-[9px] border border-[#E2E8F0] bg-white px-2.5 py-1 font-semibold text-[#14223B] hover:bg-[#F4F7FC] disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Newer</span>
            </button>
            <button
              type="button"
              disabled={!hasNext}
              onClick={() => hasNext && onSelectId(incidents[currentIdx + 1].incident_id)}
              className="inline-flex items-center gap-1 rounded-[9px] border border-[#E2E8F0] bg-white px-2.5 py-1 font-semibold text-[#14223B] hover:bg-[#F4F7FC] disabled:opacity-40"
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
