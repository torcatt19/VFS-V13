// Sala de control de agentes: estado puro a partir de los eventos de GET /v1/agents/activity(/stream).
// Sin React ni red: el hook useAgentActivity alimenta reduceActivity y la vista solo pinta el estado.

export type AgentId = 'director' | 'producer' | 'inspector' | 'guardian';
export type AgentState = 'idle' | 'thinking' | 'working' | 'handoff' | 'done' | 'rules' | 'error';
export type PipelineStage = 'script' | 'director' | 'producer' | 'render' | 'inspector' | 'fix';

/** Evento tal y como lo sirve el Gateway (sin licenseId). */
export interface ActivityEvent {
  seq: number;
  at: string;
  agent?: AgentId;
  state?: AgentState;
  stage?: PipelineStage;
  jobId?: string;
  to?: AgentId;
  text: string;
  provider?: string;
  model?: string;
  ms?: number;
  quotaLeft?: number;
  budget?: { used: number; max: number };
}

export type StageStatus = 'pending' | 'active' | 'done' | 'skipped';

export interface AgentView {
  state: AgentState;
  last?: string;
  provider?: string;
  ms?: number;
  history: ActivityEvent[];
  /** Momento (reloj del cliente) del último cambio: permite volver a «en reposo» si se queda colgado. */
  since?: number;
}

export interface ControlRoomState {
  agents: Record<AgentId, AgentView>;
  stages: Record<PipelineStage, { status: StageStatus; ms?: number }>;
  log: ActivityEvent[];
  quotaLeft?: number;
  budget?: { used: number; max: number };
  jobId?: string;
  lastSeq: number;
  handoffs: Array<{ from: AgentId; to: AgentId; at: number }>;
}

export const AGENT_IDS: readonly AgentId[] = ['director', 'producer', 'inspector', 'guardian'];
export const STAGE_ORDER: readonly PipelineStage[] = ['script', 'director', 'producer', 'render', 'inspector', 'fix'];

export const AGENT_NAME: Record<AgentId, string> = { director: 'Director', producer: 'Productor', inspector: 'Inspector', guardian: 'Guardián' };
export const STATE_LABEL: Record<AgentState, string> = {
  idle: 'en reposo', thinking: 'pensando…', working: 'trabajando', handoff: 'pasando el trabajo', done: 'listo', rules: 'reglas', error: 'error',
};
export const STAGE_LABEL: Record<PipelineStage, string> = { script: 'Guion', director: 'Director', producer: 'Productor', render: 'Render', inspector: 'Inspector', fix: 'Ajuste' };

const LOG_MAX = 50;
const HISTORY_MAX = 10;
const HANDOFFS_MAX = 12;
/** Pasado este tiempo sin noticias, un agente se muestra en reposo (salvo error). */
export const STALE_MS = 90_000;
/** «Pasando el trabajo» dura lo que tarda la luz en llegar; después el agente queda «listo». */
export const HANDOFF_MS = 4_000;

const AGENT_SET = new Set<string>(AGENT_IDS);
const STAGE_SET = new Set<string>(STAGE_ORDER);

function freshStages(): ControlRoomState['stages'] {
  return { script: { status: 'pending' }, director: { status: 'pending' }, producer: { status: 'pending' }, render: { status: 'pending' }, inspector: { status: 'pending' }, fix: { status: 'pending' } };
}

export const initialControlRoom: ControlRoomState = Object.freeze({
  agents: {
    director: { state: 'idle', history: [] },
    producer: { state: 'idle', history: [] },
    inspector: { state: 'idle', history: [] },
    guardian: { state: 'idle', history: [] },
  },
  stages: freshStages(),
  log: [],
  lastSeq: 0,
  handoffs: [],
}) as ControlRoomState;

function applyStage(stages: ControlRoomState['stages'], stage: PipelineStage, state: AgentState | undefined, ms: number | undefined): ControlRoomState['stages'] {
  const next = { ...stages };
  const idx = STAGE_ORDER.indexOf(stage);
  const fixActive = stages.fix.status === 'active';
  if (state === 'done' || state === 'rules' || state === 'handoff') {
    next[stage] = { status: 'done', ...(ms !== undefined ? { ms } : {}) };
    for (let i = 0; i < idx; i++) { const k = STAGE_ORDER[i]; if (next[k].status === 'pending' || next[k].status === 'active') next[k] = { ...next[k], status: 'done' }; }
    // El Inspector cierra el ciclo de un reintento dirigido.
    if (stage === 'inspector' && fixActive) next.fix = { status: 'done' };
    return next;
  }
  if (state === 'error') {
    next[stage] = { status: 'skipped' };
    return next;
  }
  // working / thinking / sin estado: la etapa se activa, las anteriores quedan hechas, las posteriores vuelven a empezar.
  next[stage] = { status: 'active' };
  for (let i = 0; i < idx; i++) { const k = STAGE_ORDER[i]; if (next[k].status === 'pending' || next[k].status === 'active') next[k] = { ...next[k], status: 'done' }; }
  for (let i = idx + 1; i < STAGE_ORDER.length; i++) {
    const k = STAGE_ORDER[i];
    if (k === 'fix' && fixActive) continue; // el Ajuste sigue en marcha mientras se repite la producción
    next[k] = { status: 'pending' };
  }
  return next;
}

/** Aplica un evento. Devuelve la misma referencia si el evento es repetido o más antiguo (seq <= lastSeq). */
export function reduceActivity(s: ControlRoomState, e: ActivityEvent, now: number): ControlRoomState {
  if (!e || typeof e.seq !== 'number' || e.seq <= s.lastSeq) return s;
  const agent = e.agent && AGENT_SET.has(e.agent) ? e.agent : undefined;
  const stage = e.stage && STAGE_SET.has(e.stage) ? e.stage : undefined;

  let stages = s.stages;
  let jobId = s.jobId;
  if (e.jobId && e.jobId !== s.jobId) {
    jobId = e.jobId;
    const keepFix = s.stages.fix.status === 'active';
    stages = freshStages();
    if (keepFix) stages.fix = { status: 'active' };
  }
  if (stage) stages = applyStage(stages, stage, e.state, e.ms);

  // Lo que llega de la reproducción inicial (eventos viejos) no debe parecer recién ocurrido.
  const parsedAt = Date.parse(e.at);
  const when = Number.isFinite(parsedAt) ? Math.min(now, parsedAt) : now;
  let agents = s.agents;
  let handoffs = s.handoffs;
  if (agent) {
    const prev = s.agents[agent];
    agents = {
      ...agents,
      [agent]: {
        state: e.state ?? prev.state,
        last: e.text || prev.last,
        provider: e.provider ?? prev.provider,
        ms: e.ms ?? prev.ms,
        history: [...prev.history, e].slice(-HISTORY_MAX),
        since: when,
      },
    };
    if (e.state === 'handoff' && e.to && AGENT_SET.has(e.to) && e.to !== agent) {
      handoffs = [...handoffs, { from: agent, to: e.to, at: when }].slice(-HANDOFFS_MAX);
      const target = agents[e.to];
      agents = { ...agents, [e.to]: { ...target, state: 'working', since: when } };
    }
  }

  return {
    agents,
    stages,
    log: [...s.log, e].slice(-LOG_MAX),
    quotaLeft: typeof e.quotaLeft === 'number' ? e.quotaLeft : s.quotaLeft,
    budget: e.budget ?? s.budget,
    jobId,
    lastSeq: e.seq,
    handoffs,
  };
}

/** Estado a pintar: lo que lleva más de STALE_MS sin noticias vuelve a «en reposo» (un error se mantiene). */
export function effectiveAgentState(a: AgentView, now: number): AgentState {
  if (a.state === 'error' || a.state === 'idle') return a.state;
  if (a.since !== undefined && now - a.since > STALE_MS) return 'idle';
  if (a.state === 'handoff' && a.since !== undefined && now - a.since > HANDOFF_MS) return 'done';
  return a.state;
}

/** Trocea un búfer SSE: devuelve los eventos `activity` completos y el resto aún incompleto. */
export function parseSseFrames(buffer: string): { events: ActivityEvent[]; rest: string } {
  const norm = buffer.replace(/\r\n/g, '\n');
  const parts = norm.split('\n\n');
  const rest = parts.pop() ?? '';
  const events: ActivityEvent[] = [];
  for (const frame of parts) {
    let name = 'message';
    const data: string[] = [];
    for (const line of frame.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const i = line.indexOf(':');
      const field = i === -1 ? line : line.slice(0, i);
      const value = i === -1 ? '' : line.slice(i + 1).replace(/^ /, '');
      if (field === 'event') name = value;
      else if (field === 'data') data.push(value);
    }
    if (name !== 'activity' || !data.length) continue;
    try {
      const ev = JSON.parse(data.join('\n')) as ActivityEvent;
      if (ev && typeof ev.seq === 'number') events.push(ev);
    } catch { /* trama rota: se ignora */ }
  }
  return { events, rest };
}

// ---------- Conexión con el Gateway (decisiones puras; el hook solo ejecuta) ----------

/** outdated = el Gateway responde pero no tiene la ruta (versión antigua: hay que reiniciarlo). */
export type ActivityConnection = 'connecting' | 'live' | 'polling' | 'offline' | 'outdated' | 'no-license';
export type FetchOutcome = 'ok' | 'unauthorized' | 'not-found' | 'rate-limited' | 'network';
export type ConnectionMode = 'boot' | 'stream' | 'poll';

export const POLL_MS = 3_000;
export const STREAM_RETRY_MS = 4_000;
export const BOOT_RETRY_MS = 9_000;
export const RATE_LIMIT_BACKOFF_MS = 15_000;
/** Mientras sondea, cada cuánto vuelve a probar el stream. */
export const STREAM_REPROBE_MS = 30_000;

/**
 * Cabeceras del stream. Solo Authorization (permitida por el CORS del Gateway) y Accept (safelisted): cualquier otra,
 * como Last-Event-ID, haría fallar la comprobación previa CORS desde el Studio. La reproducción la cubre ?after=N.
 */
export function activityStreamHeaders(token: string): { Authorization: string; Accept: string } {
  return { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' };
}

export function outcomeFromStatus(status: number | undefined): FetchOutcome {
  if (typeof status !== 'number') return 'network';
  if (status >= 200 && status < 300) return 'ok';
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404) return 'not-found';
  if (status === 429) return 'rate-limited';
  return 'network';
}

export interface ConnectionStep { connection: ActivityConnection; next: ConnectionMode | 'stop'; delayMs: number; failures: number }

/**
 * Siguiente paso tras un intento. `mode` es lo que se intentó; `failures` cuenta fallos seguidos del stream
 * (con 2 o más se sondea); `sinceStreamTryMs` es el tiempo desde el último intento de stream (para volver a él).
 */
export function planConnection(a: { mode: ConnectionMode; outcome: FetchOutcome; failures: number; sinceStreamTryMs: number; current?: ActivityConnection }): ConnectionStep {
  const { mode, outcome, failures } = a;
  if (outcome === 'unauthorized') return { connection: 'no-license', next: 'stop', delayMs: 0, failures };
  if (outcome === 'not-found') return { connection: 'outdated', next: 'stop', delayMs: 0, failures };
  if (outcome === 'rate-limited') {
    const fallback: ActivityConnection = mode === 'poll' ? 'polling' : mode === 'stream' ? 'live' : 'connecting';
    return { connection: a.current ?? fallback, next: mode, delayMs: RATE_LIMIT_BACKOFF_MS, failures };
  }
  if (outcome === 'ok') {
    if (mode === 'boot') return { connection: 'connecting', next: 'stream', delayMs: 0, failures };
    if (mode === 'stream') return { connection: 'live', next: 'stream', delayMs: 0, failures: 0 };
    if (a.sinceStreamTryMs >= STREAM_REPROBE_MS) return { connection: 'polling', next: 'stream', delayMs: 0, failures };
    return { connection: 'polling', next: 'poll', delayMs: POLL_MS, failures };
  }
  // network
  if (mode === 'boot') return { connection: 'offline', next: 'boot', delayMs: BOOT_RETRY_MS, failures };
  if (mode === 'poll') return { connection: 'offline', next: 'poll', delayMs: POLL_MS, failures };
  const f = failures + 1;
  if (f >= 2) return { connection: a.current === 'polling' ? 'polling' : 'offline', next: 'poll', delayMs: 0, failures: f };
  return { connection: 'offline', next: 'stream', delayMs: STREAM_RETRY_MS, failures: f };
}
