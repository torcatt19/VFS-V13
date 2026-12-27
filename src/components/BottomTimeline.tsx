import {
  ArrowLeft,
  ArrowRight,
  Film,
  Mic,
  Minus,
  Music,
  Plus,
  Sticker,
  Trash2,
} from 'lucide-react';
import { GatewayImage } from './GatewayMedia.tsx';
import type { EditorMode, StudioProject, StudioScene } from '../studio/types.ts';
import { MAX_EXPORT_DURATION_SEC, computeTotalDuration, formatTimecode } from '../studio/validators.ts';

interface BottomTimelineProps {
  project: StudioProject;
  editorMode: EditorMode;
  activeSceneId: string;
  currentTimeSec: number;
  onSelectScene: (sceneId: string) => void;
  onScrubToTime: (timeSec: number) => void;
  onAddScene: () => void;
  onDeleteScene: (sceneId: string) => void;
  onMoveScene: (sceneId: string, direction: -1 | 1) => void;
  onAdjustSceneDuration: (sceneId: string, deltaSec: number) => void;
}

export function BottomTimeline({
  project,
  editorMode,
  activeSceneId,
  currentTimeSec,
  onSelectScene,
  onScrubToTime,
  onAddScene,
  onDeleteScene,
  onMoveScene,
  onAdjustSceneDuration,
}: BottomTimelineProps) {
  const totalSec = Math.max(0.1, computeTotalDuration(project.scenes));
  const isOverCap = totalSec > MAX_EXPORT_DURATION_SEC;
  const playheadPercent = Math.min(100, Math.max(0, (currentTimeSec / totalSec) * 100));
  const hasRealVoice = Boolean(project.audio.voiceAudioUrl || project.audio.voicePreviewUrl);

  // Precompute cumulative start times per scene for exact scrubbing
  const sceneBounds: Array<{ scene: StudioScene; startSec: number; widthPct: number }> = [];
  let acc = 0;
  for (const scene of project.scenes) {
    const startSec = acc;
    acc += scene.durationSec;
    sceneBounds.push({
      scene,
      startSec,
      widthPct: Math.max(8, (scene.durationSec / totalSec) * 100),
    });
  }

  return (
    <footer className="h-[198px] shrink-0 bg-vf-panel border-t border-white/[0.08] flex flex-col select-none">
      {/* Timeline Toolbar */}
      <div className="h-8 px-3 border-b border-white/[0.08] flex items-center justify-between text-vf-xs shrink-0">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-vf-text">Línea de tiempo · 4 pistas</span>
          <span
            className={`font-mono tabular-nums ${
              isOverCap ? 'text-vf-danger font-semibold' : 'text-vf-muted'
            }`}
          >
            Total {formatTimecode(totalSec)} / 05:00 máx.
          </span>
          {hasRealVoice && (
            <span className="font-mono text-vf-2xs text-vf-ok">
              Voz TTS sincronizada ({(project.audio.voiceDurationSec || totalSec).toFixed(1)}s)
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onAddScene}
          className="h-6 px-2.5 rounded bg-vf-card hover:bg-vf-raised border border-white/[0.1] text-vf-xs font-semibold text-vf-text flex items-center gap-1 cursor-pointer"
        >
          <Plus className="w-3 h-3 text-vf-accent" />
          Añadir escena
        </button>
      </div>

      {/* 4-Track CapCut Grid */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Track Labels Column */}
        <div className="w-[144px] shrink-0 border-r border-white/[0.08] bg-vf-panel flex flex-col text-vf-xs font-medium text-vf-muted">
          <div className="h-[62px] px-3 border-b border-white/[0.06] flex items-center gap-2 text-vf-text">
            <Film className="w-3.5 h-3.5 text-vf-accent" />
            <span>Video / Escenas</span>
          </div>
          <div className="h-[34px] px-3 border-b border-white/[0.06] flex items-center gap-2">
            <Sticker className="w-3.5 h-3.5 text-vf-warn" />
            <span>Overlays / GIFs</span>
          </div>
          <div className="h-[34px] px-3 border-b border-white/[0.06] flex items-center gap-2">
            <Mic className={`w-3.5 h-3.5 ${hasRealVoice ? 'text-vf-ok' : 'text-vf-muted'}`} />
            <span>{hasRealVoice ? 'Voz TTS + Subs' : 'Guion / Subs'}</span>
          </div>
          <div className="h-[34px] px-3 flex items-center gap-2">
            <Music className="w-3.5 h-3.5 text-vf-info" />
            <span>Música / SFX</span>
          </div>
        </div>

        {/* Scrollable Tracks Area with Synchronized Playhead */}
        <div className="relative flex-1 min-w-0 overflow-x-auto bg-vf-bg">
          <div className="relative min-w-full h-full flex flex-col">
            {/* Cyan Playhead Line */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-vf-accent z-20"
              style={{ left: `${playheadPercent}%` }}
            >
              <div className="w-2.5 h-2.5 -ml-[4px] bg-vf-accent rotate-45 -mt-1" />
            </div>

            {/* TRACK 1: Video / Escenas */}
            <div className="h-[62px] px-2 py-1.5 border-b border-white/[0.06] flex items-stretch gap-1.5">
              {sceneBounds.map(({ scene, startSec, widthPct }, idx) => {
                const isSelected = scene.id === activeSceneId;
                return (
                  <div
                    key={scene.id}
                    style={{ width: `${widthPct}%`, minWidth: '132px' }}
                    onClick={() => {
                      onSelectScene(scene.id);
                      onScrubToTime(startSec);
                    }}
                    className={`group relative rounded overflow-hidden border flex items-center gap-2 px-1.5 cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-vf-accent bg-vf-card'
                        : 'border-white/[0.1] bg-vf-panel hover:border-white/25'
                    }`}
                  >
                    {scene.mediaUrl && (
                      scene.mediaKind === 'video' ? (
                        <div className="w-9 h-10 rounded-sm bg-vf-panel border border-vf-accent/30 flex items-center justify-center shrink-0 font-mono text-vf-2xs font-bold text-vf-accent">
                          MP4
                        </div>
                      ) : (
                        <GatewayImage
                          url={scene.mediaUrl}
                          className="w-9 h-10 rounded-sm object-cover shrink-0 bg-black"
                        />
                      )
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-vf-xs font-semibold text-white truncate">
                        {idx + 1}. {scene.title}
                      </p>
                      <p className="font-mono text-vf-2xs text-vf-muted tabular-nums">
                        {scene.durationSec.toFixed(1)}s · {scene.mediaKind === 'video' ? 'CLIP' : scene.motion}
                      </p>
                    </div>

                    {/* Quick Reorder / Pro Duration / Delete Controls */}
                    <div
                      className={`flex items-center gap-0.5 shrink-0 ${
                        isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      } transition-opacity`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {editorMode === 'pro' && (
                        <>
                          <button
                            type="button"
                            aria-label={`Reducir duración escena ${idx + 1}`}
                            onClick={() => onAdjustSceneDuration(scene.id, -0.5)}
                            className="p-1 rounded hover:bg-white/10 text-vf-subtle cursor-pointer"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Aumentar duración escena ${idx + 1}`}
                            onClick={() => onAdjustSceneDuration(scene.id, 0.5)}
                            className="p-1 rounded hover:bg-white/10 text-vf-subtle cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={idx === 0}
                        aria-label={`Mover escena ${idx + 1} a la izquierda`}
                        onClick={() => onMoveScene(scene.id, -1)}
                        className="p-1 rounded hover:bg-white/10 text-vf-subtle disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowLeft className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === project.scenes.length - 1}
                        aria-label={`Mover escena ${idx + 1} a la derecha`}
                        onClick={() => onMoveScene(scene.id, 1)}
                        className="p-1 rounded hover:bg-white/10 text-vf-subtle disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowRight className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={project.scenes.length <= 1}
                        aria-label={`Eliminar escena ${idx + 1}`}
                        onClick={() => onDeleteScene(scene.id)}
                        className="p-1 rounded hover:bg-vf-danger/20 text-vf-danger disabled:opacity-25 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* TRACK 2: Overlays / GIFs */}
            <div className="h-[34px] px-2 py-1 border-b border-white/[0.06] flex items-center gap-1.5">
              {sceneBounds.map(({ scene, widthPct }) => (
                <div
                  key={`ov-${scene.id}`}
                  style={{ width: `${widthPct}%`, minWidth: '132px' }}
                  onClick={() => onSelectScene(scene.id)}
                  className="h-full flex items-center cursor-pointer"
                >
                  {scene.overlay ? (
                    <div className="w-full h-full px-2 rounded bg-vf-warn/15 border border-vf-warn/35 flex items-center text-vf-2xs font-mono font-medium text-vf-warn truncate">
                      GIF · {scene.overlay.label}
                    </div>
                  ) : (
                    <div className="w-full h-full rounded border border-dashed border-white/[0.06] flex items-center px-2 text-vf-2xs text-vf-faint">
                      Sin overlay
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* TRACK 3: Voz / Subtítulos */}
            <div className="h-[34px] px-2 py-1 border-b border-white/[0.06] flex items-center gap-1.5">
              {sceneBounds.map(({ scene, startSec, widthPct }) => (
                <div
                  key={`vo-${scene.id}`}
                  style={{ width: `${widthPct}%`, minWidth: '132px' }}
                  onClick={() => {
                    onSelectScene(scene.id);
                    onScrubToTime(startSec);
                  }}
                  className={`h-full px-2 rounded border flex items-center justify-between gap-2 text-vf-xs truncate cursor-pointer ${
                    hasRealVoice
                      ? 'bg-vf-ok/18 border-vf-ok/45 text-vf-ok'
                      : 'bg-vf-ok/10 border-vf-ok/25 text-vf-ok/90'
                  }`}
                >
                  <span className="truncate">{scene.narration || 'Sin guion'}</span>
                  {hasRealVoice && (
                    <span className="font-mono text-vf-2xs text-vf-ok shrink-0">TTS</span>
                  )}
                </div>
              ))}
            </div>

            {/* TRACK 4: Música / SFX */}
            <div className="h-[34px] px-2 py-1 flex items-center gap-1.5">
              {sceneBounds.map(({ scene, widthPct }) => (
                <div
                  key={`au-${scene.id}`}
                  style={{ width: `${widthPct}%`, minWidth: '132px' }}
                  className="h-full px-2 rounded bg-vf-info/12 border border-vf-info/30 flex items-center justify-between text-vf-2xs font-mono text-vf-info truncate"
                >
                  <span className="truncate">{project.audio.musicTrackTitle}</span>
                  {project.audio.autoSfxOnCuts && scene.sfxTag && (
                    <span className="ml-2 uppercase text-vf-accent shrink-0">
                      SFX:{scene.sfxTag}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
