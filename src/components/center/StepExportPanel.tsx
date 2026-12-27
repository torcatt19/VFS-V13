import { AlertTriangle, CheckCircle2, Cloud, Cpu, Download, Sparkles } from 'lucide-react';
import { estimateClientActionCost, formatUsd } from '../../studio/costEstimator.ts';
import type {
  EngineStatusMap,
  RenderMode,
  StudioProject,
  ValidationResult,
} from '../../studio/types.ts';
import { formatTimecode } from '../../studio/validators.ts';

interface StepExportPanelProps {
  project: StudioProject;
  validation: ValidationResult;
  engineStatus: EngineStatusMap;
  hasRealVoice: boolean;
  exportProgress: {
    active: boolean;
    jobId?: string;
    percent: number;
    statusText: string;
    downloadUrl?: string;
    error?: string;
  };
  onUpdateProject: (patch: Partial<StudioProject>) => void;
  onStartExport: () => Promise<void>;
  onCancelExport?: (jobId: string) => Promise<void>;
}

export function StepExportPanel({
  project,
  validation,
  engineStatus,
  hasRealVoice,
  exportProgress,
  onUpdateProject,
  onStartExport,
  onCancelExport,
}: StepExportPanelProps) {
  const sfxCount = project.audio.autoSfxOnCuts
    ? project.scenes.filter((s) => Boolean(s.sfxTag && s.sfxTag !== 'none')).length
    : 0;

  const costEstimate = estimateClientActionCost({
    action: 'composition_export',
    durationSec: validation.totalDurationSec,
    renderMode: project.renderMode,
    cloudReady: engineStatus.m4.cloudReady,
  });

  return (
    <div className="space-y-3.5">
      {/* Pre-flight Safety Checklist */}
      <div className="space-y-1.5">
        <p className="text-vf-xs font-semibold text-vf-text">
          Verificación antes de renderizar
        </p>
        {validation.ok ? (
          <div className="p-2.5 rounded-md bg-vf-ok/10 border border-vf-ok/30 text-vf-sm text-vf-ok flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-vf-ok" />
            <div>
              <p className="font-semibold">Proyecto validado para exportar</p>
              <p className="text-vf-xs text-vf-ok/80 mt-0.5">
                {project.scenes.length} escenas ·{' '}
                <span className="font-mono">{formatTimecode(validation.totalDurationSec)}</span>{' '}
                (límite 05:00) · Voz: {hasRealVoice ? 'sí' : 'opcional'} · SFX: {sfxCount}
              </p>
            </div>
          </div>
        ) : (
          <div role="alert" className="space-y-1.5">
            {validation.issues.map((issue) => (
              <div
                key={issue.code + issue.field}
                className="p-2 rounded-md bg-vf-danger/15 border border-vf-danger/40 text-vf-xs text-vf-danger flex items-start gap-1.5"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-vf-danger" />
                <span>{issue.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Dual Render Engine Mode */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <p className="text-vf-xs font-semibold text-vf-text">Motor de composición MP4 (M4)</p>
          <span
            className={`font-mono text-vf-2xs font-semibold ${
              costEstimate.isPaid ? 'text-vf-warn' : 'text-vf-ok'
            }`}
          >
            {costEstimate.isPaid ? formatUsd(costEstimate.estimatedUsd) : 'Gratis · $0.00'}
          </span>
        </div>

        <div className="space-y-1.5">
          {(
            [
              {
                id: 'auto',
                title: 'Automático inteligente',
                desc: 'Usa Nube (Shotstack/Cloudinary) si está activa; si no, FFmpeg Local gratis.',
                icon: Sparkles,
              },
              {
                id: 'cloud',
                title: 'Nube · Shotstack / Cloudinary',
                desc: engineStatus.m4.cloudReady
                  ? 'Configurado y listo en tu Gateway (requiere confirmación de costo USD)'
                  : 'Requiere llaves Shotstack/Cloudinary en tu .env',
                icon: Cloud,
              },
              {
                id: 'ffmpeg_local',
                title: 'Gratis Local · FFmpeg',
                desc: 'Render MP4 directo en tu PC con voz, subtítulos y mezcla de SFX ($0.00).',
                icon: Cpu,
              },
            ] as Array<{ id: RenderMode; title: string; desc: string; icon: typeof Cloud }>
          ).map((mode) => {
            const Icon = mode.icon;
            const unavailable = mode.id === 'cloud' && !engineStatus.m4.cloudReady;
            const active = project.renderMode === mode.id && !unavailable;
            return (
              <button
                key={mode.id}
                type="button"
                disabled={unavailable}
                title={unavailable ? 'No configurado: se exporta gratis con FFmpeg local' : undefined}
                onClick={() => onUpdateProject({ renderMode: mode.id })}
                className={`w-full p-2.5 rounded-md border text-left flex items-start gap-2.5 transition-colors ${unavailable ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${
                  active
                    ? 'border-vf-accent bg-vf-accent/10'
                    : 'border-white/[0.08] bg-vf-card hover:border-white/20'
                }`}
              >
                <Icon
                  className={`w-4 h-4 mt-0.5 shrink-0 ${active ? 'text-vf-accent' : 'text-vf-muted'}`}
                />
                <div>
                  <p className="text-vf-sm font-semibold text-white">{mode.title}</p>
                  <p className="text-vf-xs text-vf-muted leading-snug mt-0.5">{mode.desc}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Export CTA + Real Progress */}
      <div className="pt-1 space-y-2">
        <button
          type="button"
          disabled={!validation.ok || exportProgress.active}
          onClick={onStartExport}
          className="w-full h-9 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:bg-white/10 disabled:text-vf-faint text-vf-on-accent text-vf-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          <Download className="w-4 h-4" />
          {exportProgress.active
            ? `Renderizando... ${exportProgress.percent}%`
            : costEstimate.isPaid
              ? `Exportar MP4 Nube (${formatUsd(costEstimate.estimatedUsd)})`
              : 'Exportar video MP4 gratis (máx. 05:00)'}
        </button>

        {(exportProgress.active || exportProgress.statusText) && (
          <div className="p-2.5 rounded-md bg-vf-card border border-white/[0.08] space-y-1.5">
            <div className="flex items-center justify-between text-vf-xs gap-2">
              <span className="text-vf-text truncate">{exportProgress.statusText}</span>
              <span className="font-mono text-vf-accent tabular-nums shrink-0">
                {exportProgress.percent}%
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-vf-accent transition-all duration-300"
                style={{ width: `${exportProgress.percent}%` }}
              />
            </div>
            {exportProgress.active && exportProgress.jobId && onCancelExport && (
              <button
                type="button"
                onClick={() => void onCancelExport(exportProgress.jobId!)}
                className="text-vf-xs text-vf-danger hover:underline cursor-pointer"
              >
                Cancelar exportación
              </button>
            )}
            {exportProgress.downloadUrl && (
              <a
                href={exportProgress.downloadUrl}
                download
                className="inline-flex items-center gap-1 text-vf-xs font-semibold text-vf-ok hover:underline pt-1"
              >
                <Download className="w-3.5 h-3.5" />
                Descargar MP4 renderizado
              </a>
            )}
            {exportProgress.error && (
              <p className="text-vf-xs text-vf-danger">{exportProgress.error}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
