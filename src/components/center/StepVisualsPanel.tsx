import { Clapperboard, Search, Wand2 } from 'lucide-react';
import { STYLE_ANCHOR_PRESETS } from '../../studio/presets.ts';
import type { EditorMode, StudioProject, StudioScene } from '../../studio/types.ts';
import { RadarV9FormulaBadge } from './RadarV9LibraryPanel.tsx';

interface StepVisualsPanelProps {
  project: StudioProject;
  editorMode: EditorMode;
  activeScene: StudioScene;
  activeSceneIndex: number;
  busyAction: string | null;
  onUpdateProject: (patch: Partial<StudioProject>) => void;
  onUpdateScene: (sceneId: string, patch: Partial<StudioScene>) => void;
  onGenerateSceneFal: (scene: StudioScene) => Promise<void>;
  onOpenSceneVideoGen: (scene: StudioScene) => void;
  onSearchSceneSmartStock: (scene: StudioScene) => void;
}

export function StepVisualsPanel({
  project,
  editorMode,
  activeScene,
  activeSceneIndex,
  busyAction,
  onUpdateProject,
  onUpdateScene,
  onGenerateSceneFal,
  onOpenSceneVideoGen,
  onSearchSceneSmartStock,
}: StepVisualsPanelProps) {
  return (
    <div className="space-y-3">
      <RadarV9FormulaBadge />
      <div>
        <label htmlFor="vf-step3-anchor" className="block text-vf-xs font-semibold text-vf-text mb-1">
          Ancla de estilo fijo (coherencia entre escenas)
        </label>
        <select
          id="vf-step3-anchor"
          value={project.styleAnchorId}
          onChange={(e) => onUpdateProject({ styleAnchorId: e.target.value })}
          className="w-full h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent"
        >
          {STYLE_ANCHOR_PRESETS.map((st) => (
            <option key={st.id} value={st.id} className="bg-vf-panel">
              {st.label}
            </option>
          ))}
        </select>
        {editorMode === 'pro' && (
          <input
            type="text"
            value={project.customStyleAnchor}
            onChange={(e) => onUpdateProject({ customStyleAnchor: e.target.value })}
            placeholder="O escribe tu propio estilo fijo personalizado..."
            className="mt-1.5 w-full h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent"
          />
        )}
      </div>

      <div className="border-t border-white/[0.08] pt-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <p className="text-vf-xs font-semibold text-vf-subtle">
            Escena #{activeSceneIndex + 1} · {activeScene.title}
          </p>
          <span className="font-mono text-vf-2xs text-vf-accent uppercase">
            {activeScene.mediaKind === 'video' ? 'Clip MP4' : 'Imagen'}
          </span>
        </div>

        <div>
          <label htmlFor="vf-scene-visual-prompt" className="block text-vf-xs text-vf-muted mb-1">
            Prompt visual (Img IA / Stock M3)
          </label>
          <textarea
            id="vf-scene-visual-prompt"
            rows={2}
            value={activeScene.visualPrompt}
            onChange={(e) => onUpdateScene(activeScene.id, { visualPrompt: e.target.value })}
            className="w-full rounded-md bg-vf-card border border-white/[0.1] p-2 text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent resize-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="vf-scene-goal-step3" className="block text-vf-xs text-vf-muted mb-1">
              Objetivo narrativo
            </label>
            <input
              id="vf-scene-goal-step3"
              type="text"
              value={activeScene.narrativeGoal || ''}
              placeholder="Ej: Gancho, Prueba, Cierre..."
              onChange={(e) => onUpdateScene(activeScene.id, { narrativeGoal: e.target.value })}
              className="w-full h-8 px-2 rounded-md bg-vf-card border border-white/[0.1] text-vf-xs text-vf-info placeholder:text-vf-faint focus:outline-none focus:border-vf-accent"
            />
          </div>
          <div>
            <label htmlFor="vf-scene-sfx" className="block text-vf-xs text-vf-muted mb-1">
              SFX de corte
            </label>
            <select
              id="vf-scene-sfx"
              value={activeScene.sfxTag || 'none'}
              onChange={(e) =>
                onUpdateScene(activeScene.id, {
                  sfxTag: e.target.value === 'none' ? undefined : e.target.value,
                })
              }
              className="w-full h-8 px-2 rounded-md bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            >
              <option value="boom" className="bg-vf-panel">Boom (Impacto)</option>
              <option value="whoosh" className="bg-vf-panel">Whoosh (Transición)</option>
              <option value="pop" className="bg-vf-panel">Pop (Dato)</option>
              <option value="riser" className="bg-vf-panel">Riser (Cierre)</option>
              <option value="none" className="bg-vf-panel">Sin SFX</option>
            </select>
          </div>
        </div>

        {editorMode === 'pro' && (
          <div>
            <label htmlFor="vf-scene-motion-prompt" className="block text-vf-xs text-vf-muted mb-1">
              Prompt de movimiento (Video IA · Multi-motor M4)
            </label>
            <textarea
              id="vf-scene-motion-prompt"
              rows={2}
              value={activeScene.videoMotionPrompt || ''}
              onChange={(e) =>
                onUpdateScene(activeScene.id, { videoMotionPrompt: e.target.value })
              }
              placeholder="Ej: Slow cinematic dolly forward..."
              className="w-full rounded-md bg-vf-card border border-white/[0.1] p-2 text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent resize-none"
            />
          </div>
        )}

        {activeScene.mediaKind === 'image' && (
          <div>
            <span className="block text-vf-xs text-vf-muted mb-1">
              Movimiento de cámara (Ken Burns en imagen fija)
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: 'zoom_in', label: 'Zoom In' },
                  { id: 'zoom_out', label: 'Zoom Out' },
                  { id: 'pan_right', label: 'Paneo suave' },
                  { id: 'static', label: 'Estático' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onUpdateScene(activeScene.id, { motion: m.id })}
                  className={`h-7 rounded border text-vf-xs font-medium cursor-pointer ${
                    activeScene.motion === m.id
                      ? 'border-vf-accent bg-vf-accent/15 text-vf-accent'
                      : 'border-white/[0.08] bg-vf-card text-vf-subtle hover:border-white/20'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-1.5 pt-1">
          <button
            type="button"
            onClick={() => onOpenSceneVideoGen(activeScene)}
            className="w-full h-8 rounded-md bg-vf-accent hover:bg-vf-accent-strong text-vf-on-accent text-vf-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Clapperboard className="w-3.5 h-3.5" />
            Generar clip de Video IA (Multi-motor M4)
          </button>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={busyAction === 'fal'}
              onClick={() => onGenerateSceneFal(activeScene)}
              className="h-8 rounded-md bg-vf-card hover:bg-vf-raised border border-white/[0.1] disabled:opacity-50 text-vf-xs font-semibold text-vf-text flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Wand2 className="w-3.5 h-3.5 text-vf-accent" />
              {busyAction === 'fal' ? 'Buscando...' : 'Auto-visual M3'}
            </button>

            <button
              type="button"
              onClick={() => onSearchSceneSmartStock(activeScene)}
              className="h-8 rounded-md bg-vf-card hover:bg-vf-raised border border-white/[0.1] text-vf-xs font-semibold text-vf-text flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-vf-accent" />
              Stock M3
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
