import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadGatewayConfig, type GatewayConfig } from '../../studio/gatewayClient.ts';
import { AGENT_IDS, AGENT_NAME, STAGE_LABEL, STAGE_ORDER, STATE_LABEL, effectiveAgentState, type ActivityEvent, type AgentId } from '../../studio/agentActivity.ts';
import { useAgentActivity, type ActivityConnection } from '../../hooks/useAgentActivity.ts';
import { AgentOrb, AgentStation } from './AgentStation.tsx';
import './controlRoom.css';

const UI_KEY = 'vf_control_room_ui';
/** Centro de cada estación sobre el raíl (cuatro columnas iguales). */
const STATION_X: Record<AgentId, string> = { director: '12.5%', producer: '37.5%', inspector: '62.5%', guardian: '87.5%' };
const HINT: Record<ActivityConnection, string> = {
  connecting: 'Conectando con el Gateway…',
  live: '',
  polling: '',
  offline: 'El Gateway no responde. Vuelvo a intentarlo solo.',
  outdated: 'El Gateway todavía no tiene la sala de control: reinícialo para verla en vivo.',
  'no-license': 'Guarda tu licencia en Ajustes para ver trabajar a los agentes.',
};

function readExpanded(): boolean {
  try { return (JSON.parse(window.localStorage.getItem(UI_KEY) || '{}') as { expanded?: unknown }).expanded === true; } catch { return false; }
}
function saveExpanded(expanded: boolean): void {
  try { window.localStorage.setItem(UI_KEY, JSON.stringify({ expanded })); } catch { /* sin almacenamiento */ }
}
const sameCfg = (a: GatewayConfig, b: GatewayConfig) => a.baseUrl === b.baseUrl && a.token === b.token;
const clock = (iso: string) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''; };
const who = (e: ActivityEvent) => (e.agent ? AGENT_NAME[e.agent] : e.stage ? STAGE_LABEL[e.stage] : 'Sistema');

/** «Sala de control»: los agentes trabajando en vivo. Plegada es un chip abajo a la derecha; «⤢» la abre a pantalla completa. */
export function ControlRoom() {
  const [cfg, setCfg] = useState<GatewayConfig>(() => loadGatewayConfig());
  const [expanded, setExpanded] = useState<boolean>(() => readExpanded());
  const [selected, setSelected] = useState<AgentId | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { state, connection } = useAgentActivity(cfg);

  // La licencia o la URL pueden cambiar en Ajustes (o en otra pestaña): se releen sin recargar.
  useEffect(() => {
    const reread = () => setCfg((prev) => { const next = loadGatewayConfig(); return sameCfg(prev, next) ? prev : next; });
    const t = window.setInterval(() => { reread(); setNow(Date.now()); }, 5_000);
    window.addEventListener('storage', reread);
    return () => { window.clearInterval(t); window.removeEventListener('storage', reread); };
  }, []);
  // Cada evento nuevo refresca el reloj (estado «en reposo» tras 90 s sin noticias, luz del último paso de trabajo).
  useEffect(() => { setNow(Date.now()); }, [state.lastSeq]);

  const toggle = useCallback(() => setExpanded((v) => { saveExpanded(!v); return !v; }), []);
  // Vista completa = modal: la página de debajo no se desplaza ni enseña sus barras (horizontal incluida) por encima.
  useEffect(() => {
    if (!expanded) return;
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => { root.style.overflow = prev; };
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { saveExpanded(false); setExpanded(false); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  const live = connection === 'live' || connection === 'polling';
  const badge = <span className="vfcr-badge" data-live={live}>{live ? '● en vivo' : '○ sin conexión'}</span>;
  const states = Object.fromEntries(AGENT_IDS.map((a) => [a, effectiveAgentState(state.agents[a], now)])) as Record<AgentId, ReturnType<typeof effectiveAgentState>>;
  const lastEvent = state.log[state.log.length - 1];
  const hint = HINT[connection];
  const toggleBtn = (
    <button type="button" className="vfcr-toggle" onClick={toggle} aria-label={expanded ? 'Plegar la sala de control' : 'Abrir la sala de control a pantalla completa'} title={expanded ? 'Plegar' : 'Pantalla completa'}>⤢</button>
  );

  if (!expanded) {
    return createPortal(
      <section className="vfcr vfcr-chip" aria-label="Sala de control">
        <div className="vfcr-chip-head">
          <h2 className="vfcr-title">Sala de control</h2>
          {badge}
          <span className="vfcr-spacer" />
          {toggleBtn}
        </div>
        <div className="vfcr-mini">
          {AGENT_IDS.map((a) => (
            <button key={a} type="button" className="vfcr-mini-st" onClick={() => { setSelected(a); saveExpanded(true); setExpanded(true); }} aria-label={`${AGENT_NAME[a]}: ${STATE_LABEL[states[a]]}`} title={`${AGENT_NAME[a]}: ${STATE_LABEL[states[a]]}`}>
              <AgentOrb agent={a} state={states[a]} />
              <span className="vfcr-mini-name">{AGENT_NAME[a]}</span>
            </button>
          ))}
        </div>
        {hint && !live ? <p className="vfcr-hint">{hint}</p>
          : lastEvent ? <p className="vfcr-ticker" title={lastEvent.text}><b>{who(lastEvent)}</b> {lastEvent.text}</p>
          : <p className="vfcr-hint">El equipo espera. Cuando crees un vídeo los verás trabajar aquí.</p>}
      </section>,
      document.body,
    );
  }

  const lastHandoff = state.handoffs[state.handoffs.length - 1];
  const showSpark = !!lastHandoff && now - lastHandoff.at < 4_000;
  const sel = selected ? state.agents[selected] : null;
  const meta: string[] = [];
  if (typeof state.quotaLeft === 'number') meta.push(`Cupo de IA hoy: ${state.quotaLeft}`);
  if (state.budget) meta.push(`Llamadas de este vídeo: ${state.budget.used} de ${state.budget.max}`);

  return createPortal(
    <section className="vfcr vfcr-overlay" role="dialog" aria-modal="true" aria-label="Sala de control">
      <div className="vfcr-top">
        <h2 className="vfcr-title">Sala de control</h2>
        {badge}
        <span className="vfcr-spacer" />
        {meta.length ? <span className="vfcr-meta">{meta.map((m, i) => <span key={m}>{i ? ', ' : ''}<strong>{m}</strong></span>)}</span> : null}
        {toggleBtn}
      </div>
      {hint && !live ? <p className="vfcr-hint" style={{ marginTop: 8 }}>{hint}</p> : null}

      <ol className="vfcr-stages" aria-label="Etapas de la producción">
        {STAGE_ORDER.map((k, i) => (
          <li key={k} style={{ display: 'contents' }}>
            {i ? <span className="vfcr-sep" aria-hidden="true">▸</span> : null}
            <span className="vfcr-stage" data-status={state.stages[k].status}>
              {STAGE_LABEL[k]}
              {typeof state.stages[k].ms === 'number' ? <span className="vfcr-stage-ms">{(state.stages[k].ms! / 1000).toFixed(1)} s</span> : null}
            </span>
          </li>
        ))}
      </ol>

      <div className="vfcr-floor">
        <div className="vfcr-rail" aria-hidden="true" />
        {showSpark ? (
          <span
            key={`${state.handoffs.length}-${lastHandoff.at}`}
            className={`vfcr-spark vfcr-hue-${lastHandoff.to}`}
            style={{ ['--from' as string]: STATION_X[lastHandoff.from], ['--to' as string]: STATION_X[lastHandoff.to] }}
            aria-hidden="true"
          />
        ) : null}
        <div className="vfcr-stations">
          {AGENT_IDS.map((a) => (
            <AgentStation key={a} agent={a} view={state.agents[a]} state={states[a]} selected={selected === a} onSelect={(x) => setSelected((cur) => (cur === x ? null : x))} />
          ))}
        </div>
      </div>

      <div className="vfcr-desk">
        <div className="vfcr-panel" aria-live="polite">
          <h3>Registro</h3>
          {state.log.length ? (
            <ul className="vfcr-log">
              {state.log.slice().reverse().map((e) => (
                <li key={e.seq} className={e.agent ? `vfcr-hue-${e.agent}` : undefined}>
                  <time dateTime={e.at}>{clock(e.at)}</time>
                  <span className="vfcr-who">{who(e)}</span>
                  <span>{e.text}</span>
                </li>
              ))}
            </ul>
          ) : <p className="vfcr-empty">Aún no hay actividad. Crea un vídeo y aquí verás cada paso: quién piensa, quién trabaja y a quién pasa el trabajo.</p>}
        </div>
        <div className={`vfcr-panel${selected ? ` vfcr-hue-${selected}` : ''}`}>
          <h3>{selected ? `Últimas decisiones de ${AGENT_NAME[selected]}` : 'Últimas decisiones'}</h3>
          {sel && sel.history.length ? (
            <ul className="vfcr-log vfcr-log-wide">
              {sel.history.slice().reverse().map((e) => (
                <li key={e.seq}>
                  <time dateTime={e.at}>{clock(e.at)}</time>
                  <span className="vfcr-who">{e.state ? STATE_LABEL[e.state] : ''}</span>
                  <span>{e.text}{e.provider ? ` (${e.provider})` : ''}</span>
                </li>
              ))}
            </ul>
          ) : <p className="vfcr-empty">{selected ? `${AGENT_NAME[selected]} no ha tomado decisiones todavía.` : 'Pulsa una estación para ver sus 10 últimas decisiones.'}</p>}
        </div>
      </div>
    </section>,
    document.body,
  );
}
