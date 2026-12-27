import { useEffect, useState } from 'react';
import { ListChecks, Plus, Trash2 } from 'lucide-react';
import { interpretBrief } from '../studio/enginesClient.ts';
import { VfsGuide } from './VfsGuide.tsx';
import type { GatewayConfig } from '../studio/gatewayClient.ts';
import { MAX_BRIEF_CHARS, SOURCE_LABELS, addScene, briefSummary, editScene, parseStoredBrief, removeScene, tooShort, type BriefSource, type VideoBrief } from '../studio/videoBrief.ts';

export interface BriefValue { text: string; brief?: VideoBrief }
interface Props {
  value: BriefValue;
  getConfig: () => GatewayConfig;
  online: boolean;
  disabled?: boolean;
  purpose?: string;
  onChange: (next: BriefValue) => void;
  /** Recién entendidas: quien lo usa pone el formato y la finalidad que pidió la persona. */
  onUnderstood?: (brief: VideoBrief) => void;
}

const DRAFT_KEY = 'vf_brief_draft';
/** Instrucciones compartidas por el Modo fácil y el Modo IA: al cambiar de modo no hay que escribirlas otra vez. */
export function useBriefDraft(): [BriefValue, (next: BriefValue) => void] {
  const [value, setValue] = useState<BriefValue>(() => {
    try {
      const o = JSON.parse(window.localStorage.getItem(DRAFT_KEY) || 'null') as { text?: unknown; brief?: unknown } | null;
      const brief = parseStoredBrief(o?.brief);
      return { text: typeof o?.text === 'string' ? o.text.slice(0, MAX_BRIEF_CHARS) : '', ...(brief ? { brief } : {}) };
    } catch { return { text: '' }; }
  });
  useEffect(() => { try { window.localStorage.setItem(DRAFT_KEY, JSON.stringify(value)); } catch { /* sin almacenamiento */ } }, [value]);
  return [value, setValue];
}

const EXAMPLE = 'Haz un vídeo de 30 segundos sobre un faro abandonado. Empieza diciendo: «Nadie sube al faro después de las tres». Mientras, que se vea el mar de noche. Luego un pescador sube la escalera con una linterna y cuenta que la luz se encendió sola. Tono de misterio, voz grave, sin música alegre. Termina con una pregunta.';
const field = 'w-full rounded-md bg-vf-card border border-white/[0.14] px-2 py-1.5 text-sm text-vf-text focus:outline-none focus:border-vf-accent resize-y';

/** «Con instrucciones»: explica el vídeo, mira cómo lo entendió VFS y corrígelo antes de crearlo. */
export function BriefEditor({ value, getConfig, online, disabled = false, purpose, onChange, onUnderstood }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { text, brief } = value;
  const off = disabled || busy;
  const set = (next: VideoBrief) => onChange({ text, brief: next });

  async function understand() {
    setBusy(true); setError(null);
    try {
      const next = await interpretBrief(getConfig(), text, purpose);
      onChange({ text, brief: next });
      onUnderstood?.(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron entender las instrucciones.');
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-2.5">
      <VfsGuide disabled={off} onUseExample={(t) => onChange({ text: t })} />
      <textarea aria-label="Tus instrucciones" rows={7} maxLength={MAX_BRIEF_CHARS} value={text} disabled={off} onChange={(e) => onChange({ text: e.target.value, ...(brief ? { brief } : {}) })}
        placeholder={`Explica el vídeo con tus palabras: qué debe decir, qué se debe ver, el tono y cómo termina.\n\n${EXAMPLE}`} className={field} />
      <button type="button" disabled={off || !online || text.trim().length < 15} onClick={() => void understand()}
        className="w-full min-h-9 rounded-md bg-vf-card hover:bg-vf-raised border border-vf-accent/50 disabled:opacity-50 disabled:cursor-not-allowed text-vf-text text-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer">
        <ListChecks className="w-4 h-4" aria-hidden />{busy ? 'Leyendo tus instrucciones…' : brief ? 'Volver a leer las instrucciones' : 'Preparar las escenas'}
      </button>
      {error && <p role="alert" className="text-xs text-vf-warn">{error}</p>}
      {brief && (
        <div className="space-y-2" aria-label="Así lo entendí">
          <p className="text-sm font-semibold text-vf-text">Así lo entendí: revisa y cambia lo que quieras</p>
          <ul className="flex flex-wrap gap-1 text-xs text-vf-subtle">{briefSummary(brief).map((s) => <li key={s} className="rounded bg-white/[0.06] px-1.5 py-0.5">{s}</li>)}</ul>
          {brief.notes.map((n) => <p key={n} className="text-xs text-vf-warn">{n}</p>)}
          <ol className="space-y-2">
            {brief.scenes.map((s, i) => (
              <li key={i} className="rounded-lg border border-white/10 bg-black/10 p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-vf-subtle">Escena {i + 1}</span>
                  {brief.scenes.length > 1 && <button type="button" disabled={off} aria-label={`Quitar la escena ${i + 1}`} onClick={() => set(removeScene(brief, i))} className="p-1 text-vf-muted hover:text-vf-text cursor-pointer"><Trash2 className="w-3.5 h-3.5" aria-hidden /></button>}
                </div>
                <label className="block text-xs text-vf-muted">Dice
                  <textarea rows={2} maxLength={600} value={s.say} disabled={off} onChange={(e) => set(editScene(brief, i, { say: e.target.value }))} className={`${field} mt-0.5`} />
                </label>
                {tooShort(brief, i) && <p className="text-xs text-amber-300">Frase muy corta: compartirá imagen con la escena de al lado.</p>}
                {s.source !== 'texto' && (
                  <label className="block text-xs text-vf-muted">Se ve
                    <textarea rows={2} maxLength={400} value={s.show} disabled={off} placeholder="Vacío: lo elige el Director" onChange={(e) => set(editScene(brief, i, { show: e.target.value }))} className={`${field} mt-0.5`} />
                  </label>
                )}
                <label className="flex items-center gap-2 text-xs text-vf-muted">Imagen
                  <select value={s.source} disabled={off} onChange={(e) => set(editScene(brief, i, { source: e.target.value as BriefSource }))} className="flex-1 min-w-0 rounded-md bg-vf-card border border-white/[0.14] px-2 py-1 text-xs text-vf-text">
                    {(Object.keys(SOURCE_LABELS) as BriefSource[]).map((k) => <option key={k} value={k}>{SOURCE_LABELS[k]}</option>)}
                  </select>
                </label>
              </li>
            ))}
          </ol>
          {brief.scenes.length < 15 && <button type="button" disabled={off} onClick={() => set(addScene(brief))} className="text-xs text-vf-subtle hover:text-vf-text flex items-center gap-1 cursor-pointer min-h-8"><Plus className="w-3.5 h-3.5" aria-hidden />Añadir escena</button>}
        </div>
      )}
    </div>
  );
}
