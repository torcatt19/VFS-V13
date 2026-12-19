import { Clapperboard, Sparkles } from 'lucide-react';
import type { EditorMode, EngineStatusMap, StudioProject, StudioScene } from '../../studio/types.ts';
import { formatTimecode } from '../../studio/validators.ts';
import { RadarV9FormulaBadge } from './RadarV9LibraryPanel.tsx';

interface StepScriptPanelProps {
  project: StudioProject;
  editorMode: EditorMode;
  activeScene: StudioScene | null;
  engineStatus?: EngineStatusMap;
  busyAction: string | null;
  onUpdateProject: (patch: Partial<StudioProject>) => void;
  onUpdateScene: (sceneId: string, patch: Partial<StudioScene>) => void;
  onSelectScene: (sceneId: string) => void;
  onGenerateConceptPipeline: (advanceToStep2?: boolean) => Promise<void>;
  onProduceAutoVideo?: () => Promise<void>;
}

export function StepScriptPanel({
  project,
  editorMode,
  activeScene,
  engineStatus,
  busyAction,
  onUpdateProject,
  onUpdateScene,
  onSelectScene,
  onGenerateConceptPipeline,
  onProduceAutoVideo,
}: StepScriptPanelProps) {
  const m2Providers = engineStatus?.m2.activeProviders || [];

  return (
    <div className="space-y-3">
      <RadarV9FormulaBadge />
      {project.radar?.viralSkeleton && (
        <div className="px-2.5 py-2 rounded-md bg-vf-card border border-vf-accent/25 text-vf-xs text-vf-subtle">
          <span className="font-mono text-vf-accent font-semibold">ADN conectado:</span>{' '}
          {project.radar.viralSkeleton.formatName} (cortes ~{project.radar.avgCutSec}s)
        </div>
      )}

      <div>
        <label htmlFor="vf-ai-instruction" className="block text-vf-xs font-semibold text-vf-text mb-1">
          Dirección creativa / Prompt para M2
        </label>
        <textarea
          id="vf-ai-instruction"
          rows={3}
          value={project.aiInstruction}
          onChange={(e) => onUpdateProject({ aiInstruction: e.target.value })}
          placeholder="Indicaciones internas de tono, ritmo o estructura..."
          className="w-full rounded-md bg-vf-card border border-white/[0.1] p-2 text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent resize-none"
        />
        <p className="text-vf-2xs text-vf-muted mt-1">
          Solo guía a M2. Nunca se imprime como subtítulo en tu video.
        </p>
      </div>

      {/* Creative M2 Script Variables */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="vf-script-tone" className="block text-vf-2xs text-vf-muted mb-0.5">
            Tono del guion
          </label>
          <select
            id="vf-script-tone"
            value={project.scriptTone || 'cinematico'}
            onChange={(e) => onUpdateProject({ scriptTone: e.target.value })}
            className="w-full h-7 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
          >
            <option value="cinematico" className="bg-vf-panel">Cinematográfico</option>
            <option value="documental" className="bg-vf-panel">Documental directo</option>
            <option value="suspenso" className="bg-vf-panel">Suspenso / Misterio</option>
            <option value="energico" className="bg-vf-panel">Enérgico / Retención</option>
            <option value="ejecutivo" className="bg-vf-panel">Ejecutivo / Datos</option>
          </select>
        </div>

        <div>
          <label htmlFor="vf-hook-intensity" className="block text-vf-2xs text-vf-muted mb-0.5">
            Intensidad del gancho
          </label>
          <select
            id="vf-hook-intensity"
            value={project.hookIntensity || 'medium'}
            onChange={(e) =>
              onUpdateProject({ hookIntensity: e.target.value as 'soft' | 'medium' | 'extreme' })
            }
            className="w-full h-7 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
          >
            <option value="medium" className="bg-vf-panel">Directo</option>
            <option value="extreme" className="bg-vf-panel">Extremo (&lt;1.5s)</option>
            <option value="soft" className="bg-vf-panel">Narrativo orgánico</option>
          </select>
        </div>

        <div>
          <label htmlFor="vf-script-pacing" className="block text-vf-2xs text-vf-muted mb-0.5">
            Ritmo de cortes
          </label>
          <select
            id="vf-script-pacing"
            value={project.pacing || 'balanced'}
            onChange={(e) =>
              onUpdateProject({ pacing: e.target.value as 'slow' | 'balanced' | 'fast' })
            }
            className="w-full h-7 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
          >
            <option value="balanced" className="bg-vf-panel">Equilibrado (3-4s)</option>
            <option value="fast" className="bg-vf-panel">Rápido (2-3s)</option>
            <option value="slow" className="bg-vf-panel">Pausado (5-7s)</option>
          </select>
        </div>

        <div>
          <label htmlFor="vf-target-duration" className="block text-vf-2xs text-vf-muted mb-0.5">
            Duración objetivo
          </label>
          <select
            id="vf-target-duration"
            value={project.targetDurationSec || 55}
            onChange={(e) => onUpdateProject({ targetDurationSec: Number(e.target.value) || 55 })}
            className="w-full h-7 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
          >
            <option value={30} className="bg-vf-panel">30s · Short rápido (6–8 esc.)</option>
            <option value={45} className="bg-vf-panel">45s · Retención (8–10 esc.)</option>
            <option value={55} className="bg-vf-panel">60s · Completo (10–12 esc.)</option>
            <option value={90} className="bg-vf-panel">90s · Deep Dive (14–15 esc.)</option>
            <option value={120} className="bg-vf-panel">120s · Documental</option>
          </select>
        </div>

        <div className="col-span-2">
          <label htmlFor="vf-m2-provider" className="block text-vf-2xs text-vf-muted mb-0.5">
            Motor IA M2
          </label>
          <select
            id="vf-m2-provider"
            value={project.preferredAiProvider || 'auto'}
            onChange={(e) => onUpdateProject({ preferredAiProvider: e.target.value })}
            className="w-full h-7 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
          >
            <option value="auto" className="bg-vf-panel">
              Auto (Rotar {m2Providers.length ? `${m2Providers.length} LLMs` : 'todos'})
            </option>
            {(m2Providers.length > 0
              ? m2Providers
              : ['groq', 'sambanova', 'nvidia', 'huggingface', 'openrouter', 'gemini']
            ).map((pid) => (
              <option key={pid} value={pid} className="bg-vf-panel">
                {pid.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="vf-cta-screen" className="block text-vf-xs font-semibold text-vf-text mb-1">
          CTA / Texto final en pantalla
        </label>
        <input
          id="vf-cta-screen"
          type="text"
          value={project.ctaScreenText}
          onChange={(e) => onUpdateProject({ ctaScreenText: e.target.value })}
          placeholder="Ej: Guarda este video para tu próximo guion."
          className="w-full h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent"
        />
      </div>

      <button
        type="button"
        disabled={busyAction === 'script' || busyAction === 'produce_auto'}
        onClick={() => onGenerateConceptPipeline(false)}
        className="w-full h-8 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Sparkles className="w-3.5 h-3.5" />
        {busyAction === 'script'
          ? 'Planificando escenas y B-roll M3...'
          : 'Generar concepto y plan de escenas (M2)'}
      </button>

      {onProduceAutoVideo && (
        <button
          type="button"
          disabled={busyAction === 'script' || busyAction === 'produce_auto'}
          onClick={() => void onProduceAutoVideo()}
          className="w-full h-8 rounded-md bg-vf-card hover:bg-vf-raised border border-vf-accent/35 disabled:opacity-50 text-vf-accent text-vf-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Clapperboard className="w-3.5 h-3.5" />
          {busyAction === 'produce_auto'
            ? 'Produciendo video completo (M2 → M3 → Voz → FFmpeg)...'
            : 'Producir Video Completo Automático (M2 → M3 → Voz → FFmpeg)'}
        </button>
      )}

      <div className="border-t border-white/[0.08] pt-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-vf-xs font-semibold text-vf-subtle">
            Escenas editables ({project.scenes.length})
          </span>
          <span className="font-mono text-vf-2xs text-vf-muted">
            Fuente:{' '}
            {project.scriptSource === 'm2'
              ? 'M2 IA'
              : project.scriptSource === 'manual_edited'
                ? 'Editado'
                : 'Pendiente'}
          </span>
        </div>

        {project.scenes.map((scene, idx) => {
          const selected = activeScene?.id === scene.id;
          const startSec = project.scenes
            .slice(0, idx)
            .reduce((acc, prev) => acc + prev.durationSec, 0);
          const endSec = startSec + scene.durationSec;
          return (
            <div
              key={scene.id}
              onClick={() => onSelectScene(scene.id)}
              className={`p-2 rounded-md border transition-colors ${
                selected
                  ? 'border-vf-accent/70 bg-vf-card'
                  : 'border-white/[0.08] bg-vf-panel hover:border-white/20'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="min-w-0 flex items-center gap-1.5">
                  <span className="text-vf-xs font-semibold text-vf-text truncate">
                    {idx + 1}. {scene.title}
                  </span>
                  <span className="font-mono text-vf-2xs text-vf-muted shrink-0 tabular-nums">
                    {formatTimecode(startSec)}–{formatTimecode(endSec)}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="font-mono text-vf-2xs uppercase text-vf-accent">
                    {scene.mediaKind === 'video' ? 'MP4' : 'IMG'}
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    step={0.5}
                    value={scene.durationSec}
                    aria-label={`Duración escena ${idx + 1}`}
                    onChange={(e) =>
                      onUpdateScene(scene.id, {
                        durationSec: Math.max(1, Number(e.target.value) || 2),
                      })
                    }
                    className="w-12 h-6 px-1 rounded bg-vf-panel border border-white/[0.1] font-mono text-vf-xs text-right text-vf-text tabular-nums"
                  />
                  <span className="text-vf-2xs font-mono text-vf-muted">s</span>
                </div>
              </div>
              <input
                type="text"
                value={scene.narrativeGoal || ''}
                placeholder="Objetivo narrativo (ej. Gancho, Diagnóstico, Prueba, Cierre)..."
                aria-label={`Objetivo narrativo escena ${idx + 1}`}
                onChange={(e) => onUpdateScene(scene.id, { narrativeGoal: e.target.value })}
                className="w-full h-6 mb-1.5 px-1.5 rounded bg-vf-panel border border-white/[0.06] text-vf-2xs text-vf-info/90 placeholder:text-vf-faint focus:outline-none focus:border-vf-accent"
              />
              <textarea
                rows={2}
                value={scene.narration}
                aria-label={`Narración escena ${idx + 1}`}
                onChange={(e) => onUpdateScene(scene.id, { narration: e.target.value })}
                className="w-full rounded bg-vf-panel border border-white/[0.08] p-1.5 text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent resize-none"
              />
              {editorMode === 'pro' && (
                <div className="mt-1.5 grid grid-cols-1 gap-1">
                  <input
                    type="text"
                    value={scene.smartStockQuery || ''}
                    placeholder="Keywords M3 en inglés..."
                    aria-label={`Stock query escena ${idx + 1}`}
                    onChange={(e) => onUpdateScene(scene.id, { smartStockQuery: e.target.value })}
                    className="w-full h-6 px-1.5 rounded bg-vf-bg border border-white/[0.07] font-mono text-vf-2xs text-vf-subtle"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
