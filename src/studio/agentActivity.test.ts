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
