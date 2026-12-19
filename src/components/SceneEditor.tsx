import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Layers, PersonStanding, Search, Sparkles, Type, Zap } from 'lucide-react';
import { uploadLocalMediaM3, type GatewayConfig } from '../studio/gatewayClient.ts';
import type { PlanScene } from '../studio/enginesClient.ts';
import { SOURCE_LABELS, type SceneEdit, type SceneSource } from '../studio/createVideoView.ts';
import { chip } from '../ui/styles.ts';

interface Props {
  scenes: PlanScene[];
  edits: SceneEdit[];
  onChange: (next: SceneEdit[]) => void;
  disabled: boolean;
  aiAvailable: boolean;
  /** Imagen IA (Cloudflare) configurada y con cupo hoy. */
  aiImageAvailable?: boolean;
  /** Stickman Video Director instalado (animación de palitos). */
  stickmanAvailable?: boolean;
  getConfig: () => GatewayConfig;
  onUploadingChange?: (uploading: boolean) => void;
}


const ICONS: Record<SceneSource, typeof Type> = { text: Type, upload: ImagePlus, stock: Search, ai: Sparkles, ai_image: Layers, stickman: PersonStanding, auto: Zap };

/** Editor de escenas: cada escena del guion elige de dónde sale su imagen. Nada se sustituye en silencio. */
export function SceneEditor({ scenes, edits, onChange, disabled, aiAvailable, aiImageAvailable = false, stickmanAvailable = false, getConfig, onUploadingChange }: Props) {
  const [busyScene, setBusyScene] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const previews = useRef<Record<number, string>>({});
  const [, force] = useState(0);

  useEffect(() => {
    const p = previews.current;
    return () => Object.values(p).forEach((u) => URL.revokeObjectURL(u));
  }, []);

  function patch(i: number, p: Partial<SceneEdit>) {
    onChange(edits.map((e, k) => (k === i ? { ...e, ...p } : e)));
  }

  async function pickFile(i: number, file: File | undefined) {
    if (!file) return;
    setBusyScene(i);
    onUploadingChange?.(true);
    setErrors((e) => ({ ...e, [i]: '' }));
    try {
      const asset = await uploadLocalMediaM3(getConfig(), file);
      const kind = asset.kind === 'video' ? 'video' : asset.kind === 'audio' ? null : 'image';
      if (!kind) throw new Error('Elige una imagen o un vídeo (no audio).');
      if (previews.current[i]) URL.revokeObjectURL(previews.current[i]);
      if (kind === 'image') previews.current[i] = URL.createObjectURL(file);
      else delete previews.current[i];
      patch(i, { source: 'upload', uploadUrl: asset.url, uploadKind: kind, uploadName: file.name, generated: false });
      force((n) => n + 1);
    } catch (e) {
      setErrors((x) => ({ ...x, [i]: e instanceof Error ? e.message : 'No se pudo subir el archivo.' }));
    } finally {
      setBusyScene(null);
      onUploadingChange?.(false);
    }
  }

  function setSource(i: number, source: SceneSource) {
    if (source === 'ai' && !aiAvailable) return;
    if (source === 'ai_image' && !aiImageAvailable) return;
    if (source === 'stickman' && !stickmanAvailable) return;
    patch(i, { source });
  }

  function stockForTextOnly() {
    onChange(edits.map((e) => (e.source === 'text' ? { ...e, source: 'stock' as const } : e)));
  }

  const textOnly = edits.filter((e) => e.source === 'text').length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <p className="text-sm text-vf-subtle">Cada escena puede llevar su propia imagen. Si algo no está disponible, se usa texto animado y te lo digo.</p>
        {textOnly > 0 && (
          <button type="button" className={chip(false, disabled)} disabled={disabled} onClick={stockForTextOnly}>
            Stock en las {textOnly} de solo texto
          </button>
        )}
      </div>
      <ol className="space-y-3" aria-label="Escenas del vídeo">
        {scenes.map((sc, i) => {
          const e = edits[i] || { source: 'text' as const };
          return (
            <li key={sc.index} className="rounded-lg border border-white/10 bg-vf-panel p-3 space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-vf-text">Escena {i + 1}</h3>
                <span className="text-xs text-vf-muted">~{Math.round(sc.durationSec)} s</span>
              </div>
              <p className="text-sm text-vf-subtle break-words">{sc.text}</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label={`Fuente de la escena ${i + 1}`}>
                {(Object.keys(SOURCE_LABELS) as SceneSource[]).map((s) => {
                  const Icon = ICONS[s];
                  const off = disabled || (s === 'ai' && !aiAvailable) || (s === 'ai_image' && !aiImageAvailable) || (s === 'stickman' && !stickmanAvailable);
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={e.source === s}
                      disabled={off}
                      title={s === 'ai' && !aiAvailable ? 'No hay ningún motor de IA gratuito conectado' : s === 'ai_image' && !aiImageAvailable ? 'Falta configurar la imagen IA (Cloudflare) en el Gateway o se agotó el cupo de hoy' : s === 'auto' ? 'Prueba en orden: vídeo IA → imagen IA con movimiento → stock → palitos → texto' : s === 'stickman' ? (stickmanAvailable ? 'Personaje de palitos dibujado a mano con el título de la escena (Stickman Video Director, en tu PC)' : 'Falta «Instalar Stickman.bat»') : undefined}
                      className={chip(e.source === s, off)}
                      onClick={() => setSource(i, s)}
                    >
                      <Icon className="w-4 h-4 inline mr-1 -mt-0.5" aria-hidden />
                      {s === 'ai' && !aiAvailable ? 'Vídeo IA (no conectado)' : s === 'ai_image' && !aiImageAvailable ? 'Imagen IA (sin configurar)' : SOURCE_LABELS[s]}
                    </button>
                  );
                })}
              </div>
              {e.source === 'upload' && (
                <div className="flex flex-wrap items-center gap-3">
                  <label className={`${chip(false, disabled || busyScene === i)} inline-flex items-center`}>
                    {busyScene === i ? 'Subiendo…' : e.uploadName ? `Cambiar (${e.uploadName.slice(0, 24)})` : 'Elegir imagen o vídeo'}
                    <input type="file" accept="image/*,video/mp4,video/webm" className="sr-only" disabled={disabled || busyScene === i} onChange={(ev) => void pickFile(i, ev.target.files?.[0])} />
                  </label>
                  {previews.current[i] && <img src={previews.current[i]} alt={`Vista previa de la escena ${i + 1}`} className="h-16 w-auto rounded border border-white/15" />}
                  {e.uploadKind === 'video' && e.uploadName && <span className="text-xs text-vf-muted">Clip: {e.uploadName}</span>}
                </div>
              )}
              {e.source === 'stock' && (
                <div>
                  <label htmlFor={`vf-stock-${i}`} className="block text-xs text-vf-muted">Qué buscar (vacío = el texto de la escena)</label>
                  <input id={`vf-stock-${i}`} value={e.query || ''} maxLength={120} disabled={disabled} onChange={(ev) => patch(i, { query: ev.target.value })} placeholder="p. ej. ciudad de noche" className="w-full min-h-11 rounded-lg bg-vf-card border border-white/15 px-3 text-base focus:outline-none focus:border-vf-accent" />
                  <p className="mt-1 text-xs text-vf-muted">Busca en archivos públicos gratuitos (NASA, Wikimedia) y, si tienes claves gratuitas, Pexels o Pixabay. Se guarda la autoría.</p>
                </div>
              )}
              {(e.source === 'ai' || e.source === 'ai_image' || e.source === 'auto') && (
                <div>
                  <label htmlFor={`vf-ai-${i}`} className="block text-xs text-vf-muted">Cómo debe verse la toma (vacío = el texto de la escena)</label>
                  <input id={`vf-ai-${i}`} value={e.prompt || ''} maxLength={400} disabled={disabled} onChange={(ev) => patch(i, { prompt: ev.target.value })} placeholder="p. ej. dron sobre una ciudad al amanecer" className="w-full min-h-11 rounded-lg bg-vf-card border border-white/15 px-3 text-base focus:outline-none focus:border-vf-accent" />
                  {e.source === 'ai_image' && <p className="mt-1 text-xs text-vf-muted">Genera una imagen con IA y la anima con capas 2.5D en tu equipo. No es vídeo generado por IA.</p>}
                  {e.source === 'auto' && <p className="mt-1 text-xs text-vf-muted">Prueba en orden lo que tengas: vídeo IA en tu GPU, imagen IA con movimiento, stock y, si nada está disponible, texto animado. El resultado te dice qué se usó.</p>}
                </div>
              )}
              {errors[i] && <p role="alert" className="text-xs text-vf-danger">{errors[i]}</p>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// --- VFS Character Selection Bridge ---
import { getActiveCharacterSelection, type VfsActiveCharacterSelection } from '../studio/characterOverlayBridge';

export function readVfsCharacterOverlaySelection(): VfsActiveCharacterSelection {
  return getActiveCharacterSelection();
}

if (typeof window !== 'undefined') {
  window.addEventListener('vfs:character-changed', (ev: Event) => {
    const detail = (ev as CustomEvent).detail;
    (window as unknown as { __VFS_LAST_CHARACTER_SELECTION__?: unknown }).__VFS_LAST_CHARACTER_SELECTION__ = detail;
  });
}
