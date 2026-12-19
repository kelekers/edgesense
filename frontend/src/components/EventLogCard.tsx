import { useEffect, useState } from 'react';
import { ArrowRight, FileText, Image as ImageIcon, X } from 'lucide-react';
import type { IncidentRecord } from '../types/api';

export interface WorkcellLogEntry {
  id: string;
  streamId: string;
  timeStr: string;
  severity: 'alert' | 'info' | 'normal';
  message: string;
  incident?: IncidentRecord;
}

interface EventLogCardProps {
  entries: WorkcellLogEntry[];
  onSelectIncident: (incidentId: string) => void;
}

export function EventLogCard({ entries, onSelectIncident }: EventLogCardProps) {
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen]);

  const renderTimelineRows = (rows: WorkcellLogEntry[], compact: boolean) => {
    if (rows.length === 0) {
      return (
        <div className="flex h-[140px] items-center justify-center rounded-[12px] border border-dashed border-[#E2E8F0] bg-[#FAFBFD] px-4 text-center text-[12px] text-[#7C8BA1]">
          No events yet
        </div>
      );
    }

    return (
      <div className="relative">
        {/* Vertical timeline rail */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-4 bottom-4 left-[11px] w-px bg-[#E5EAF2]"
        />
        <div className="space-y-1">
          {rows.map((entry) => {
            const isAlert = entry.severity === 'alert';
            const dotClass = isAlert
              ? 'bg-[#F26522]'
              : entry.severity === 'normal'
                ? 'bg-[#22C55E]'
                : 'bg-[#64748B]';
            const badgeClass = isAlert
              ? 'bg-[#FFEFE2] text-[#EA580C]'
              : 'bg-[#EDF2FA] text-[#475569]';
            const badgeLabel = isAlert ? 'Alert' : 'Info';

            const inner = (
              <>
                <span
                  className={`relative z-10 h-2.5 w-2.5 shrink-0 rounded-full ring-4 ring-white ${dotClass}`}
                />
                <span className="w-[62px] shrink-0 font-mono-num text-[11.5px] font-medium text-[#64748B]">
                  {entry.timeStr}
                </span>
                <span
                  className={`min-w-0 flex-1 text-[12.5px] font-medium text-[#1E293B] ${
                    compact ? 'truncate' : ''
                  }`}
                  title={entry.message}
                >
                  {entry.message}
                </span>
                {entry.incident && (
                  <ImageIcon
                    className="h-3.5 w-3.5 shrink-0 text-[#F26522]"
                    aria-label="Snapshot attached"
                  />
                )}
                <span
                  className={`shrink-0 rounded-[7px] px-2.5 py-0.5 text-[11px] font-semibold ${badgeClass}`}
                >
                  {badgeLabel}
                </span>
              </>
            );

            if (entry.incident) {
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    setModalOpen(false);
                    onSelectIncident(entry.incident!.incident_id);
                  }}
                  className="flex w-full items-center gap-3 rounded-[10px] px-1.5 py-2.5 text-left transition-colors hover:bg-[#FFF8F3]"
                >
                  {inner}
                </button>
              );
            }

            return (
              <div
                key={entry.id}
                className="flex items-center gap-3 rounded-[10px] px-1.5 py-2.5"
              >
                {inner}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <>
      <section className="es-card flex h-full flex-col p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="h-[16px] w-[16px] text-[#14223B]" strokeWidth={2.2} />
            <h2 className="text-[14.5px] font-bold tracking-[-0.01em] text-[#14223B]">
              Event Log
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            disabled={entries.length === 0}
            className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#5A6A85] transition-colors hover:text-[#14223B] disabled:opacity-45"
          >
            <span>View All</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-[252px] flex-1 overflow-y-auto pr-1">
          {renderTimelineRows(entries.slice(0, 7), true)}
        </div>
      </section>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#14223B]/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Full Event Log"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-[640px] overflow-hidden rounded-[20px] border border-[#E6EAF2] bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#EEF2F7] px-5 py-4">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#14223B]" />
                <h3 className="text-[15px] font-bold text-[#14223B]">
                  Event Log ({entries.length})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close full event log"
                className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFD] p-1.5 text-[#4E5D78] hover:text-[#14223B]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[68vh] overflow-y-auto p-5">
              {renderTimelineRows(entries, false)}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
