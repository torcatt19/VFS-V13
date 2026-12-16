import { Mic, ShieldAlert, Volume2 } from 'lucide-react';
import { SUBTITLE_STYLE_PRESETS } from '../../studio/presets.ts';
import type { StudioProject } from '../../studio/types.ts';
import { sanitizeWatermarkHandle } from '../../studio/validators.ts';
import type { VoiceOption } from '../CenterPlayer.tsx';

interface StepVoiceBrandPanelProps {
  project: StudioProject;
  availableVoices: VoiceOption[];
  hasRealVoice: boolean;
  busyAction: string | null;
  onUpdateProject: (patch: Partial<StudioProject>) => void;
  onSynthesizeVoice: () => Promise<void>;
}

export function StepVoiceBrandPanel({
  project,
  availableVoices,
  hasRealVoice,
  busyAction,
  onUpdateProject,
  onSynthesizeVoice,
}: StepVoiceBrandPanelProps) {
  const watermarkCheck = sanitizeWatermarkHandle(project.watermark.handle);

  return (
    <div className="space-y-3.5">
      {/* Real M4 Voiceover Synthesis */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-vf-xs font-semibold text-vf-text flex items-center gap-1.5">
            <Mic className="w-3.5 h-3.5 text-vf-accent" />
            Voz en off real (M4 TTS)
          </span>
          {hasRealVoice && (
            <span className="font-mono text-vf-2xs text-vf-ok">
              {project.audio.voiceDurationSec
                ? `${project.audio.voiceDurationSec.toFixed(1)}s lista`
                : 'Audio listo'}
            </span>
          )}
        </div>

        <select
          aria-label="Seleccionar voz TTS"
          value={project.audio.voiceId}
          onChange={(e) => {
            const selected = availableVoices.find((v) => v.id === e.target.value);
            onUpdateProject({
              audio: {
                ...project.audio,
                voiceId: e.target.value,
                voiceLabel: selected?.name || e.target.value,
                voiceProvider: selected?.provider || 'auto',
              },
            });
          }}
          className="w-full h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent"
        >
          {availableVoices.map((v) => (
            <option key={`${v.provider}-${v.id}`} value={v.id} className="bg-vf-panel">
              {v.name} ({v.provider})
            </option>
          ))}
        </select>

        <button
          type="button"
          disabled={busyAction === 'tts'}
          onClick={onSynthesizeVoice}
          className="w-full h-8 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Mic className="w-3.5 h-3.5" />
          {busyAction === 'tts'
            ? 'Sintetizando narración en M4...'
            : hasRealVoice
              ? 'Regenerar narración TTS (M4)'
              : 'Sintetizar voz real del guion (M4)'}
        </button>

        {hasRealVoice ? (
          <p className="text-vf-2xs text-vf-ok/90 leading-snug">
            Voz sincronizada en reproductor ({project.audio.voiceWords?.length || 0} palabras medidas) y conectada al exportador MP4.
          </p>
        ) : (
          <p className="text-vf-2xs text-vf-muted leading-snug">
            Genera el audio real del guion vía Edge TTS Neural ($0), Voz Local Windows (Helena/Zira $0), Gemini o OpenAI en tu Gateway :8787 y reprodúcelo sincronizado con los subtítulos.
          </p>
        )}
      </div>

      {/* Subtitle Styles */}
      <div className="border-t border-white/[0.08] pt-3">
        <span className="block text-vf-xs font-semibold text-vf-text mb-1.5">
          Estilo de subtítulos dinámicos
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {SUBTITLE_STYLE_PRESETS.map((st) => {
            const active = project.subtitleStyle === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => onUpdateProject({ subtitleStyle: st.id })}
                className={`p-2 rounded-md border text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-vf-accent bg-vf-accent/10'
                    : 'border-white/[0.08] bg-vf-card hover:border-white/20'
                }`}
              >
                <p className={`text-vf-sm font-semibold ${active ? 'text-vf-accent' : 'text-white'}`}>
                  {st.label}
                </p>
                <p className="text-vf-2xs text-vf-muted mt-0.5 leading-snug">
                  {st.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Audio Balance & Auto SFX */}
      <div className="border-t border-white/[0.08] pt-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-vf-xs font-semibold text-vf-text flex items-center gap-1.5">
            <Volume2 className="w-3.5 h-3.5 text-vf-accent" />
            Mezcla de voz y música
          </span>
          <label className="flex items-center gap-1.5 text-vf-xs text-vf-subtle cursor-pointer">
            <input
              type="checkbox"
              checked={project.audio.autoSfxOnCuts}
              onChange={(e) =>
                onUpdateProject({
                  audio: { ...project.audio, autoSfxOnCuts: e.target.checked },
                })
              }
              className="accent-vf-accent"
            />
            SFX en cortes
          </label>
        </div>

        <div className="space-y-2">
          <label className="block text-vf-xs text-vf-muted">
            Voz narrador ({Math.round(project.audio.voiceVolume * 100)}%)
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={project.audio.voiceVolume}
              onChange={(e) =>
                onUpdateProject({
                  audio: { ...project.audio, voiceVolume: Number(e.target.value) },
                })
              }
              className="w-full mt-1 accent-vf-accent"
            />
          </label>

          <label className="block text-vf-xs text-vf-muted">
            Música de fondo con auto-ducking ({Math.round(project.audio.musicVolume * 100)}%)
            <input
              type="range"
              min={0}
              max={0.7}
              step={0.02}
              value={project.audio.musicVolume}
              onChange={(e) =>
                onUpdateProject({
                  audio: { ...project.audio, musicVolume: Number(e.target.value) },
                })
              }
              className="w-full mt-1 accent-vf-accent"
            />
          </label>
        </div>
      </div>

      {/* Watermark (@usuario) */}
      <div className="border-t border-white/[0.08] pt-3 space-y-2">
        <div className="flex items-center justify-between">
          <label htmlFor="vf-wm-toggle" className="text-vf-xs font-semibold text-vf-text">
            Marca de agua (@usuario)
          </label>
          <input
            id="vf-wm-toggle"
            type="checkbox"
            checked={project.watermark.enabled}
            onChange={(e) =>
              onUpdateProject({
                watermark: { ...project.watermark, enabled: e.target.checked },
              })
            }
            className="accent-vf-accent"
          />
        </div>

        {project.watermark.enabled && (
          <>
            <div className="grid grid-cols-3 gap-1.5">
              <input
                id="vf-wm-handle"
                type="text"
                value={project.watermark.handle}
                onChange={(e) =>
                  onUpdateProject({
                    watermark: { ...project.watermark, handle: e.target.value },
                  })
                }
                placeholder="@tuusuario"
                aria-label="Usuario de marca de agua"
                className={`col-span-2 h-8 px-2.5 rounded-md bg-vf-card border font-mono text-vf-sm text-vf-text focus:outline-none ${
                  watermarkCheck.valid
                    ? 'border-white/[0.1] focus:border-vf-accent'
                    : 'border-vf-danger text-vf-danger'
                }`}
              />
              <select
                aria-label="Posición de marca de agua"
                value={project.watermark.position}
                onChange={(e) =>
                  onUpdateProject({
                    watermark: {
                      ...project.watermark,
                      position: e.target.value as StudioProject['watermark']['position'],
                    },
                  })
                }
                className="h-8 px-1.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text"
              >
                <option value="top_right">Arr. Der</option>
                <option value="top_left">Arr. Izq</option>
                <option value="bottom_right">Abj. Der</option>
                <option value="bottom_left">Abj. Izq</option>
              </select>
            </div>

            {!watermarkCheck.valid && (
              <div
                role="alert"
                className="p-2 rounded-md bg-vf-danger/15 border border-vf-danger/40 text-vf-xs text-vf-danger flex items-start gap-1.5"
              >
                <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5 text-vf-danger" />
                <span>{watermarkCheck.error}</span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
