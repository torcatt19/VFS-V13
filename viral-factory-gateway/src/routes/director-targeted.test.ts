import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerDirectorRoutes } from './director.js';
import { buildBrief } from '../engines/render/director.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';
import { activityBus } from '../engines/agents/activity-bus.js';
import type { RouteDeps } from './types.js';

const TEXT = 'Nadie te cuenta esto sobre el ahorro. Primero, gasta menos de lo que ganas. Segundo, invierte cada mes sin falta. Tercero, revisa tus gastos hormiga cada semana. Sigue para más trucos.';
const CAPS = { aiVideo: true, aiImage: true, stock: true, stickman: false };
const INPUT = { text: TEXT, purpose: 'viral', platform: 'vertical' };
const AUTH = { authorization: 'Bearer t' };
const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
const n = buildBrief(INPUT as never, CAPS, 1).sceneTexts.length;
const dirRaw = () => ({ scenes: Array.from({ length: n }, () => ({ route: 'ai_image', setting: 'imagined', visualPrompt: 'plano base', stockQuery: 'ahorro', motion: 'pan_right', transition: 'zoom', characterBeat: 'none', why: 'w' })), style: 'x', hookTreatment: 'y', pacing: 'fast' });
const prodRaw = () => ({ voiceId: 'x', subtitleStyle: 'gaming', music: 'cinematic', musicVolume: 0.2, sfxByScene: Array.from({ length: n }, () => 'whoosh'), audioMix: { loudnessTarget: -14, musicDuckDb: -6 } });

function fakeLlm(withAi = true) {
  const calls = { director: 0, producer: 0 };
  const llm: AgentLlm = {
    available: () => withAi, vision: () => false,
    async json<T>(p: { validate: (r: unknown) => T | null; trace?: { agent: string } }) {
      const who = p.trace?.agent === 'producer' ? 'producer' : 'director';
      calls[who]++;
      const data = p.validate(who === 'producer' ? prodRaw() : dirRaw());
      return data === null ? null : { data, meta };
    },
  };
  return { llm, calls };
}

const failing = { passed: false, score: 40, usedAi: true, evidence: { framesChecked: 2 }, issues: [{ scene: 1, kind: 'artifact', severity: 'high', fix: 'change_route', detail: 'artefactos' }, { scene: 0, kind: 'static', severity: 'medium', fix: 'new_prompt', detail: 'estática' }] };

async function setup(jobs: Record<string, unknown> = {}, shared?: Record<string, any>) {
  const sent: Array<Record<string, any>> = [];
  const app = Fastify();
  app.get('/v1/render/produce-local/capabilities', async () => ({ capabilities: { aiVideo: { available: true }, aiImage: { available: true }, stock: { available: true }, stickman: { available: false } } }));
  app.post('/v1/render/produce-local', async (req) => { sent.push(req.body as never); const id = `job${sent.length}`; if (!store[id]) store[id] = { licenseId: 'L1', status: 'completed', result: {} }; return { ok: true, job: { id } }; });
  const store: Record<string, any> = shared ?? { job1: { licenseId: 'L1', status: 'completed', result: {} }, ...jobs };
  const deps = {
    ctx: { config: { cloudflareAi: { accountId: '', apiToken: '', baseUrl: '', dailyTexts: 0 }, ffmpegBin: 'ffmpeg' }, jobStore: { get: (id: string) => store[id], update: (id: string, patch: Record<string, unknown>) => { Object.assign(store[id], patch); return store[id]; } }, toolRunner: { pick: () => null }, aiEngine: {} },
    requireLicense: () => ({ licenseId: 'L1' }), requireAdmin: () => true, readIdempotencyKey: () => undefined,
  } as unknown as RouteDeps;
  registerDirectorRoutes(app, deps);
  await app.ready();
  const post = async (url: string, payload: object) => { const r = await app.inject({ method: 'POST', url, headers: AUTH, payload }); return { status: r.statusCode, json: r.json() as Record<string, any> }; };
  return { app, sent, post, store };
}
afterEach(() => { setAgentLlmForTests(null); delete process.env.VF_INSPECTOR_MAX_RETRIES; delete process.env.VF_AGENTS; });

test('completado sin QC con inspección guardada fallida: 202/200 targeted, mismo attempt, plan corregido sin llamar al Director ni al Productor', async () => {
  const { llm, calls } = fakeLlm();
  setAgentLlmForTests(llm);
  const t = await setup();
  await t.post('/v1/director/produce', INPUT);
  assert.deepEqual([calls.director, calls.producer], [1, 1]);
  t.store.job1.result = { inspection: failing };
  const r = await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.targeted, true);
  assert.equal(r.json.attempt, 1);
  assert.deepEqual([calls.director, calls.producer], [1, 1], 'sin llamadas nuevas a la IA');
  const sm = t.sent[1].sceneMedia;
  assert.equal(t.sent[0].sceneMedia[1].kind, 'ai', 'el vídeo IA es el motor principal');
  assert.equal(sm[1].kind, 'ai_image', 'change_route: ai -> ai_image');
  assert.equal(sm[0].kind, 'ai', 'otra toma del mismo motor');
  assert.match(sm[0].prompt, /encuadre distinto/);
  assert.equal(sm[0].variant, 1);
  assert.deepEqual(t.sent[1].audioMix, { loudnessTarget: -14, musicDuckDb: -6 });
  await t.app.close();
});

test('una inspección enviada en el body se ignora: sin inspección guardada, 409 «no necesita reintento»', async () => {
  setAgentLlmForTests(fakeLlm().llm);
  const t = await setup();
  await t.post('/v1/director/produce', INPUT);
  const r = await t.post('/v1/director/retry', { jobId: 'job1', inspection: failing });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /no necesita reintento/);
  assert.equal(t.sent.length, 1);
  await t.app.close();
});

test('segundo reintento dirigido (doble clic): 409 «ya se corrigió» y no se manda nada a producir', async () => {
  setAgentLlmForTests(fakeLlm().llm);
  const t = await setup();
  await t.post('/v1/director/produce', INPUT);
  t.store.job1.result = { inspection: failing };
  const a = await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(a.status, 200);
  const b = await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(b.status, 409);
  assert.match(b.json.error, /ya se corrigió/);
  assert.equal(t.sent.length, 2, 'ningún produce-local (ni cobro) en el segundo');
  // el vídeo corregido (job2) tampoco admite otro dirigido
  t.store.job2 = { licenseId: 'L1', status: 'completed', result: { inspection: failing } };
  const c = await t.post('/v1/director/retry', { jobId: 'job2' });
  assert.equal(c.status, 409);
  assert.match(c.json.error, /ya se corrigió/);
  await t.app.close();
});

test('VF_INSPECTOR_MAX_RETRIES=2 permite dos', async () => {
  process.env.VF_INSPECTOR_MAX_RETRIES = '2';
  setAgentLlmForTests(fakeLlm().llm);
  const t = await setup();
  await t.post('/v1/director/produce', INPUT);
  t.store.job1.result = { inspection: failing };
  assert.equal((await t.post('/v1/director/retry', { jobId: 'job1' })).status, 200);
  assert.equal((await t.post('/v1/director/retry', { jobId: 'job1' })).status, 200);
  assert.equal((await t.post('/v1/director/retry', { jobId: 'job1' })).status, 409);
  await t.app.close();
});


test('un trabajo fallido conserva el comportamiento actual (paso de estrategia, targeted no es true)', async () => {
  setAgentLlmForTests(fakeLlm().llm);
  const t = await setup({ jobF: { licenseId: 'L1', status: 'failed', error: 'boom' } });
  await t.post('/v1/director/produce', INPUT);
  t.store.job1 = { licenseId: 'L1', status: 'failed', error: 'boom', result: { inspection: failing } };
  const r = await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(r.status, 200);
  assert.equal(r.json.attempt, 2);
  assert.notEqual(r.json.targeted, true);
  await t.app.close();
});

test('sin plan guardado (reglas): se corrige un plan derivado del sceneMedia actual, sin llamar al Director', async () => {
  const { llm, calls } = fakeLlm(false); // sin IA: reglas
  setAgentLlmForTests(llm);
  const t = await setup();
  await t.post('/v1/director/produce', INPUT);
  t.store.job1.result = { inspection: { ...failing, issues: [{ scene: 0, kind: 'static', severity: 'medium', fix: 'bump_variant', detail: 'd' }] } };
  const r = await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.targeted, true);
  assert.equal(calls.director, 0);
  const before = t.sent[0].sceneMedia[0], after = t.sent[1].sceneMedia[0];
  assert.equal(after.kind, before.kind);
  assert.equal(after.variant, Math.min(5, (before.variant ?? 0) + 1));
  assert.deepEqual(t.sent[1].sceneMedia.slice(1), t.sent[0].sceneMedia.slice(1), 'las demás escenas intactas');
  await t.app.close();
});

test('el conteo persiste en el trabajo: tras reiniciar (runs vacío, mismo jobStore) el segundo dirigido da 409 y no produce', async () => {
  setAgentLlmForTests(fakeLlm().llm);
  const t1 = await setup();
  await t1.post('/v1/director/produce', INPUT);
  t1.store.job1.result = { inspection: failing };
  assert.equal((await t1.post('/v1/director/retry', { jobId: 'job1' })).status, 200);
  assert.equal(t1.store.job1.result.targetedRetries, 1, 'conteo guardado en el trabajo origen');
  assert.equal(t1.store.job2.result.targetedRetries, 1, 'y heredado por el trabajo nuevo');
  await t1.app.close();
  const t2 = await setup({}, t1.store); // «reinicio»: app nueva, sin runs
  const r = await t2.post('/v1/director/retry', { jobId: 'job1', input: INPUT, attempt: 1 });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /ya se corrigió/);
  assert.equal(t2.sent.length, 0, 'no se manda nada a producir (ni cobro)');
  t2.store.job2.result = { inspection: failing, targetedRetries: 1 };
  const r2 = await t2.post('/v1/director/retry', { jobId: 'job2', input: INPUT, attempt: 1 });
  assert.equal(r2.status, 409);
  await t2.app.close();
});

test('reintento dirigido tras reinicio no llama al Productor ni al Director', async () => {
  const { llm, calls } = fakeLlm();
  setAgentLlmForTests(llm);
  const t = await setup();
  t.store.job1.result = { inspection: failing };
  const r = await t.post('/v1/director/retry', { jobId: 'job1', input: INPUT, attempt: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.targeted, true);
  assert.deepEqual([calls.director, calls.producer], [0, 0]);
  assert.equal(t.store.job1.result.targetedRetries, 1);
  await t.app.close();
});


test('reintento dirigido emite stage fix (Inspector) y el paso de las correcciones al Director en la Sala de control', async () => {
  const { llm } = fakeLlm();
  setAgentLlmForTests(llm);
  const t = await setup();
  await t.post('/v1/director/produce', INPUT);
  const before = activityBus.since('L1', 0).length;
  t.store.job1.result = { inspection: failing };
  const r = await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(r.status, 200);
  const ev = activityBus.since('L1', 0).slice(before);
  const fix = ev.find((e) => e.stage === 'fix');
  assert.ok(fix, 'hay evento stage fix');
  assert.equal(fix!.agent, 'inspector');
  assert.equal(fix!.state, 'working');
  assert.ok(ev.some((e) => e.agent === 'inspector' && e.state === 'handoff' && e.to === 'director'));
  await t.app.close();
});

test('si solo falló el montaje se repite una vez con la misma calidad; un segundo fallo sí baja de ruta', async () => {
  setAgentLlmForTests(fakeLlm().llm);
  const t = await setup();
  await t.post('/v1/director/produce', INPUT);
  const broken = { licenseId: 'L1', status: 'failed', error: 'Exportación: tiempo de espera agotado.', result: {} };
  t.store.job1 = { ...broken };
  const a = await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(a.json.attempt, 1);
  assert.deepEqual(t.sent[1].sceneMedia, t.sent[0].sceneMedia);
  t.store.job2 = { ...broken };
  const b = await t.post('/v1/director/retry', { jobId: 'job2' });
  assert.equal(b.json.attempt, 2);
  await t.app.close();
});

test('sin el acabado para redes, el Director pide revisar las escenas en los dos formatos; con él, manda el acabado', async () => {
  setAgentLlmForTests(fakeLlm().llm);
  const t = await setup();
  await t.post('/v1/director/produce', { ...INPUT, platform: 'horizontal' });
  await t.post('/v1/director/produce', { ...INPUT, platform: 'vertical', finishPreset: 'social_pro' });
  await t.post('/v1/director/produce', { ...INPUT, platform: 'vertical' });
  assert.equal(t.sent[0].sceneReview, true);
  assert.equal(t.sent[0].finishPreset, undefined);
  assert.equal(t.sent[1].finishPreset, 'social_pro');
  assert.equal(t.sent[1].sceneReview, undefined);
  assert.equal(t.sent[2].sceneReview, true);
  await t.app.close();
});
