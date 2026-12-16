import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, GitCompareArrows, RefreshCw } from 'lucide-react';
import { loadGatewayConfig } from '../../studio/gatewayClient.ts';
import { GatewayVideo } from './GatewayVideo.tsx';
import {
  GROUP_LABEL,
  STATE_LABEL,
  checkEngine,
  getComparison,
  listEngines,
  recommendEngines,
  resolveOutputUrl,
  startComparison,
  type ComparisonRow,
  type EngineCatalogItem,
  type EngineGroup,
  type EngineRecommendation,
  getProviderMatrix,
  type ProviderMatrixRow,
} from '../../studio/enginesClient.ts';
import { MAX_COMPARE, allTerminal, pollingSettled, compareGate, groupCounts, isFreeRoute, qcSummary, toggleSelection, whyNotComparable } from '../../studio/enginesView.ts';
import type { AspectRatio } from '../../studio/types.ts';

interface Props {
  aspect: AspectRatio;
  prompt: string;
  durationSec: number;
  negativePrompt?: string;
  /** Abierto desde el inicio (dentro del panel Crear vídeo). */
  defaultOpen?: boolean;
  /** Sin altura máxima propia: la lista usa el scroll de su contenedor. */
  fill?: boolean;
}

const GROUP_STYLE: Record<EngineGroup, string> = {
  conectados_y_probados: 'text-vf-ok border-vf-ok/40',
  preparados_para_conectar: 'text-vf-warn border-vf-warn/40',
  investigados: 'text-vf-subtle border-white/20',
};

const KIND_OPTIONS: Array<[string, string]> = [
  ['t2v', 'Texto a vídeo'],
  ['i2v', 'Imagen a vídeo'],
  ['talking', 'Personaje que habla'],
  ['multishot', 'Varias tomas'],
];

export function EnginesCatalogPanel({ aspect, prompt, durationSec, negativePrompt, defaultOpen = false, fill = false }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [engines, setEngines] = useState<EngineCatalogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState<EngineGroup | 'all'>('all');
  const [freeOnly, setFreeOnly] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [checkMsg, setCheckMsg] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [rows, setRows] = useState<ComparisonRow[]>([]);
  const [compareNote, setCompareNote] = useState<string | null>(null);
  const [recKind, setRecKind] = useState('t2v');
  const [recs, setRecs] = useState<EngineRecommendation[] | null>(null);
  // Una clave de idempotencia por intención del usuario: se reutiliza en reintentos y se renueva al cambiar la selección o el prompt.
  const intentKey = useRef<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listEngines(loadGatewayConfig());
      if (mounted.current) setEngines(list);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'No se pudo leer el catálogo.');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && engines.length === 0 && !loading) void refresh();
  }, [open]);

  useEffect(() => {
    intentKey.current = null;
    setConfirming(false);
  }, [selected, prompt, durationSec, aspect]);

  const counts = groupCounts(engines);
  const visible = engines.filter((e) => (group === 'all' || e.status.group === group) && (!freeOnly || isFreeRoute(e)));
  const gate = compareGate(selected, engines, prompt);

  async function runCheck(id: string) {
    setCheckMsg((m) => ({ ...m, [id]: 'Comprobando (sin generar, sin coste)…' }));
    try {
      const r = await checkEngine(loadGatewayConfig(), id);
      const text = r.checks.map((c) => `${c.provider}: ${c.detail}`).join(' · ') || 'Sin rutas que comprobar.';
      setCheckMsg((m) => ({ ...m, [id]: text }));
      void refresh();
    } catch (e) {
      setCheckMsg((m) => ({ ...m, [id]: e instanceof Error ? e.message : 'Error al comprobar.' }));
    }
  }

  async function runRecommend() {
    setError(null);
    try {
      setRecs(await recommendEngines(loadGatewayConfig(), { kind: recKind, styles: [], budget: 'free_only', limit: 5 }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo recomendar.');
    }
  }

  // `fails` cuenta solo los errores de red CONSECUTIVOS; una consulta correcta lo reinicia (los clips pueden tardar minutos).
  function schedulePoll(cid: string, fails = 0, extra = 0) {
    pollTimer.current = setTimeout(async () => {
      if (!mounted.current) return;
      try {
        const view = await getComparison(loadGatewayConfig(), cid);
        if (!mounted.current) return;
        setRows(view.entries);
        if (view.note) setCompareNote(view.note);
        if (pollingSettled(view.entries, extra)) return;
        schedulePoll(cid, 0, allTerminal(view.entries) ? extra + 1 : extra);
      } catch (e) {
        if (fails >= 5) {
          if (mounted.current) setError(e instanceof Error ? e.message : 'Se perdió la conexión con el Gateway.');
          return;
        }
        schedulePoll(cid, fails + 1, extra);
      }
    }, 4000);
  }

  async function runCompare() {
    if (!gate.ok) return;
    if (!intentKey.current) intentKey.current = `cmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    setComparing(true);
    setError(null);
    setRows([]);
    try {
      const res = await startComparison(
        loadGatewayConfig(),
        { engineIds: selected, prompt: prompt.trim(), aspectRatio: aspect, durationSec, negativePrompt: negativePrompt || undefined },
        intentKey.current
      );
      setRows(res.entries);
      setConfirming(false);
      schedulePoll(res.comparisonId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo iniciar la comparación.');
    } finally {
      setComparing(false);
    }
  }

  return (
    <section className="rounded-md border border-white/[0.08] bg-vf-panel">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-1.5 px-2.5 h-8 text-vf-xs font-semibold text-vf-text cursor-pointer"
        aria-expanded={open}
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <GitCompareArrows className="w-3.5 h-3.5 text-vf-accent" />
        Catálogo de motores y comparación
      </button>

      {open && (
        <div className="px-2.5 pb-2.5 space-y-2.5">
          <p className="text-vf-2xs text-vf-muted leading-snug">
            Aquí ves qué motores están realmente conectados. Un motor solo aparece como «probado» cuando existe un vídeo real verificado por una persona.
            Consultar el catálogo no genera ni cuesta nada.
          </p>

          <ProviderMatrix />

          {error && (
            <p role="alert" className="text-vf-2xs text-vf-danger flex items-start gap-1">
              <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
              <span>{error}</span>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', 'conectados_y_probados', 'preparados_para_conectar', 'investigados'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGroup(g)}
                className={`h-6 px-2 rounded border text-vf-2xs cursor-pointer ${
                  group === g ? 'border-vf-accent bg-vf-accent/15 text-vf-accent' : 'border-white/[0.1] text-vf-subtle'
                }`}
              >
                {g === 'all' ? `Todos (${engines.length})` : `${GROUP_LABEL[g]} (${counts[g]})`}
              </button>
            ))}
            <label className="flex items-center gap-1 text-vf-2xs text-vf-subtle cursor-pointer select-none">
              <input type="checkbox" checked={freeOnly} onChange={(e) => setFreeOnly(e.target.checked)} className="accent-vf-accent" />
              Solo con vía gratuita
            </label>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              className="ml-auto h-6 px-2 rounded border border-white/[0.1] text-vf-2xs text-vf-subtle flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} /> Actualizar
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <select
              aria-label="Tipo de generación para recomendar"
              value={recKind}
              onChange={(e) => setRecKind(e.target.value)}
              className="h-6 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text"
            >
              {KIND_OPTIONS.map(([v, l]) => (
                <option key={v} value={v} className="bg-vf-panel">{l}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void runRecommend()}
              className="h-6 px-2 rounded border border-vf-accent/40 text-vf-2xs text-vf-accent cursor-pointer"
            >
              Recomendar (solo gratis)
            </button>
          </div>
          {recs && (
            <ul className="space-y-1">
              {recs.length === 0 && (
                <li className="text-vf-2xs text-vf-warn">
                  Ningún motor gratuito está conectado ahora mismo. Esto es lo esperado hasta configurar uno.
                </li>
              )}
              {recs.map((r) => (
                <li key={r.engineId} className="text-vf-xs text-vf-text">
                  <span className="font-semibold">{r.name}</span> · {STATE_LABEL[r.state]}
                  {r.reasons.length > 0 && <span className="text-vf-muted"> — {r.reasons.join('; ')}</span>}
                  {r.warnings.map((w) => (
                    <span key={w} className="block text-vf-warn">⚠ {w}</span>
                  ))}
                </li>
              ))}
            </ul>
          )}

          <ul className={`space-y-1 ${fill ? '' : 'max-h-72 overflow-y-auto pr-0.5'}`}>
            {visible.map((e) => {
              const why = whyNotComparable(e);
              const isOpen = expanded === e.id;
              return (
                <li key={e.id} className="rounded border border-white/[0.07] bg-vf-card px-2 py-1.5">
                  <div className="flex items-start gap-1.5">
                    <input
                      type="checkbox"
                      aria-label={`Comparar ${e.name}`}
                      disabled={Boolean(why) || (!selected.includes(e.id) && selected.length >= MAX_COMPARE)}
                      checked={selected.includes(e.id)}
                      onChange={() => setSelected((s) => toggleSelection(s, e.id))}
                      className="mt-0.5 accent-vf-accent cursor-pointer disabled:cursor-not-allowed"
                    />
                    <button
                      type="button"
                      onClick={() => setExpanded(isOpen ? null : e.id)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                      aria-expanded={isOpen}
                    >
                      <span className="block text-vf-xs text-vf-text leading-snug break-words">
                        {e.name} <span className="text-vf-faint">· {e.tier}</span>
                      </span>
                      <span className={`mt-0.5 inline-block px-1.5 rounded border text-vf-2xs ${GROUP_STYLE[e.status.group]}`}>
                        {STATE_LABEL[e.status.state]}
                      </span>
                    </button>
                  </div>
                  {isOpen && (
                    <div className="mt-1.5 space-y-1 text-vf-2xs text-vf-subtle leading-snug">
                      <p>{e.vendor} · {e.resolution} · {e.maxDuration} · {e.license}</p>
                      <p>
                        Acceso: {e.freeAccess || '—'} · Coste: {e.cost || '—'} {e.status.paid && <b className="text-vf-warn">(vía de pago)</b>}
                      </p>
                      <p className="text-vf-muted">{e.status.reason}</p>
                      {why && <p className="text-vf-warn">No se puede usar aún. {why}</p>}
                      {e.notes && <p className="text-vf-muted">{e.notes}</p>}
                      {!why && (
                        <button
                          type="button"
                          onClick={() => void runCheck(e.id)}
                          className="h-6 px-2 rounded border border-white/[0.15] text-vf-2xs cursor-pointer"
                        >
                          Comprobar disponibilidad (sin generar)
                        </button>
                      )}
                      {checkMsg[e.id] && <p className="text-vf-text">{checkMsg[e.id]}</p>}
                    </div>
                  )}
                </li>
              );
            })}
            {!loading && visible.length === 0 && <li className="text-vf-2xs text-vf-muted">No hay motores con ese filtro.</li>}
          </ul>

          <div className="rounded border border-white/[0.08] p-2 space-y-1.5">
            <p className="text-vf-xs font-semibold text-vf-text">
              Misma escena en varios motores ({selected.length}/{MAX_COMPARE})
            </p>
            <p className="text-vf-2xs text-vf-muted">Se usa el prompt, formato ({aspect}) y duración ({durationSec}s) de arriba. Si un motor falla, se muestra el fallo: nunca se sustituye por otro.</p>
            {!gate.ok && selected.length > 0 && <p className="text-vf-2xs text-vf-warn">{gate.reason}</p>}
            {gate.ok && gate.paidEngines.length > 0 && (
              <p className="text-vf-2xs text-vf-warn flex items-start gap-1">
                <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                <span>Incluye vías de pago ({gate.paidEngines.join(', ')}): pueden generar cargos en tu cuenta del proveedor.</span>
              </p>
            )}
            {!confirming ? (
              <button
                type="button"
                disabled={!gate.ok || comparing}
                onClick={() => setConfirming(true)}
                className="w-full h-7 rounded bg-vf-accent disabled:bg-white/10 disabled:text-vf-faint text-vf-on-accent text-vf-xs font-semibold cursor-pointer disabled:cursor-not-allowed"
              >
                Comparar {selected.length || ''} motores
              </button>
            ) : (
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => void runCompare()}
                  disabled={comparing}
                  className="flex-1 h-7 rounded bg-vf-warn text-vf-on-accent text-vf-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {comparing ? 'Enviando…' : 'Confirmar: generar ahora'}
                </button>
                <button type="button" onClick={() => setConfirming(false)} className="h-7 px-2 rounded border border-white/[0.15] text-vf-xs cursor-pointer">
                  Cancelar
                </button>
              </div>
            )}

            {rows.length > 0 && (
              <div className="grid grid-cols-1 gap-2 pt-1">
                {rows.map((r) => {
                  const url = resolveOutputUrl(loadGatewayConfig(), r.outputUrl);
                  const name = engines.find((e) => e.id === r.engineId)?.name || r.engineId;
                  return (
                    <div key={r.engineId} className="rounded border border-white/[0.08] p-1.5 space-y-1">
                      <p className="text-vf-xs text-vf-text font-semibold">
                        {name} <span className="font-normal text-vf-muted">· {r.status}{typeof r.progress === 'number' ? ` ${Math.round(r.progress)}%` : ''}</span>
                      </p>
                      {url && r.status === 'completed' && <GatewayVideo url={url} />}
                      {r.status === 'completed' && <p className="text-vf-2xs text-vf-muted">{qcSummary(r.qc)}</p>}
                      {r.error && <p className="text-vf-2xs text-vf-danger">{r.error}</p>}
                    </div>
                  );
                })}
                {compareNote && <p className="text-vf-2xs text-vf-muted">{compareNote}</p>}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}


const ADAPTER_LABEL: Record<ProviderMatrixRow['adapter'], string> = {
  directo: 'Adaptador propio',
  via_agregador: 'Vía agregador',
  solo_gpu_propia: 'Solo GPU propia (ComfyUI)',
  sin_adaptador: 'Sin adaptador',
};

/** Proveedores externos: estados reales por niveles. Nada aquí autentica ni genera (presupuesto 0 USD). */
function ProviderMatrix() {
  const [rows, setRows] = useState<ProviderMatrixRow[] | null>(null);
  const [allowPaid, setAllowPaid] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getProviderMatrix(loadGatewayConfig())
      .then((r) => { if (alive) { setRows(r.providers); setAllowPaid(r.allowPaid); } })
      .catch((e) => { if (alive) setErr(e instanceof Error ? e.message : 'No disponible'); });
    return () => { alive = false; };
  }, []);
  if (err) return <p className="text-vf-2xs text-vf-faint">Proveedores externos: {err}</p>;
  if (!rows) return <p className="text-vf-2xs text-vf-faint">Cargando proveedores…</p>;
  const tick = (v: boolean) => (v ? '✓' : '—');
  return (
    <details className="rounded-md border border-white/[0.08] bg-vf-card">
      <summary className="px-2.5 h-8 flex items-center text-vf-xs font-semibold text-vf-text cursor-pointer">
        Proveedores de vídeo externos ({rows.length}) · {allowPaid ? 'gasto autorizado en el Gateway' : 'de pago BLOQUEADOS (0 USD)'}
      </summary>
      <div className="overflow-x-auto px-2.5 pb-2.5">
        <table className="w-full text-vf-2xs text-vf-subtle">
          <thead className="text-vf-muted">
            <tr><th className="text-left py-1">Proveedor</th><th className="text-left">Integración</th><th>Clave</th><th>Autenticado</th><th>Generación real</th><th className="text-left">Notas</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-white/[0.06] align-top">
                <td className="py-1 pr-2"><a href={r.docs} target="_blank" rel="noreferrer" className="text-vf-accent hover:underline">{r.label}</a></td>
                <td className="pr-2">{ADAPTER_LABEL[r.adapter]}{r.via.length ? ` (${r.via.join(', ')})` : ''}</td>
                <td className="text-center">{tick(r.keyPresent)}</td>
                <td className="text-center">{tick(r.authVerified)}</td>
                <td className="text-center">{tick(r.generationValidated)}</td>
                <td className="pl-2">{r.blockedByBudget ? 'De pago: bloqueado. ' : ''}{r.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
