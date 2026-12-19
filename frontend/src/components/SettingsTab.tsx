import { Cpu, Sliders } from 'lucide-react';
import type { AudioMode, HealthResponse } from '../types/api';

export interface PipelineRuntimeSettings {
  audioMode: AudioMode;
  previewMaxFps: number;
  previewMaxWidth: number;
}

interface SettingsTabProps {
  settings: PipelineRuntimeSettings;
  onChangeSettings: (next: PipelineRuntimeSettings) => void;
  health: HealthResponse | null;
  healthError: string | null;
}

const WIDTH_OPTIONS = [320, 360, 480] as const;

export function SettingsTab({
  settings,
  onChangeSettings,
  health,
  healthError,
}: SettingsTabProps) {
  const isCuda = health?.execution_provider === 'CUDAExecutionProvider';
  const modelName = health?.model_path
    ? health.model_path.split(/[\\/]/).pop() ?? health.model_path
    : 'Not loaded';

  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
      {/* Pipeline Parameters */}
      <section className="es-card p-5">
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-[#F26522]" strokeWidth={2.2} />
            <h2 className="text-[15px] font-bold text-[#14223B]">Pipeline</h2>
          </div>
          <span className="text-[11.5px] text-[#7C8BA1]">Applies on restart</span>
        </div>

        <div className="space-y-5">
          {/* Audio Mode */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EEF2F7] pb-4">
            <span className="text-[13px] font-semibold text-[#14223B]">Audio Detector</span>
            <div className="inline-flex rounded-[10px] border border-[#E6EAF2] bg-[#F4F7FC] p-1">
              {(
                [
                  { id: 'dsp', label: 'DSP' },
                  { id: 'autoencoder', label: 'Autoencoder' },
                ] as { id: AudioMode; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeSettings({ ...settings, audioMode: opt.id })}
                  className={`rounded-[7px] px-3 py-1.5 text-[12px] font-semibold transition-colors ${
                    settings.audioMode === opt.id
                      ? 'bg-[#14223B] text-white'
                      : 'text-[#5A6A85] hover:text-[#14223B]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Preview Max FPS */}
          <div className="space-y-2 border-b border-[#EEF2F7] pb-4">
            <div className="flex items-center justify-between text-[13px]">
              <label htmlFor="settings-preview-fps" className="font-semibold text-[#14223B]">
                Preview FPS
              </label>
              <span className="font-mono-num font-bold text-[#F26522]">
                {settings.previewMaxFps.toFixed(0)} FPS
              </span>
            </div>
            <input
              id="settings-preview-fps"
              type="range"
              min={1}
              max={5}
              step={1}
              value={settings.previewMaxFps}
              onChange={(e) =>
                onChangeSettings({ ...settings, previewMaxFps: Number(e.target.value) })
              }
              className="w-full"
            />
            <div className="flex justify-between font-mono-num text-[11px] text-[#7C8BA1]">
              <span>1</span>
              <span>3</span>
              <span>5 FPS</span>
            </div>
          </div>

          {/* Preview Width */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[13px] font-semibold text-[#14223B]">Preview Width</span>
            <div className="inline-flex rounded-[10px] border border-[#E6EAF2] bg-[#F4F7FC] p-1">
              {WIDTH_OPTIONS.map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => onChangeSettings({ ...settings, previewMaxWidth: w })}
                  className={`rounded-[7px] px-3 py-1 font-mono-num text-[12px] font-semibold transition-colors ${
                    settings.previewMaxWidth === w
                      ? 'bg-[#14223B] text-white'
                      : 'text-[#5A6A85] hover:text-[#14223B]'
                  }`}
                >
                  {w}px
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Live Hardware & Execution Provider Status */}
      <section className="es-card p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-[#2563EB]" strokeWidth={2.2} />
            <h2 className="text-[15px] font-bold text-[#14223B]">Runtime</h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold ${
              healthError
                ? 'bg-[#FFF1E6] text-[#EA580C]'
                : isCuda
                  ? 'bg-[#DCFCE7] text-[#15803D]'
                  : 'bg-[#EEF2F7] text-[#475569]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                healthError ? 'bg-[#F26522]' : isCuda ? 'bg-[#16A34A]' : 'bg-[#64748B]'
              }`}
            />
            {healthError ? 'Offline' : isCuda ? 'CUDA' : 'CPU'}
          </span>
        </div>

        {health ? (
          <dl className="divide-y divide-[#EEF2F7] text-[13px]">
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-[#64748B]">Device</dt>
              <dd className="font-semibold text-[#14223B]">{health.device_name}</dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-[#64748B]">Provider</dt>
              <dd className="font-mono-num text-[12.5px] font-semibold text-[#14223B]">
                {health.execution_provider.replace('ExecutionProvider', '')}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="shrink-0 text-[#64748B]">Model</dt>
              <dd
                className="truncate font-mono-num text-[12px] text-[#334155]"
                title={health.model_path ?? 'Not loaded'}
              >
                {modelName}
              </dd>
            </div>
            <div className="flex items-start justify-between gap-4 py-2.5">
              <dt className="shrink-0 text-[#64748B]">Available</dt>
              <dd className="flex flex-wrap justify-end gap-1.5">
                {health.available_providers.map((p) => (
                  <span
                    key={p}
                    className="rounded-md border border-[#E6EAF2] bg-[#F8FAFD] px-2 py-0.5 font-mono-num text-[11px] font-medium text-[#4E5D78]"
                  >
                    {p.replace('ExecutionProvider', '')}
                  </span>
                ))}
              </dd>
            </div>
          </dl>
        ) : (
          <div className="rounded-[12px] border border-dashed border-[#E2E8F0] bg-[#FAFBFD] p-6 text-center text-[13px] text-[#64748B]">
            {healthError ?? 'Connecting…'}
          </div>
        )}
      </section>
    </div>
  );
}
