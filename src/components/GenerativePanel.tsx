import { useState } from 'react';
import { Download, FileArchive, Wand2 } from 'lucide-react';
import { getGenerativePack, importGenerativeClips, type GenerativeSceneView } from '../studio/enginesClient.ts';
import type { GatewayConfig } from '../studio/gatewayClient.ts';
import { applyImportedClips, type SceneEdit } from '../studio/createVideoView.ts';
import { button } from '../ui/styles.ts';
const btn = (off = false) => button('secondary', off);

interface Props {
  script: string;
  aspect: '9:16' | '16:9';
  mood: string;
  sceneCount: number;
  edits: SceneEdit[];
  onEdits: (next: SceneEdit[]) => void;
  disabled: boolean;
  getConfig: () => GatewayConfig;
}


const MAX_ZIP = 20 * 1024 * 1024;

async function toBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Ruta gratuita a vídeo GENERATIVO: prompts → cuaderno de Kaggle → importar el .zip de clips. Honesta sobre lo que no está probado. */
export function GenerativePanel({ script, aspect, mood, sceneCount, edits, onEdits, disabled, getConfig }: Props) {
  const [scenes, setScenes] = useState<GenerativeSceneView[]>([]);
  const [prompts, setPrompts] = useState<string[]>([]);
  const [busy, setBusy] = useState<'pack' | 'nb' | 'import' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function prepare() {
    setBusy('pack'); setMsg(null);
    try {
      const r = await getGenerativePack(getConfig(), { script, aspectRatio: aspect, visualMood: mood });
      setScenes(r.scenes); setPrompts(r.scenes.map((s) => s.visual));
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'No se pudo preparar el paquete.' }); }
    finally { setBusy(null); }
  }

  async function downloadNotebook() {
    setBusy('nb'); setMsg(null);
    try {
      const r = await getGenerativePack(getConfig(), { script, aspectRatio: aspect, visualMood: mood, prompts });
      const url = URL.createObjectURL(new Blob([JSON.stringify(r.notebook)], { type: 'application/x-ipynb+json' }));
      const a = document.createElement('a'); a.href = url; a.download = 'vfs_kaggle_clips.ipynb'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setMsg({ ok: true, text: 'Cuaderno descargado. Súbelo a Kaggle (File → Import Notebook).' });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'No se pudo generar el cuaderno.' }); }
    finally { setBusy(null); }
  }

  async function importZip(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_ZIP) { setMsg({ ok: false, text: `El .zip pesa ${(file.size / 1048576).toFixed(0)} MB; el máximo es 20 MB. Genera menos escenas por tanda o usa «Mi imagen o clip» por escena.` }); return; }
    setBusy('import'); setMsg(null);
    try {
      const r = await importGenerativeClips(getConfig(), { script, aspectRatio: aspect, visualMood: mood, zipBase64: await toBase64(file) });
      onEdits(applyImportedClips(edits.length === sceneCount ? edits : Array.from({ length: sceneCount }, (_, i) => edits[i] ?? { source: 'text' as const }), r.clips));
      const got = r.clips.map((c) => c.scene).join(', ');
      setMsg({ ok: true, text: `Importados los clips de las escenas ${got}.${r.missing.length ? ` Sin clip: ${r.missing.join(', ')} (elige tú qué usar en ellas, p. ej. «Automático»).` : ''}${r.ignored.length ? ` Ignorados: ${r.ignored.slice(0, 3).join('; ')}.` : ''}` });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'No se pudo importar el .zip.' }); }
    finally { setBusy(null); }
  }

  const off = disabled || busy !== null || !script.trim();
  return (
    <details className="rounded-lg border border-white/10 p-3 text-sm">
      <summary className="cursor-pointer min-h-8 font-semibold text-vf-text"><Wand2 className="w-4 h-4 inline mr-1 -mt-0.5" aria-hidden />Vídeo generativo con IA gratis (Kaggle) · borrador sin probar</summary>
      <div className="mt-3 space-y-3 text-vf-subtle">
        <p className="text-xs text-vf-warn">Esta ruta genera un clip con IA por escena en la GPU gratuita de Kaggle (tu cuenta). El cuaderno <b>no se ha ejecutado nunca</b> en una GPU: puede pedir ajustes la primera vez. Los clips importados se etiquetan como vídeo generado por IA.</p>
        <ol className="list-decimal pl-5 text-xs space-y-1">
          <li>Prepara el cuaderno y revisa los prompts (en inglés; los marcados necesitan tu ojo).</li>
          <li>En kaggle.com: New Notebook → File → Import Notebook; <b>Accelerator = GPU</b>, <b>Internet = On</b>; Run All.</li>
          <li>Descarga <code>vfs_clips.zip</code> (pestaña Output) e impórtalo aquí. Luego produce el vídeo como siempre.</li>
        </ol>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn(off)} disabled={off} onClick={() => void prepare()}>{busy === 'pack' ? 'Preparando…' : '1 · Preparar prompts'}</button>
          <button type="button" className={btn(off || scenes.length === 0)} disabled={off || scenes.length === 0} onClick={() => void downloadNotebook()}><Download className="w-4 h-4 inline mr-1" aria-hidden />{busy === 'nb' ? 'Generando…' : '2 · Descargar cuaderno'}</button>
          <label className={`${btn(off)} inline-flex items-center`}>
            <FileArchive className="w-4 h-4 inline mr-1" aria-hidden />{busy === 'import' ? 'Importando…' : '3 · Importar vfs_clips.zip'}
            <input type="file" accept=".zip,application/zip" className="sr-only" disabled={off} onChange={(ev) => { void importZip(ev.target.files?.[0]); ev.target.value = ''; }} />
          </label>
        </div>
        {scenes.length > 0 && (
          <ol className="space-y-2" aria-label="Prompts visuales por escena">
            {scenes.map((s, i) => (
              <li key={s.index}>
                <label htmlFor={`vf-gp-${i}`} className="block text-xs text-vf-muted">Escena {s.index} · {Math.round(s.durationSec)} s · «{s.text.slice(0, 60)}»{s.needsReview && prompts[i] === s.visual ? ' — ⚠ revisa este prompt' : ''}</label>
                <textarea id={`vf-gp-${i}`} rows={2} maxLength={600} value={prompts[i] ?? ''} onChange={(ev) => setPrompts((p) => p.map((x, k) => (k === i ? ev.target.value : x)))} className="w-full rounded-lg bg-vf-card border border-white/15 px-3 py-2 text-sm focus:outline-none focus:border-vf-accent" />
              </li>
            ))}
          </ol>
        )}
        {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-xs ${msg.ok ? 'text-vf-ok' : 'text-vf-danger'}`}>{msg.text}</p>}
      </div>
    </details>
  );
}
