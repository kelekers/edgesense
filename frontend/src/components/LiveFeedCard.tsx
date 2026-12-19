import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  EyeOff,
  Maximize2,
  RotateCcw,
  Waves,
  X,
} from 'lucide-react';
import type { ActionCode, FaultType, PreviewFrameMessage, StreamLiveState } from '../types/api';

interface LiveFeedCardProps {
  isRunning: boolean;
  isAlert: boolean;
  activeAdvisoryAction: ActionCode;
  elapsedSec: number;
  displayedStreamCount: number;
  activeStreamIds: string[];
  previews: Record<string, PreviewFrameMessage>;
  streamById: Record<string, StreamLiveState>;
  onInjectFault: (streamId: string, faultType: FaultType) => void;
}

const ZONE_LABELS: Record<string, string> = {
  cam_01: 'Zone A',
  cam_02: 'Zone B',
  cam_03: 'Zone C',
  cam_04: 'Zone D',
};

function formatZoneName(streamId: string, explicitZone?: string): string {
  return explicitZone || ZONE_LABELS[streamId] || 'Zone A';
}

function formatElapsedClock(elapsedSec: number): string {
  const total = Math.max(0, Math.floor(elapsedSec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

export function LiveFeedCard({
  isRunning,
  isAlert,
  activeAdvisoryAction,
  elapsedSec,
  displayedStreamCount,
  activeStreamIds,
  previews,
  streamById,
  onInjectFault,
}: LiveFeedCardProps) {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  const cam1State = streamById.cam_01;
  const cam1Alert = cam1State?.fusion_state === 'ALERT';
  const cam1VisTrust = cam1State?.sensor_trust?.vision ?? 0.98;
  const cam1AudTrust = cam1State?.sensor_trust?.audio ?? 0.96;
  const cam1Occluded =
    isRunning &&
    (cam1VisTrust < 0.3 || (cam1State?.triggers.includes('sensor_fault_vision_occlusion') ?? false));
  const recLabel = formatElapsedClock(elapsedSec);

  const renderViewport = (isLightbox: boolean) => {
    if (!isRunning) {
      return (
        <div
          className={`flex flex-col items-center justify-center rounded-[14px] border border-dashed border-[#CFD8E6] bg-[#F4F7FC] px-6 text-center ${
            isLightbox ? 'min-h-[520px]' : 'h-[330px] sm:h-[364px]'
          }`}
        >
          <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-2xl border border-[#E2E8F0] bg-white text-[#4E5D78] shadow-xs">
            <Camera className="h-5 w-5" />
          </div>
          <p className="text-[14px] font-bold text-[#14223B]">Standby</p>
          <p className="mt-1 text-[12px] text-[#64748B]">Press Start Monitor to begin</p>
        </div>
      );
    }

    if (displayedStreamCount === 1) {
      return (
        <div
          className={`relative overflow-hidden rounded-[14px] border border-[#DCE3EF] bg-[#EEF2F7] ${
            isLightbox ? 'flex max-h-[74vh] items-center justify-center' : 'h-[330px] sm:h-[364px]'
          }`}
        >
          {previews.cam_01 ? (
            <img
              src={`data:image/jpeg;base64,${previews.cam_01.jpeg_b64}`}
              alt="Zone A live feed"
              className={`block h-full w-full ${
                isLightbox ? 'max-h-[74vh] object-contain' : 'object-contain'
              }`}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[12.5px] font-medium text-[#64748B]">
              Connecting Zone A…
            </div>
          )}
        </div>
      );
    }

    // Multi-camera (2-4 streams) crisp 2-column grid (zero overlay on frame text)
    return (
      <div className="rounded-[14px] border border-[#DCE3EF] bg-[#EEF2F7] p-2.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {activeStreamIds.map((camId) => {
            const frame = previews[camId];
            const st = streamById[camId];
            const camAlert = st?.fusion_state === 'ALERT';
            const visTrust = st?.sensor_trust?.vision ?? 0.98;
            const audTrust = st?.sensor_trust?.audio ?? 0.96;
            const camOccluded =
              visTrust < 0.3 || (st?.triggers.includes('sensor_fault_vision_occlusion') ?? false);
            const zone = formatZoneName(camId, st?.zone_name);
            return (
              <div
                key={camId}
                className={`overflow-hidden rounded-[12px] border bg-white transition-colors ${
                  camAlert
                    ? 'border-[#F26522] shadow-[0_0_0_1px_rgba(242,101,34,0.25)]'
                    : 'border-[#DFE5F0]'
                }`}
              >
                <div className="relative aspect-[4/3] bg-[#F2F4F7]">
                  {frame ? (
                    <img
                      src={`data:image/jpeg;base64,${frame.jpeg_b64}`}
                      alt={`${zone} live feed`}
                      className="block h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-[12px] text-[#64748B]">
                      Connecting {zone}…
                    </div>
                  )}
                </div>
                <div className="space-y-1.5 border-t border-[#EEF2F7] bg-[#FAFBFD] px-2.5 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          camAlert ? 'bg-[#F26522]' : 'bg-[#16A34A]'
                        }`}
                      />
                      <span className="font-semibold text-[#14223B]">{zone}</span>
                      <span className="font-mono-num text-[#64748B]">
                        {(st?.target_vision_fps ?? 3).toFixed(0)} FPS
                      </span>
                    </div>
                    <div className="flex items-center gap-1 font-mono-num text-[10.5px] text-[#5A6A85]">
                      <span>Trust:</span>
                      <span
                        className={
                          camOccluded
                            ? 'rounded bg-[#FEF3C7] px-1 py-0.2 font-semibold text-[#92400E]'
                            : 'font-semibold text-[#14223B]'
                        }
                      >
                        Vis {Math.round(visTrust * 100)}%{camOccluded ? ' (Occluded)' : ''}
                      </span>
                      <span className="text-[#94A3B8]">·</span>
                      <span className="font-semibold text-[#14223B]">
                        Aud {Math.round(audTrust * 100)}%
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => onInjectFault(camId, 'visual_obstacle')}
                      className="rounded-md border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4E5D78] hover:border-[#F26522] hover:text-[#F26522]"
                    >
                      Obstacle
                    </button>
                    <button
                      type="button"
                      onClick={() => onInjectFault(camId, 'motor_vibration')}
                      className="rounded-md border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4E5D78] hover:border-[#F26522] hover:text-[#F26522]"
                    >
                      Vibration
                    </button>
                    <button
                      type="button"
                      onClick={() => onInjectFault(camId, 'occlusion')}
                      className="rounded-md border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4E5D78] hover:border-[#B45309] hover:text-[#B45309]"
                    >
                      Occlusion
                    </button>
                    <button
                      type="button"
                      disabled={!camAlert && !camOccluded}
                      onClick={() => onInjectFault(camId, 'clear')}
                      className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        camAlert || camOccluded
                          ? 'border-[#16A34A]/40 bg-[#ECFDF5] text-[#15803D] hover:bg-[#DCFCE7]'
                          : 'border-[#E2E8F0] bg-white text-[#94A3B8]'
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
      </div>
    );
  };

  return (
    <>
      <section className="es-card flex flex-col overflow-hidden">
        {/* Card Header */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                isRunning ? 'bg-[#F26522]' : 'bg-[#94A3B8]'
              }`}
            />
            <h2 className="text-[14.5px] font-bold tracking-[-0.01em] text-[#14223B]">
              Live Feed
            </h2>
            <span
              className="rounded-full border border-[#E2E8F0] bg-[#F8FAFD] px-2.5 py-0.5 text-[10.5px] font-semibold text-[#5A6A85]"
              title="Aligned with EU Machinery Regulation 2023/1230: read-only advisory output with no direct Safety PLC actuation"
            >
              Read-Only · Zero-Tap (No PLC Link)
            </span>
            {isRunning && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#14223B] px-2.5 py-0.5 font-mono-num text-[10.5px] font-semibold text-white">
                <span className="h-1.5 w-1.5 rounded-full bg-[#EF4444]" />
                REC {recLabel}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isRunning ? (
              isAlert ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FED7AA] bg-[#FFF3EB] px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#EA580C]">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {activeAdvisoryAction === 'REDUCE_SPEED'
                      ? 'ADVISORY: REDUCE_SPEED'
                      : 'ADVISORY: HOLD_TRAJECTORY (Read-Only)'}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#BBF7D0] bg-[#ECFDF5] px-2.5 py-0.5 text-[11.5px] font-semibold text-[#15803D]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Normal</span>
                </span>
              )
            ) : (
              <span className="rounded-full border border-[#E2E8F0] bg-[#F4F7FC] px-2.5 py-0.5 text-[11.5px] font-semibold text-[#64748B]">
                Standby
              </span>
            )}

            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-label="Expand live feed"
              title="Expand"
              className="rounded-lg p-1.5 text-[#64748B] transition-colors hover:bg-[#F1F5FA] hover:text-[#14223B]"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Video Frame */}
        <div className="flex flex-1 flex-col px-3.5 pb-3.5">{renderViewport(false)}</div>

        {/* Compact Fault Trigger Bar (1-camera mode; multi-cam controls live on each tile) */}
        {displayedStreamCount === 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EEF2F7] bg-[#FAFBFD] px-4 py-2.5 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[#14223B]">Zone A</span>
              {isRunning && (
                <>
                  <span className="rounded-md bg-[#EEF2F7] px-2 py-0.5 font-mono-num text-[11px] font-semibold text-[#4E5D78]">
                    {(streamById.cam_01?.target_vision_fps ?? 3).toFixed(0)} FPS
                  </span>
                  <span className="flex items-center gap-1 font-mono-num text-[11px] text-[#5A6A85]">
                    <span>Trust:</span>
                    <span
                      className={
                        cam1Occluded
                          ? 'rounded-md border border-[#FDE68A] bg-[#FEF3C7] px-1.5 py-0.5 font-semibold text-[#92400E]'
                          : 'font-semibold text-[#14223B]'
                      }
                    >
                      Vis {Math.round(cam1VisTrust * 100)}%{cam1Occluded ? ' (Occluded)' : ''}
                    </span>
                    <span className="text-[#94A3B8]">·</span>
                    <span className="font-semibold text-[#14223B]">
                      Aud {Math.round(cam1AudTrust * 100)}%
                    </span>
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!isRunning}
                onClick={() => onInjectFault('cam_01', 'visual_obstacle')}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#334155] transition-colors hover:border-[#F26522] hover:text-[#F26522] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <AlertTriangle className="h-3 w-3" />
                <span>Obstacle</span>
              </button>
              <button
                type="button"
                disabled={!isRunning}
                onClick={() => onInjectFault('cam_01', 'motor_vibration')}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#334155] transition-colors hover:border-[#F26522] hover:text-[#F26522] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Waves className="h-3 w-3" />
                <span>Vibration</span>
              </button>
              <button
                type="button"
                disabled={!isRunning}
                onClick={() => onInjectFault('cam_01', 'occlusion')}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#334155] transition-colors hover:border-[#B45309] hover:text-[#B45309] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <EyeOff className="h-3 w-3" />
                <span>Occlusion</span>
              </button>
              <button
                type="button"
                disabled={!isRunning || (!cam1Alert && !cam1Occluded)}
                onClick={() => onInjectFault('cam_01', 'clear')}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  cam1Alert || cam1Occluded
                    ? 'border-[#16A34A]/45 bg-[#ECFDF5] text-[#15803D] hover:bg-[#DCFCE7]'
                    : 'border-[#E2E8F0] bg-white text-[#94A3B8]'
                }`}
              >
                <RotateCcw className="h-3 w-3" />
                <span>Clear</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Lightbox Expanded View */}
      {expanded && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#14223B]/55 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Expanded Live Feed"
          onClick={() => setExpanded(false)}
        >
          <div
            className="w-full max-w-[920px] overflow-hidden rounded-[20px] border border-[#E6EAF2] bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#EEF2F7] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-[#F26522]" />
                <h3 className="text-[15px] font-bold text-[#14223B]">
                  Live Feed · {displayedStreamCount}{' '}
                  {displayedStreamCount === 1 ? 'Active Camera' : 'Active Cameras'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="Close fullscreen view"
                className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFD] p-1.5 text-[#4E5D78] hover:text-[#14223B]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4">{renderViewport(true)}</div>
          </div>
        </div>
      )}
    </>
  );
}
