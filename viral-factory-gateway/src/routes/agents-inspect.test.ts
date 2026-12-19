import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerAgentRoutes, type InspectorRouteDeps } from './agents.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';
import type { RouteDeps } from './types.js';

const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const llm: AgentLlm = {
  available: () => true,
  vision: () => true,
  async json<T>(p: { validate: (r: unknown) => T | null; images?: unknown[] }) {
    const data = p.validate({ framesSeen: (p as { images?: unknown[] }).images?.length ?? 0, frames: [{ scene: 0, score: 80, issues: [{ kind: 'artifact', severity: 'high', fix: 'bump_variant', detail: 'deformado' }] }, { scene: 1, score: 80, issues: [] }] });
    return data === null ? null : { data, meta };
  },
};

function makeJob(over: Record<string, unknown> = {}) {
  return {
    id: 'J1', engine: 'render', provider: 'ffmpeg_local', licenseId: 'L1', status: 'completed',
    result: {
      fileName: 'a.mp4', plan: { x: 1 }, exportJobId: 'E1', character: { scenes: 2 },
      timeline: { scenes: [
        { order: 1, durationSec: 3, narration: 'uno', url: '/v1/media/uploads/no-existe-1.mp4', mediaKind: 'video', used: 'stock' },
        { order: 2, durationSec: 3, narration: 'dos', url: 'https://cdn.example.com/x.mp4', mediaKind: 'video', used: 'stock' },
      ] },
    },
    ...over,
  };
}

async function setup(job: ReturnType<typeof makeJob> | null, file: string | null = 'C:/v.mp4', opts: { authed?: boolean } = {}) {
  const store = new Map<string, any>();
  if (job) store.set(job.id, job);
  const transcribeCalls: number[] = [];
  const deps = {
    ctx: {
      config: { ffmpegBin: 'ffmpeg', cloudflareAi: {} },
      aiEngine: {},
      jobStore: { get: (id: string) => store.get(id), update: (id: string, patch: any) => { const j = { ...store.get(id), ...patch }; store.set(id, j); return j; } },
      renderEngine: { getLocalRenderedFile: () => file },
    },
    requireLicense: (_r: unknown, reply: { code: (n: number) => { send: (b: unknown) => void } }) => { if (opts.authed === false) { reply.code(401).send({ ok: false }); return null; } return { licenseId: 'L1' }; },
  } as unknown as RouteDeps;
  const inspector: InspectorRouteDeps = {
    probe: { async frameJpeg() { return JPG; }, async loudness() { return -15; }, async duration() { return 6; } },
    assessClip: async () => ({ ok: true, flags: [], metrics: null, checkedAt: '' }),
    transcribe: async () => { transcribeCalls.push(1); return 'uno dos'; },
  };
  const app = Fastify();
  registerAgentRoutes(app, deps, inspector);
  await app.ready();
  const post = async (id: string) => {
    const r = await app.inject({ method: 'POST', url: `/v1/agents/inspect/${id}`, headers: { authorization: 'Bearer t' } });
    return { status: r.statusCode, json: r.json() as Record<string, any> };
  };
  const forcePost = async (id: string) => {
    const r = await app.inject({ method: 'POST', url: `/v1/agents/inspect/${id}?force=1`, headers: { authorization: 'Bearer t' } });
    return { status: r.statusCode, json: r.json() as Record<string, any> };
  };
  return { post, forcePost, store, transcribeCalls };
}

afterEach(() => { setAgentLlmForTests(null); delete process.env.VF_INSPECTOR_TRANSCRIBE; delete process.env.VF_INSPECTOR_VISION; });

test('sin licencia -> 401', async () => {
  const { post } = await setup(makeJob(), 'C:/v.mp4', { authed: false });
  assert.equal((await post('J1')).status, 401);
});

test('trabajo de otra licencia o inexistente -> 404', async () => {
  const { post } = await setup(makeJob({ licenseId: 'OTRA' }));
  assert.equal((await post('J1')).status, 404);
  assert.equal((await post('nope')).status, 404);
});

test('trabajo sin terminar -> 409', async () => {
  const { post } = await setup(makeJob({ status: 'running' }));
  assert.equal((await post('J1')).status, 409);
});

test('completado pero sin archivo en disco -> 409', async () => {
  const { post } = await setup(makeJob(), null);
  assert.equal((await post('J1')).status, 409);
});

test('inspecciona, guarda en result.inspection y conserva el resto del result', async () => {
  setAgentLlmForTests(llm);
  const { post, store, transcribeCalls } = await setup(makeJob());
  const { status, json } = await post('J1');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.inspection.usedAi, true);
  assert.equal(json.inspection.evidence.framesChecked, 2);
  assert.ok(json.inspection.issues.some((i: any) => i.kind === 'artifact' && i.fix === 'bump_variant'));
  // las dos escenas no se pueden resolver a archivo local: se anota, sin penalización
  assert.match(JSON.stringify(json.inspection.evidence.notes), /escena/i);
  const saved = store.get('J1').result;
  assert.deepEqual(saved.inspection, json.inspection);
  assert.equal(saved.fileName, 'a.mp4');
  assert.deepEqual(saved.plan, { x: 1 });
  assert.equal(saved.exportJobId, 'E1');
  assert.equal(saved.timeline.scenes.length, 2);
  assert.equal(transcribeCalls.length, 0);
});

test('VF_INSPECTOR_TRANSCRIBE=on llama al transcriptor', async () => {
  process.env.VF_INSPECTOR_TRANSCRIBE = 'on';
  const { post, transcribeCalls } = await setup(makeJob());
  const { status } = await post('J1');
  assert.equal(status, 200);
  assert.equal(transcribeCalls.length, 1);
});

test('un campo que cambia durante la inspección sobrevive al guardado', async () => {
  const slow: AgentLlm = { ...llm, async json<T>(p: { validate: (r: unknown) => T | null; images?: unknown[] }) {
    const j = store!.get('J1'); store!.set('J1', { ...j, result: { ...j.result, retry: { done: true } } });
    return llm.json(p as never) as never;
  } };
  setAgentLlmForTests(slow);
  const { post, store: st } = await setup(makeJob());
  store = st;
  const { status } = await post('J1');
  assert.equal(status, 200);
  const saved = st.get('J1').result;
  assert.deepEqual(saved.retry, { done: true });
  assert.ok(saved.inspection);
  assert.equal(saved.fileName, 'a.mp4');
});
test('segunda llamada devuelve la inspección guardada sin llamar al LLM; ?force=1 la repite', async () => {
  let calls = 0;
  setAgentLlmForTests({ ...llm, async json<T>(p: { validate: (r: unknown) => T | null; images?: unknown[] }) { calls++; return llm.json(p as never) as never; } });
  const { post, forcePost, store: st } = await setup(makeJob());
  const first = await post('J1');
  assert.equal(first.status, 200);
  const after1 = calls;
  assert.ok(after1 > 0);
  const second = await post('J1');
  assert.equal(second.status, 200);
  assert.equal(calls, after1, 'sin llamadas nuevas');
  assert.deepEqual(second.json.inspection, first.json.inspection);
  assert.equal(second.json.cached, true);
  assert.deepEqual(st.get('J1').result.inspection, first.json.inspection);
  const forced = await forcePost('J1');
  assert.equal(forced.status, 200);
  assert.ok(calls > after1, 'force llama de nuevo');
  assert.equal(forced.json.cached, undefined);
});
let store: Map<string, any> | undefined;

test('preflight previa: los fotogramas finales SÍ se envían (composición) pero off_topic/black/static de escenas aprobadas se ignoran', async () => {
  const seen: number[][] = [];
  setAgentLlmForTests({
    available: () => true, vision: () => true,
    async json<T>(p: { validate: (r: unknown) => T | null; images?: Array<{ label: string }> }) {
      const labels = (p.images ?? []).map((i) => Number(i.label.replace('escena ', '')));
      seen.push(labels);
      const frames = labels.map((scene) => ({ scene, score: 60, issues: [{ kind: 'off_topic', severity: 'high', fix: 'none', detail: 'x' }, { kind: 'character_blocks', severity: 'medium', fix: 'move_character', detail: 'tapa' }] }));
      const data = p.validate({ framesSeen: labels.length, frames });
      return data === null ? null : { data, meta };
    },
  });
  const job = makeJob();
  (job.result as Record<string, unknown>).preflight = { scenes: [{ scene: 0, ok: true, reasons: [], score: 100, visionChecked: true }, { scene: 1, ok: false, reasons: ['off_topic'], score: 10, visionChecked: true }], retried: [], usedAi: true };
  const { post } = await setup(job);
  const r = await post('J1');
  assert.equal(r.status, 200);
  assert.deepEqual(seen, [[0, 1]], 'las dos escenas van a visión: el personaje y los subtítulos solo existen en el vídeo final');
  const issues = r.json.inspection.issues as Array<{ scene: number; kind: string }>;
  assert.ok(!issues.some((i) => i.scene === 0 && i.kind === 'off_topic'), 'off_topic de una escena aprobada en la preflight no se repite');
  assert.ok(issues.some((i) => i.scene === 0 && i.kind === 'character_blocks'), 'la composición sí se juzga');
  assert.ok(issues.some((i) => i.scene === 1 && i.kind === 'off_topic'), 'una escena no aprobada conserva todo');
  assert.equal(r.json.inspection.evidence.framesChecked, 2);
});

test('preflight previa sin ninguna llamada de IA válida: usedAi sigue en false', async () => {
  setAgentLlmForTests({ available: () => true, vision: () => true, async json() { return null; } });
  const job = makeJob();
  (job.result as Record<string, unknown>).preflight = { scenes: [{ scene: 0, ok: true, reasons: [], score: 100, visionChecked: true }], retried: [], usedAi: true };
  const { post } = await setup(job);
  const r = await post('J1');
  assert.equal(r.status, 200);
  assert.equal(r.json.inspection.usedAi, false);
});

test('los clips que ya midió la preflight no se vuelven a medir y sus banderas cuentan', async () => {
  const job = makeJob();
  (job.result as Record<string, unknown>).preflight = { scenes: [{ scene: 0, ok: true, reasons: [], score: 100, flags: ['green_screen'] }, { scene: 1, ok: true, reasons: [], score: 100, flags: [] }] };
  const { post } = await setup(job);
  const { json } = await post('J1');
  assert.ok(json.inspection.issues.some((i: any) => i.scene === 0 && /verde/.test(i.detail)), JSON.stringify(json.inspection.issues));
  assert.ok(!(json.inspection.evidence.notes ?? []).some((n: string) => /sin revisar sus banderas/.test(n)));
});

test('un dibujo con fondo verde no cuenta como croma sin rellenar; un clip real sí', async () => {
  const green = (used: string) => { const job = makeJob(); Object.assign(job.result as object, { sceneSources: [{ scene: 1, used }, { scene: 2, used: 'stock_video' }], preflight: { scenes: [{ scene: 0, ok: true, reasons: [], score: 100, flags: ['green_screen'] }] } }); return job; };
  const hasGreen = async (used: string) => (await (await setup(green(used))).post('J1')).json.inspection.issues.some((i: any) => /verde/.test(i.detail));
  assert.equal(await hasGreen('text'), false);
  assert.equal(await hasGreen('stock_video'), true);
});
