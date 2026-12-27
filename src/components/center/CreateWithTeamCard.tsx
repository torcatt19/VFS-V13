import { useEffect, useState } from 'react';
import { Clapperboard, PenLine } from 'lucide-react';
import { BriefEditor } from '../BriefEditor.tsx';
import { CharacterPicker } from '../CharacterPicker.tsx';
import { loadGatewayConfig } from '../../studio/gatewayClient.ts';
import { BRIEF_KEY, parseBriefDraft, type DirectorBriefDraft } from '../../studio/directorMode.ts';
import { PREFS_CHANGED_EVENT, loadSharedCreatePrefs, patchSharedCreatePrefs, type SharedCreatePrefs } from '../../studio/sharedCreatePrefs.ts';
import type { AspectRatio } from '../../studio/types.ts';
import { MAX_BRIEF_CHARS, briefReady } from '../../studio/videoBrief.ts';

interface Props {
  aspect: AspectRatio;
  busyAction: string | null;
  online: boolean;
  onAspectChange: (aspect: AspectRatio) => void;
  /** Escribe el guion y lo devuelve, sin producir. */
  onWriteScript: (idea: string) => Promise<string | null>;
  onCreate: (draft: DirectorBriefDraft) => Promise<void>;
}

const readDraft = (): DirectorBriefDraft => { try { return parseBriefDraft(window.localStorage.getItem(BRIEF_KEY)); } catch { return parseBriefDraft(null); } };

/** Entrada principal del Modo director: idea o guion propio, y el mismo equipo de agentes que el Modo fácil. */
export function CreateWithTeamCard({ aspect, busyAction, online, onAspectChange, onWriteScript, onCreate }: Props) {
  const [draft, setDraft] = useState<DirectorBriefDraft>(readDraft);
  const [prefs, setPrefs] = useState<SharedCreatePrefs>(() => loadSharedCreatePrefs());
  useEffect(() => { try { window.localStorage.setItem(BRIEF_KEY, JSON.stringify(draft)); } catch { /* sin almacenamiento */ } }, [draft]);
  useEffect(() => {
    const on = () => setPrefs(loadSharedCreatePrefs());
    window.addEventListener(PREFS_CHANGED_EVENT, on);
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, on);
  }, []);
  const busy = busyAction === 'produce_auto' || busyAction === 'script';
  const ready = online && !busy && (draft.kind === 'brief' ? briefReady(draft.brief ?? null) : draft.text.trim().length >= (draft.kind === 'idea' ? 8 : 20));
  const tab = (on: boolean) => `flex-1 h-8 rounded-md text-vf-xs font-semibold cursor-pointer ${on ? 'bg-vf-accent text-vf-on-accent' : 'text-vf-subtle hover:text-vf-text'}`;
  const check = (key: 'useAgents' | 'socialFinish' | 'autoFix', label: string, off = false) => (
    <label className={`flex items-center gap-2 text-vf-xs ${off ? 'text-vf-faint' : 'text-vf-text cursor-pointer'}`}>
      <input type="checkbox" disabled={off} checked={prefs[key] && !off} onChange={(e) => setPrefs(patchSharedCreatePrefs({ [key]: e.target.checked }))} className="w-4 h-4 accent-vf-accent" />{label}
    </label>
  );
  return (
    <section aria-label="Crear vídeo con el equipo" className="rounded-lg border border-vf-accent/40 bg-vf-accent/[0.07] p-3 space-y-2.5">
      <h3 className="text-vf-sm font-bold text-white">Crear vídeo completo</h3>
      <div role="tablist" aria-label="Qué tienes" className="flex gap-1 p-0.5 rounded-lg bg-vf-card border border-white/[0.08]">
        <button type="button" role="tab" aria-selected={draft.kind === 'idea'} className={tab(draft.kind === 'idea')} onClick={() => setDraft((d) => ({ ...d, kind: 'idea' }))}>Tengo una idea</button>
        <button type="button" role="tab" aria-selected={draft.kind === 'script'} className={tab(draft.kind === 'script')} onClick={() => setDraft((d) => ({ ...d, kind: 'script' }))}>Tengo el guion</button>
        <button type="button" role="tab" aria-selected={draft.kind === 'brief'} className={tab(draft.kind === 'brief')} onClick={() => setDraft((d) => ({ ...d, kind: 'brief', text: d.text.slice(0, MAX_BRIEF_CHARS) }))}>Instrucciones</button>
      </div>
      {draft.kind === 'brief' ? (
        <BriefEditor value={draft} getConfig={loadGatewayConfig} online={online} disabled={busy} onChange={(v) => setDraft({ kind: 'brief', ...v })}
          onUnderstood={(b) => { if (b.platform) onAspectChange(b.platform === 'horizontal' ? '16:9' : '9:16'); }} />
      ) : (<>
      <label htmlFor="vf-team-text" className="sr-only">{draft.kind === 'idea' ? 'Tu idea' : 'Tu guion'}</label>
      <textarea
        id="vf-team-text"
        rows={draft.kind === 'idea' ? 3 : 7}
        maxLength={12000}
        value={draft.text}
        disabled={busy}
        onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))}
        placeholder={draft.kind === 'idea' ? 'Ej.: un pueblo donde nadie puede dormir después de las 3' : 'Pega aquí el texto exacto que dirá la voz'}
        className="w-full rounded-md bg-vf-card border border-white/[0.12] p-2 text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent resize-y"
      />
      </>)}
      <div className="flex gap-1" role="group" aria-label="Formato">
        {(['9:16', '16:9'] as const).map((a) => (
          <button key={a} type="button" aria-pressed={aspect === a} disabled={busy} onClick={() => onAspectChange(a)} className={`flex-1 h-8 rounded-md border text-vf-xs font-semibold cursor-pointer ${aspect === a ? 'border-vf-accent bg-vf-accent/20 text-white' : 'border-white/[0.1] bg-vf-card text-vf-subtle'}`}>
            {a === '9:16' ? 'Vertical 9:16' : 'Horizontal 16:9'}
          </button>
        ))}
      </div>
      <div className="space-y-1.5">
        {check('useAgents', 'Equipo de agentes (Director, Productor, Inspector)')}
        {check('autoFix', 'Que el Inspector corrija lo que falle', !prefs.useAgents)}
        {check('socialFinish', aspect === '9:16' ? 'Acabado profesional para redes' : 'Acabado para redes (solo vertical)', aspect !== '9:16')}
      </div>
      <details className="text-vf-xs text-vf-subtle">
        <summary className="cursor-pointer py-1">Personaje</summary>
        <div className="pt-1.5"><CharacterPicker cfg={loadGatewayConfig()} compact disabled={busy} /></div>
      </details>
      {draft.kind === 'idea' && (
        <button
          type="button"
          disabled={!ready}
          onClick={() => { void onWriteScript(draft.text).then((text) => { if (text) setDraft({ kind: 'script', text }); }); }}
          className="w-full h-8 rounded-md bg-vf-card hover:bg-vf-raised border border-white/[0.14] disabled:opacity-50 text-vf-text text-vf-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <PenLine className="w-3.5 h-3.5" aria-hidden />{busyAction === 'script' ? 'Escribiendo…' : 'Escribir el guion para revisarlo'}
        </button>
      )}
      <button
        type="button"
        disabled={!ready}
        onClick={() => void onCreate(draft)}
        className="w-full h-10 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Clapperboard className="w-4 h-4" aria-hidden />{busyAction === 'produce_auto' ? 'Creando tu vídeo…' : 'Crear vídeo'}
      </button>
      {!online && <p className="text-vf-2xs text-vf-warn">La Gateway no está conectada o falta la licencia: mira «Gateway local» abajo a la izquierda.</p>}
    </section>
  );
}
