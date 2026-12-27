import { useState } from 'react';
import { AlertTriangle, Pause, Play } from 'lucide-react';
import { useGatewayMediaUrl } from '../GatewayMedia.tsx';
import type {
  AspectRatio,
  MotionPreset,
  StudioProject,
  StudioScene,
  SubtitleStyleId,
  ValidationResult,
  VoiceWordTiming,
} from '../../studio/types.ts';
import {
  MAX_EXPORT_DURATION_SEC,
  formatTimecode,
  sanitizeWatermarkHandle,
} from '../../studio/validators.ts';

interface VideoPreviewStageProps {
  project: StudioProject;
  activeScene: StudioScene | null;
  activeSceneIndex: number;
  currentTimeSec: number;
  sceneElapsedSec: number;
  isPlaying: boolean;
  validation: ValidationResult;
  hasRealVoice: boolean;
  onTogglePlay: () => void;
  onAspectChange: (aspect: AspectRatio) => void;
}

function getMotionClass(motion: MotionPreset, isPlaying: boolean): string {
  if (!isPlaying) return '';
  if (motion === 'zoom_in') return 'animate-kenburns-in';
  if (motion === 'zoom_out') return 'animate-kenburns-out';
  if (motion === 'pan_right') return 'animate-kenburns-pan';
  return '';
}

function renderSubtitleOverlay(
  text: string,
  style: SubtitleStyleId,
  sceneElapsedSec: number,
  durationSec: number,
  globalTimeSec: number,
  voiceWords?: VoiceWordTiming[]
) {
  let words: string[] = [];
  let activeWordIdx = 0;

  if (voiceWords && voiceWords.length > 0) {
    const matchedIdx = voiceWords.findIndex(
      (item) => globalTimeSec >= item.start && globalTimeSec <= item.end + 0.15
    );
    if (matchedIdx >= 0) {
      const sliceStart = Math.max(0, Math.floor(matchedIdx / 4) * 4);
      const slice = voiceWords.slice(sliceStart, sliceStart + 4);
      words = slice.map((w) => w.w);
      activeWordIdx = matchedIdx - sliceStart;
    }
  }

  if (words.length === 0) {
    words = text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    const progress =
      durationSec > 0 ? Math.min(0.999, Math.max(0, sceneElapsedSec / durationSec)) : 0;
    activeWordIdx = Math.floor(progress * words.length);
  }

  if (style === 'hormozi') {
    const windowStart = Math.floor(activeWordIdx / 4) * 4;
    const chunk = words.slice(windowStart, windowStart + 4);
    return (
      <div className="px-3 text-center">
        <p className="inline-flex flex-wrap justify-center gap-x-1.5 gap-y-0.5 text-vf-xl leading-tight font-extrabold uppercase tracking-tight drop-shadow-[0_3px_6px_rgba(0,0,0,0.95)]">
          {chunk.map((word, idx) => {
            const globalIdx = windowStart + idx;
            const isCurrent = globalIdx === activeWordIdx;
            return (
              <span
                key={`${globalIdx}-${word}`}
                className={
                  isCurrent ? 'text-vf-caption scale-105 transition-transform' : 'text-white'
                }
              >
                {word}
              </span>
            );
          })}
        </p>
      </div>
    );
  }

  if (style === 'gaming') {
    const windowStart = Math.floor(activeWordIdx / 5) * 5;
    const chunk = words.slice(windowStart, windowStart + 5);
    return (
      <div className="px-3 text-center">
        <p className="inline-flex flex-wrap justify-center gap-x-1.5 text-vf-lg leading-tight font-extrabold uppercase italic tracking-wide drop-shadow-[0_2px_0_rgba(0,0,0,0.98)]">
          {chunk.map((word, idx) => {
            const globalIdx = windowStart + idx;
            return (
              <span
                key={`${globalIdx}-${word}`}
                className={globalIdx === activeWordIdx ? 'text-vf-accent' : 'text-white'}
              >
                {word}
              </span>
            );
          })}
        </p>
      </div>
    );
  }

  if (style === 'cinema') {
    return (
      <div className="px-4 text-center">
        <p className="inline-block bg-black/65 px-2.5 py-1 rounded text-vf-sm leading-snug font-medium text-vf-text tracking-wide">
          {text}
        </p>
      </div>
    );
  }

  return (
    <div className="px-4 text-center">
      <p className="text-vf-md leading-snug font-semibold text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]">
        {text}
      </p>
    </div>
  );
}

export function VideoPreviewStage({
  project,
  activeScene,
  activeSceneIndex,
  currentTimeSec,
  sceneElapsedSec,
  isPlaying,
  validation,
  hasRealVoice,
  onTogglePlay,
  onAspectChange,
}: VideoPreviewStageProps) {
  const media = useGatewayMediaUrl(activeScene?.mediaUrl);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const mediaError = media.error || (media.src && brokenSrc === media.src ? 'No se pudo abrir el recurso de esta escena. Cámbialo en Visuales o Stock.' : null);
  const watermarkCheck = sanitizeWatermarkHandle(project.watermark.handle);
  const durationRatio = Math.min(100, (validation.totalDurationSec / MAX_EXPORT_DURATION_SEC) * 100);
  const isOverDuration = validation.totalDurationSec > MAX_EXPORT_DURATION_SEC;

  const watermarkPositionClass =
    project.watermark.position === 'top_left'
      ? 'top-3 left-3'
      : project.watermark.position === 'bottom_left'
        ? 'bottom-12 left-3'
        : project.watermark.position === 'bottom_right'
          ? 'bottom-12 right-3'
          : 'top-3 right-3';

  return (
    <div className="flex-1 min-w-[230px] flex flex-col items-center justify-between p-3 border-b lg:border-b-0 lg:border-r border-white/[0.08] min-h-0">
      {/* Stage Header Controls */}
      <div className="w-full flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 bg-vf-panel p-0.5 rounded-md border border-white/[0.08]">
          {(['9:16', '16:9'] as const).map((ratio) => (
            <button
              key={ratio}
              type="button"
              onClick={() => onAspectChange(ratio)}
              className={`px-2.5 py-1 rounded text-vf-xs font-semibold transition-colors cursor-pointer ${
                project.aspect === ratio
                  ? 'bg-vf-accent text-vf-on-accent'
                  : 'text-vf-muted hover:text-vf-text'
              }`}
            >
              {ratio}
            </button>
          ))}
        </div>

        {/* Export Duration Ceiling Meter (Max 5:00) */}
        <div className="flex items-center gap-2">
          <span
            className={`font-mono text-vf-xs tabular-nums ${
              isOverDuration ? 'text-vf-danger font-semibold' : 'text-vf-muted'
            }`}
          >
            {formatTimecode(validation.totalDurationSec)} / 05:00
          </span>
          <div className="w-16 h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full transition-all ${isOverDuration ? 'bg-vf-danger' : 'bg-vf-accent'}`}
              style={{ width: `${durationRatio}%` }}
            />
          </div>
        </div>
      </div>

      {/* Live Video Stage Frame */}
      <div className="flex-1 w-full flex items-center justify-center min-h-0 py-2">
        <div
          className={`relative overflow-hidden rounded-lg bg-black border border-white/[0.12] shadow-[0_18px_50px_rgba(0,0,0,0.65)] ${
            project.aspect === '9:16'
              ? 'h-full max-h-[420px] aspect-[9/16]'
              : 'w-full max-w-[460px] aspect-[16/9]'
          }`}
        >
          {activeScene && activeScene.mediaUrl && (media.loading || mediaError) ? (
            <div role="status" className="w-full h-full flex items-center justify-center p-4 text-center bg-vf-panel text-vf-xs text-vf-muted">{mediaError || 'Cargando la escena…'}</div>
          ) : activeScene && activeScene.mediaUrl ? (
            activeScene.mediaKind === 'video' ? (
              <video
                key={activeScene.id + activeScene.mediaUrl}
                src={media.src}
                onError={() => setBrokenSrc(media.src ?? null)}
                muted
                loop
                autoPlay={isPlaying}
                playsInline
                className="w-full h-full object-cover"
              />
            ) : (
              <img
                key={`${activeScene.id}-${isPlaying ? 'play' : 'pause'}`}
                src={media.src}
                onError={() => setBrokenSrc(media.src ?? null)}
                alt={activeScene.title}
                className={`w-full h-full object-cover ${getMotionClass(activeScene.motion, isPlaying)}`}
              />
            )
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center bg-vf-panel">
              <AlertTriangle className="w-6 h-6 text-vf-warn mb-2" />
              <p className="text-vf-sm font-semibold text-vf-text">Escena sin recurso visual</p>
              <p className="text-vf-xs text-vf-muted mt-1">
                Genera un clip en Video IA, imagen en Img IA, Stock M3 o sube un archivo.
              </p>
            </div>
          )}

          {/* Subtle bottom vignette for crisp subtitle legibility */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/85 via-black/35 to-transparent" />

          {/* Validated @usuario Watermark */}
          {project.watermark.enabled && watermarkCheck.valid && watermarkCheck.sanitized && (
            <div
              className={`pointer-events-none absolute ${watermarkPositionClass} font-mono text-vf-xs font-semibold text-white tracking-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]`}
              style={{ opacity: project.watermark.opacity }}
            >
              {watermarkCheck.sanitized}
            </div>
          )}

          {/* Attached Overlay / GIF Sticker */}
          {activeScene?.overlay && (
            <div
              className={`pointer-events-none absolute ${
                activeScene.overlay.position === 'top_left'
                  ? 'top-9 left-3'
                  : activeScene.overlay.position === 'bottom_right'
                    ? 'bottom-16 right-3'
                    : 'top-9 right-3'
              }`}
            >
              {activeScene.overlay.url.startsWith('http') ? (
                <img
                  src={activeScene.overlay.url}
                  alt={activeScene.overlay.label}
                  className="w-16 h-16 rounded object-cover border border-white/25"
                />
              ) : (
                <div className="px-2 py-0.5 rounded bg-black/75 border border-vf-accent/60 font-mono text-vf-2xs font-semibold text-vf-accent tracking-wider">
                  {activeScene.overlay.url}
                </div>
              )}
            </div>
          )}

          {/* Live Subtitles */}
          {activeScene && (
            <div className="pointer-events-none absolute inset-x-0 bottom-5 flex flex-col items-center gap-1.5">
              {renderSubtitleOverlay(
                activeScene.narration,
                project.subtitleStyle,
                sceneElapsedSec,
                activeScene.durationSec,
                currentTimeSec,
                project.audio.voiceWords
              )}
              {activeSceneIndex === project.scenes.length - 1 && project.ctaScreenText.trim() && (
                <p className="px-2.5 py-0.5 rounded bg-vf-accent/90 text-vf-on-accent text-vf-2xs font-bold tracking-tight">
                  {project.ctaScreenText}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Transport Bar */}
      <div className="w-full flex items-center justify-between gap-3 pt-1 shrink-0">
        <button
          type="button"
          onClick={onTogglePlay}
          className="h-8 px-3 rounded-md bg-vf-card hover:bg-vf-raised border border-white/[0.1] text-vf-sm font-semibold text-white flex items-center gap-1.5 cursor-pointer"
        >
          {isPlaying ? (
            <Pause className="w-3.5 h-3.5 text-vf-accent" />
          ) : (
            <Play className="w-3.5 h-3.5 text-vf-accent" />
          )}
          <span>{isPlaying ? 'Pausar' : 'Reproducir'}</span>
        </button>

        <div className="font-mono text-vf-sm text-vf-subtle tabular-nums">
          <span className="text-white font-semibold">{formatTimecode(currentTimeSec)}</span>
          <span className="text-vf-faint mx-1">/</span>
          <span>{formatTimecode(validation.totalDurationSec)}</span>
        </div>

        <span className="text-vf-xs text-vf-muted truncate max-w-[160px]">
          {activeScene
            ? `Escena ${activeSceneIndex + 1}/${project.scenes.length}${hasRealVoice ? ' · Voz OK' : ''}`
            : 'Sin escena'}
        </span>
      </div>
    </div>
  );
}
