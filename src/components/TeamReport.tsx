import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, Wrench } from 'lucide-react';
import { inspectJob, postForJob, type AgentNoteView, type PostSuggestionView } from '../studio/enginesClient.ts';
import { loadGatewayConfig, type GatewayConfig } from '../studio/gatewayClient.ts';
import { teamReportLines, type AgentsRunView, type InspectionReport } from '../studio/teamReport.ts';
import { button } from '../ui/styles.ts';

const btn = button('secondary');

export type InspectionStatus = 'idle' | 'loading' | 'ready' | 'unavailable';
interface InspectionState { status: InspectionStatus; inspection?: InspectionReport }

/** Pide el informe del Inspector UNA vez por trabajo terminado (re-renders y sondeos no repiten la llamada). Si falla: «no disponible»; el vídeo sigue usable. */
export function useJobInspection(getCfg: () => GatewayConfig, jobId: string | null): InspectionState & { jobId: string | null } {
  const [results, setResults] = useState<Record<string, InspectionState>>({});
  const asked = useRef<Set<string>>(new Set());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!jobId || asked.current.has(jobId)) return;
    asked.current.add(jobId);
    setResults((r) => ({ ...r, [jobId]: { status: 'loading' } }));
    inspectJob(getCfg(), jobId)
      .then((inspection) => { if (mounted.current) setResults((r) => ({ ...r, [jobId]: { status: 'ready', inspection } })); })
      .catch(() => { if (mounted.current) setResults((r) => ({ ...r, [jobId]: { status: 'unavailable' } })); });
    // getCfg es estable (lee un ref); solo cuenta el id del trabajo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);
  const cur = jobId ? results[jobId] : undefined;
  return { jobId, status: cur?.status ?? 'idle', inspection: cur?.inspection };
}

export interface TeamReportJob {
  agents?: AgentNoteView[];
  agentsRun?: AgentsRunView;
  character?: { note?: string };
  inspection?: InspectionReport;
  inspectionStatus?: InspectionStatus;
}

const SEVERITY: Record<'low' | 'medium' | 'high', string> = { low: 'leve', medium: 'media', high: 'alta' };

interface Props {
  job: TeamReportJob;
  onFix: () => void;
  autoFix: boolean;
  /** Sin esta función no se muestra la casilla «Corregir automáticamente» (Modo IA no re-renderiza solo). */
  onAutoFixChange?: (v: boolean) => void;
  fixBusy?: boolean;
  /** Mensaje tras pulsar el botón (p. ej. «ya se corrigió una vez»). */
  fixNote?: string | null;
  fixLabel?: string;
  /** Solo informa: sin botón de corregir (el Modo director ya aplicó la corrección automática). */
  readOnly?: boolean;
  /** Vídeo terminado: debajo sale el texto listo para publicarlo. */
  publishJobId?: string | null;
}

export function TeamReport({ job, onFix, autoFix, onAutoFixChange, fixBusy = false, fixNote, fixLabel = 'Corregir con el Inspector', readOnly = false, publishJobId }: Props) {
  const lines = teamReportLines(job);
  const ins = job.inspection;
  const fixable = Boolean(ins && !ins.passed && ins.issues.some((i) => i.fix !== 'none'));
  const status = job.inspectionStatus ?? (ins ? 'ready' : 'idle');
  if (lines.length === 0 && status === 'idle') return null;
  return (
    <section className="rounded-xl border border-white/10 bg-vf-card p-3 text-sm space-y-2" aria-label="Informe del equipo">
      <h3 className="font-semibold"><ClipboardCheck className="w-4 h-4 inline mr-1 -mt-0.5" aria-hidden />Informe del equipo</h3>
      <ul className="space-y-1">
        {lines.map((l, i) => (
          <li key={`${l.who}-${i}`}>
            <b>{l.who}</b> <span className="text-xs rounded px-1.5 py-0.5 bg-white/10 text-vf-subtle">{l.source}</span> <span className="text-vf-subtle">{l.text}</span>
          </li>
        ))}
        {status === 'loading' && <li className="text-xs text-vf-muted" role="status">El Inspector está revisando el vídeo…</li>}
        {status === 'unavailable' && <li className="text-xs text-vf-muted"><b>Inspector</b> no disponible. Tu vídeo sigue listo para usar.</li>}
      </ul>
      {ins && ins.issues.length > 0 && (
        <ul className="space-y-1 list-disc pl-4 text-xs text-vf-subtle" aria-label="Problemas encontrados">
          {ins.issues.map((i, k) => <li key={k}>{i.scene >= 0 ? `Escena ${i.scene + 1}` : 'Vídeo'} · {SEVERITY[i.severity]}: {i.detail}</li>)}
        </ul>
      )}
      {fixable && !readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={`${btn} border-vf-accent text-vf-accent`} disabled={fixBusy} onClick={onFix}>
            <Wrench className="w-4 h-4 inline mr-1" aria-hidden />{fixBusy ? 'Corrigiendo…' : fixLabel}
          </button>
          {onAutoFixChange && (
            <label className="flex items-center gap-2 text-xs cursor-pointer min-h-8">
              <input type="checkbox" checked={autoFix} onChange={(e) => onAutoFixChange(e.target.checked)} className="w-4 h-4 accent-vf-accent" />
              Corregir automáticamente
            </label>
          )}
        </div>
      )}
      {fixNote && <p role="status" className="text-xs text-vf-warn">{fixNote}</p>}
      {publishJobId && <PostCard jobId={publishJobId} />}
    </section>
  );
}

/** Texto para publicar en Reels, TikTok o Shorts, con botón de copiar. Se pide una vez por vídeo. */
function PostCard({ jobId }: { jobId: string }) {
  const [post, setPost] = useState<PostSuggestionView | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    setState('loading'); setPost(null); setCopied(false);
    postForJob(loadGatewayConfig(), jobId).then((p) => { if (alive) { setPost(p); setState('ready'); } }).catch(() => { if (alive) setState('error'); });
    return () => { alive = false; };
  }, [jobId]);
  if (state === 'error') return null;
  return (
    <div className="rounded-lg border border-white/10 p-2 space-y-1.5" aria-label="Texto para publicar">
      <p className="text-xs font-semibold">Texto para publicar {post?.source === 'reglas' && <span className="font-normal text-vf-muted">(sin IA: revísalo)</span>}</p>
      {state === 'loading' ? <p className="text-xs text-vf-muted" role="status">Escribiendo el texto de la publicación…</p> : (
        <>
          <textarea readOnly value={post!.caption} rows={7} className="w-full rounded-md bg-black/20 border border-white/10 p-2 text-xs text-vf-subtle resize-y" onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className={btn} onClick={() => { void navigator.clipboard?.writeText(post!.caption).then(() => setCopied(true)).catch(() => setCopied(false)); }}>{copied ? 'Copiado' : 'Copiar texto'}</button>
          {post!.fiction && <p className="text-xs text-vf-muted">Lleva el aviso de ficción: la historia cuenta hechos inventados.</p>}
        </>
      )}
    </div>
  );
}
