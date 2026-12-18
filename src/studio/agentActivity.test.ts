import test from 'node:test';
import assert from 'node:assert/strict';
import { initialControlRoom, reduceActivity, parseSseFrames, effectiveAgentState, type ActivityEvent, type ControlRoomState } from './agentActivity.ts';

let seq = 0;
const ev = (e: Partial<ActivityEvent>): ActivityEvent => ({ seq: ++seq, at: new Date(1_000_000 + seq).toISOString(), text: 't', ...e });
const run = (events: ActivityEvent[], s: ControlRoomState = initialControlRoom, now = 5_000): ControlRoomState => events.reduce((acc, e) => reduceActivity(acc, e, now), s);

test('estado inicial: los cuatro agentes en reposo y las seis etapas pendientes', () => {
  assert.deepEqual(Object.keys(initialControlRoom.agents).sort(), ['director', 'guardian', 'inspector', 'producer']);
  assert.ok(Object.values(initialControlRoom.agents).every((a) => a.state === 'idle' && a.history.length === 0));
  assert.deepEqual(Object.keys(initialControlRoom.stages), ['script', 'director', 'producer', 'render', 'inspector', 'fix']);
  assert.ok(Object.values(initialControlRoom.stages).every((st) => st.status === 'pending'));
  assert.equal(initialControlRoom.lastSeq, 0);
});

test('thinking del Director -> agents.director.state === thinking (y guarda texto, proveedor e historial)', () => {
  const s = run([ev({ agent: 'director', state: 'thinking', text: 'Pensando…', provider: 'groq' })]);
  assert.equal(s.agents.director.state, 'thinking');
  assert.equal(s.agents.director.last, 'Pensando…');
  assert.equal(s.agents.director.provider, 'groq');
  assert.equal(s.agents.director.history.length, 1);
  assert.equal(s.agents.producer.state, 'idle');
});

test('handoff con to: producer -> se anota en handoffs y el Productor pasa a working', () => {
  const s = run([ev({ agent: 'director', stage: 'director', state: 'handoff', to: 'producer', text: 'paso' })], initialControlRoom, 7_777);
  assert.deepEqual(s.handoffs, [{ from: 'director', to: 'producer', at: 7_777 }]);
  assert.equal(s.agents.producer.state, 'working');
  assert.equal(s.agents.director.state, 'handoff');
  assert.equal(s.stages.director.status, 'done');
});

test('stage render -> render active y las etapas anteriores done', () => {
  const s = run([ev({ stage: 'script', text: 'inicio' }), ev({ stage: 'render', state: 'working', jobId: 'j1' })]);
  assert.equal(s.stages.render.status, 'active');
  for (const k of ['script', 'director', 'producer'] as const) assert.equal(s.stages[k].status, 'done', k);
  assert.equal(s.stages.inspector.status, 'pending');
  assert.equal(s.stages.fix.status, 'pending');
  const done = run([ev({ stage: 'render', state: 'done', jobId: 'j1', ms: 1200 })], s);
  assert.equal(done.stages.render.status, 'done');
  assert.equal(done.stages.render.ms, 1200);
});

test('un jobId nuevo reinicia las etapas', () => {
  const a = run([ev({ stage: 'render', state: 'done', jobId: 'j1' }), ev({ agent: 'inspector', stage: 'inspector', state: 'done', jobId: 'j1' })]);
  assert.equal(a.stages.inspector.status, 'done');
  assert.equal(a.jobId, 'j1');
  const b = run([ev({ agent: 'guardian', state: 'working', jobId: 'j2' })], a);
  assert.equal(b.jobId, 'j2');
  assert.ok(Object.values(b.stages).every((st) => st.status === 'pending'));
});

test('una etapa anterior que vuelve a activarse empieza un ciclo nuevo (las posteriores vuelven a pendiente)', () => {
  const a = run([ev({ stage: 'render', state: 'done', jobId: 'j1' }), ev({ agent: 'inspector', stage: 'inspector', state: 'done', jobId: 'j1' })]);
  const b = run([ev({ stage: 'script', text: 'otra producción' })], a);
  assert.equal(b.stages.script.status, 'active');
  assert.equal(b.stages.render.status, 'pending');
  assert.equal(b.stages.inspector.status, 'pending');
});

test('reintento dirigido: Ajuste queda activo durante el nuevo ciclo y termina cuando el Inspector acaba', () => {
  const base = run([ev({ stage: 'render', state: 'done', jobId: 'j1' })]);
  const a = run([ev({ agent: 'inspector', stage: 'fix', state: 'working', jobId: 'j1' })], base);
  assert.equal(a.stages.fix.status, 'active');
  const b = run([ev({ stage: 'script' }), ev({ stage: 'render', state: 'working', jobId: 'j2' })], a);
  assert.equal(b.stages.fix.status, 'active');
  assert.equal(b.stages.render.status, 'active');
  const c = run([ev({ agent: 'inspector', stage: 'inspector', state: 'rules', jobId: 'j2' })], b);
  assert.equal(c.stages.inspector.status, 'done');
  assert.equal(c.stages.fix.status, 'done');
});

test('el log guarda como mucho 50 eventos y el historial por agente 10', () => {
  const many = Array.from({ length: 70 }, (_, i) => ev({ agent: 'director', state: 'thinking', text: `n${i}` }));
  const s = run(many);
  assert.equal(s.log.length, 50);
  assert.equal(s.log[49].text, 'n69');
  assert.equal(s.agents.director.history.length, 10);
  assert.equal(s.agents.director.history[9].text, 'n69');
});

test('seq repetido o más antiguo -> se ignora (misma referencia)', () => {
  const e = ev({ agent: 'director', state: 'thinking' });
  const s = run([e]);
  assert.equal(reduceActivity(s, e, 1), s);
  assert.equal(reduceActivity(s, { ...e, seq: e.seq - 1, agent: 'producer', state: 'error' }, 1), s);
  assert.equal(s.lastSeq, e.seq);
});

test('cupo y presupuesto se recogen de los eventos', () => {
  const s = run([ev({ agent: 'director', state: 'done', quotaLeft: 42, budget: { used: 1, max: 2 } })]);
  assert.equal(s.quotaLeft, 42);
  assert.deepEqual(s.budget, { used: 1, max: 2 });
});

test('effectiveAgentState: un estado viejo (> 90 s) se muestra en reposo salvo error', () => {
  const s = run([ev({ agent: 'director', state: 'thinking' }), ev({ agent: 'inspector', state: 'error' })], initialControlRoom, 1_000);
  assert.equal(effectiveAgentState(s.agents.director, 2_000), 'thinking');
  assert.equal(effectiveAgentState(s.agents.director, 1_000 + 91_000), 'idle');
  assert.equal(effectiveAgentState(s.agents.inspector, 1_000 + 91_000), 'error');
});

test('parseSseFrames: extrae eventos activity, ignora pings y deja el resto incompleto', () => {
  const chunk = ': conectado\n\nevent: activity\nid: 3\ndata: {"seq":3,"at":"x","text":"hola"}\n\n: ping\n\nevent: activity\ndata: {"seq":4';
  const r = parseSseFrames(chunk);
  assert.deepEqual(r.events.map((e) => e.seq), [3]);
  assert.equal(r.rest, 'event: activity\ndata: {"seq":4');
  const r2 = parseSseFrames(r.rest + ',"at":"y","text":"b"}\r\n\r\n');
  assert.deepEqual(r2.events.map((e) => e.text), ['b']);
  assert.equal(r2.rest, '');
  assert.deepEqual(parseSseFrames('event: activity\ndata: {roto\n\n').events, []);
});

test('eventos viejos de la reproducción inicial usan su hora real (no parecen recientes)', () => {
  const old = { seq: 9_000, at: new Date(10_000).toISOString(), text: 'viejo', agent: 'director' as const, state: 'handoff' as const, to: 'producer' as const };
  const s = reduceActivity(initialControlRoom, old, 500_000);
  assert.equal(s.handoffs[0].at, 10_000);
  assert.equal(effectiveAgentState(s.agents.producer, 500_000), 'idle');
});

test('effectiveAgentState: «pasando el trabajo» se queda en «listo» pasados unos segundos', () => {
  const s = reduceActivity(initialControlRoom, { seq: 1, at: new Date(1_000).toISOString(), text: 'paso', agent: 'director', state: 'handoff', to: 'producer' }, 1_000);
  assert.equal(effectiveAgentState(s.agents.director, 2_000), 'handoff');
  assert.equal(effectiveAgentState(s.agents.director, 1_000 + 5_000), 'done');
});

// ---- Conexión: cabeceras y decisión del siguiente paso (pura) ----
import { activityStreamHeaders, planConnection, outcomeFromStatus } from './agentActivity.ts';

test('activityStreamHeaders: solo Authorization y Accept (nada fuera de la lista CORS del Gateway, sin Last-Event-ID)', () => {
  const h = activityStreamHeaders('LIC123');
  assert.deepEqual(Object.keys(h).sort(), ['Accept', 'Authorization']);
  assert.equal(h.Authorization, 'Bearer LIC123');
  assert.equal(h.Accept, 'text/event-stream');
  // Accept es una cabecera «safelisted»; Authorization es la única no-safelisted y el Gateway la permite.
  const safelisted = new Set(['accept', 'accept-language', 'content-language', 'content-type']);
  assert.deepEqual(Object.keys(h).filter((k) => !safelisted.has(k.toLowerCase())), ['Authorization']);
});

test('outcomeFromStatus: 2xx ok, 401/403 sin licencia, 404 ruta ausente, 429 frenado, resto red', () => {
  assert.equal(outcomeFromStatus(200), 'ok');
  assert.equal(outcomeFromStatus(401), 'unauthorized');
  assert.equal(outcomeFromStatus(403), 'unauthorized');
  assert.equal(outcomeFromStatus(404), 'not-found');
  assert.equal(outcomeFromStatus(429), 'rate-limited');
  assert.equal(outcomeFromStatus(500), 'network');
  assert.equal(outcomeFromStatus(undefined), 'network');
});

test('planConnection: arranque ok -> stream; stream ok -> en vivo y reinicia fallos', () => {
  assert.deepEqual(planConnection({ mode: 'boot', outcome: 'ok', failures: 0, sinceStreamTryMs: 0 }), { connection: 'connecting', next: 'stream', delayMs: 0, failures: 0 });
  assert.deepEqual(planConnection({ mode: 'stream', outcome: 'ok', failures: 3, sinceStreamTryMs: 0 }), { connection: 'live', next: 'stream', delayMs: 0, failures: 0 });
});

test('planConnection: dos fallos de stream -> sondeo; mientras sondea reintenta el stream cada 30 s', () => {
  const one = planConnection({ mode: 'stream', outcome: 'network', failures: 0, sinceStreamTryMs: 0 });
  assert.equal(one.next, 'stream'); assert.equal(one.connection, 'offline'); assert.equal(one.failures, 1);
  const two = planConnection({ mode: 'stream', outcome: 'network', failures: 1, sinceStreamTryMs: 0 });
  assert.equal(two.next, 'poll'); assert.equal(two.delayMs, 0); assert.equal(two.failures, 2);
  const p = planConnection({ mode: 'poll', outcome: 'ok', failures: 2, sinceStreamTryMs: 10_000 });
  assert.deepEqual(p, { connection: 'polling', next: 'poll', delayMs: 3_000, failures: 2 });
  const back = planConnection({ mode: 'poll', outcome: 'ok', failures: 2, sinceStreamTryMs: 30_000 });
  assert.equal(back.next, 'stream'); assert.equal(back.connection, 'polling');
  // el reintento desde el sondeo vuelve al sondeo si falla
  const again = planConnection({ mode: 'stream', outcome: 'network', failures: 2, sinceStreamTryMs: 0 });
  assert.equal(again.next, 'poll');
});

test('planConnection: 404 deja de sondear (Gateway antiguo), 401 para, 429 espera 15 s sin marcar sin conexión', () => {
  for (const mode of ['boot', 'stream', 'poll'] as const) {
    assert.deepEqual(planConnection({ mode, outcome: 'not-found', failures: 2, sinceStreamTryMs: 0 }), { connection: 'outdated', next: 'stop', delayMs: 0, failures: 2 });
    assert.deepEqual(planConnection({ mode, outcome: 'unauthorized', failures: 2, sinceStreamTryMs: 0 }), { connection: 'no-license', next: 'stop', delayMs: 0, failures: 2 });
  }
  const rl = planConnection({ mode: 'poll', outcome: 'rate-limited', failures: 2, sinceStreamTryMs: 0, current: 'polling' });
  assert.deepEqual(rl, { connection: 'polling', next: 'poll', delayMs: 15_000, failures: 2 });
  const rls = planConnection({ mode: 'stream', outcome: 'rate-limited', failures: 0, sinceStreamTryMs: 0, current: 'live' });
  assert.deepEqual(rls, { connection: 'live', next: 'stream', delayMs: 15_000, failures: 0 });
});

test('planConnection: sin Gateway en el arranque o en el sondeo -> sin conexión y reintento', () => {
  assert.deepEqual(planConnection({ mode: 'boot', outcome: 'network', failures: 0, sinceStreamTryMs: 0 }), { connection: 'offline', next: 'boot', delayMs: 9_000, failures: 0 });
  assert.deepEqual(planConnection({ mode: 'poll', outcome: 'network', failures: 2, sinceStreamTryMs: 0 }), { connection: 'offline', next: 'poll', delayMs: 3_000, failures: 2 });
});
