import { useEffect, useState } from 'react';
import { Radar, Sparkles } from 'lucide-react';
import type { EditorMode, StudioProject, StudioStep } from '../../studio/types.ts';
import { formatTimecode } from '../../studio/validators.ts';

interface StepRadarPanelProps {
  project: StudioProject;
  editorMode: EditorMode;
  syncedRadarUrl?: string;
  busyAction: string | null;
  onRunRadar: (url: string) => Promise<void>;
  onGenerateConceptPipeline: (advanceToStep2?: boolean) => Promise<void>;
  onUpdateProject: (patch: Partial<StudioProject>) => void;
  onStepChange: (step: StudioStep) => void;
}

export function StepRadarPanel({
  project,
  editorMode,
  syncedRadarUrl,
  busyAction,
  onRunRadar,
  onGenerateConceptPipeline,
  onUpdateProject,
  onStepChange,
}: StepRadarPanelProps) {
  const [radarUrlInput, setRadarUrlInput] = useState(
    syncedRadarUrl || project.radar?.url || 'https://www.youtube.com/watch?v=demo_retention_24m'
  );

  useEffect(() => {
    if (syncedRadarUrl) {
      setRadarUrlInput(syncedRadarUrl);
    }
  }, [syncedRadarUrl]);

  useEffect(() => {
    if (project.radar?.url) {
      setRadarUrlInput(project.radar.url);
    }
  }, [project.radar?.url]);

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="vf-radar-url" className="block text-vf-xs font-semibold text-vf-text mb-1">
          Link de video o canal (YouTube, TikTok, Instagram)
        </label>
        <div className="flex gap-1.5">
          <input
            id="vf-radar-url"
            type="url"
            value={radarUrlInput}
            onChange={(e) => setRadarUrlInput(e.target.value)}
            placeholder="https://www.youtube.com/watch?v=..."
            className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent"
          />
          <button
            type="button"
            disabled={busyAction === 'radar'}
            onClick={() => onRunRadar(radarUrlInput)}
            className="h-8 px-3 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Radar className="w-3.5 h-3.5" />
            {busyAction === 'radar' ? 'Escaneando...' : 'Analizar'}
          </button>
        </div>
        <p className="text-vf-xs text-vf-muted mt-1.5">
          M1 analiza videos de cualquier duración sin recortarlos y extrae su ADN viral para el Paso 2.
        </p>
      </div>

      {project.radar && (
        <div className="border-t border-white/[0.08] pt-3 space-y-2.5">
          <div className="min-w-0">
            <p className="text-vf-sm font-semibold text-white leading-snug">
              {project.radar.title}
            </p>
            <p className="text-vf-xs text-vf-muted mt-0.5">
              {project.radar.author} · Duración fuente:{' '}
              <span className="font-mono text-vf-accent tabular-nums">
                {formatTimecode(project.radar.sourceDurationSec)}
              </span>
            </p>
          </div>

          <div className="p-2.5 rounded-md bg-vf-card border border-white/[0.08] space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
              <p className="text-vf-2xs font-mono uppercase tracking-wider text-vf-muted shrink-0">
                ADN Viral extraído
              </p>
              {project.radar.viralSkeleton?.formatName && (
                <span className="font-mono text-vf-2xs text-vf-accent truncate">
                  {project.radar.viralSkeleton.formatName}
                </span>
              )}
            </div>
            <p className="text-vf-sm text-vf-text">{project.radar.hookFormula}</p>
            <p className="text-vf-xs text-vf-muted">
              Ritmo sugerido: corte cada{' '}
              <span className="font-mono text-white">{project.radar.avgCutSec}s</span>
            </p>
            {editorMode === 'pro' && project.radar.viralSkeleton?.reusableFormula && (
              <p className="text-vf-xs text-vf-subtle pt-1 border-t border-white/[0.06]">
                Fórmula: {project.radar.viralSkeleton.reusableFormula}
              </p>
            )}
          </div>

          <button
            type="button"
            disabled={busyAction === 'script'}
            onClick={() => onGenerateConceptPipeline(true)}
            className="w-full h-8 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {busyAction === 'script'
              ? 'Generando concepto y escenas...'
              : 'Crear concepto + guion con este ADN (M1 → M2)'}
          </button>

          {editorMode === 'pro' &&
            project.radar.viralSkeleton &&
            project.radar.viralSkeleton.retentionBeats.length > 0 && (
              <div className="space-y-1">
                <p className="text-vf-xs font-semibold text-vf-subtle">Mapa de retención</p>
                {project.radar.viralSkeleton.retentionBeats.map((b, idx) => (
                  <div
                    key={idx}
                    className="px-2 py-1.5 rounded bg-vf-panel border border-white/[0.06] text-vf-xs"
                  >
                    <span className="font-mono text-vf-accent mr-1.5">{b.timeRange}</span>
                    <span className="font-semibold text-vf-text">{b.phase}:</span>{' '}
                    <span className="text-vf-muted">{b.editorDirection}</span>
                  </div>
                ))}
              </div>
            )}

          <div className="space-y-1.5">
            <p className="text-vf-xs font-semibold text-vf-subtle">Ángulos listos para guion</p>
            {project.radar.suggestedAngles.map((angle, i) => (
              <button
                key={i}
                type="button"
                onClick={() => {
                  onUpdateProject({ aiInstruction: angle });
                  onStepChange(2);
                }}
                className="w-full text-left px-2.5 py-2 rounded-md bg-vf-card hover:bg-vf-raised border border-white/[0.08] text-vf-sm text-vf-text transition-colors cursor-pointer"
              >
                {angle}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
