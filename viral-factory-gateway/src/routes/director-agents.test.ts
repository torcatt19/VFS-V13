import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerDirectorRoutes } from './director.js';
import { buildBrief, VOICE_IDS } from '../engines/render/director.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';
import type { RouteDeps } from './types.js';

const TEXT = 'Nadie te cuenta esto sobre el ahorro. Primero, gasta menos de lo que ganas. Segundo, invierte cada mes sin falta. Tercero, revisa tus gastos hormiga cada semana. Sigue para más trucos.';
const CAPS = { aiVideo: true, aiImage: true, stock: true, stickman: false };
const capsRef = { ...CAPS };
const INPUT = { text: TEXT, purpose: 'viral', platform: 'vertical' };
const AUTH = { authorization: 'Bearer t' };
const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };

const sceneCount = (input: object = INPUT) => buildBrief({ ...INPUT, ...input } as never, CAPS, 1).sceneTexts.length;
const dirRaw = (n: number, over: Record<string, unknown> = {}) => ({
  scenes: Array.from({ length: n }, () => ({ route: 'stock', visualPrompt: 'v', stockQuery: 'ahorro', motion: 'pan_right', transition: 'zoom', characterBeat: 'none', why: 'w', ...over })),
  style: 'cálido', hookTreatment: 'pregunta', pacing: 'fast',
});
const prodRaw = (n: number) => ({ voiceId: VOICE_IDS.masculina, subtitleStyle: 'gaming', music: 'cinematic', musicVolume: 0.2, sfxByScene: Array.from({ length: n }, () => 'whoosh'), audioMix: { loudnessTarget: -14, musicDuckDb: -6 } });

function fakeLlm(opts: { director?: unknown | null; producer?: unknown | null }) {
  const calls = { director: 0, producer: 0 };
  const llm: AgentLlm = {
    available: () => true,
    vision: () => false,
    async json<T>(p: { validate: (r: unknown) => T | null; trace?: { agent: string } }) {
      const who = p.trace?.agent === 'producer' ? 'producer' : 'director';
      calls[who]++;
      const raw = opts[who];
      if (raw == null) return null;
      const data = p.validate(raw);
      return data === null ? null : { data, meta };
    },
  };
  return { llm, calls };
}

async function setup(textGenRemaining = 0) {
  const sent: Array<Record<string, unknown>> = [];
  const app = Fastify();
  app.get('/v1/render/produce-local/capabilities', async () => ({ capabilities: { aiVideo: { available: capsRef.aiVideo }, aiImage: { available: capsRef.aiImage }, stock: { available: capsRef.stock }, stickman: { available: capsRef.stickman } } }));
  app.post('/v1/render/produce-local', async (req) => { sent.push(req.body as Record<string, unknown>); return { ok: true, job: { id: `job${sent.length}` } }; });
  void textGenRemaining;
  const deps = {
    ctx: { config: { cloudflareAi: { accountId: '', apiToken: '', baseUrl: '', dailyTexts: 0 }, ffmpegBin: 'ffmpeg' }, jobStore: { get: (id: string) => (id.startsWith('job') ? { licenseId: 'L1', status: 'failed', error: 'boom' } : undefined) }, toolRunner: { pick: () => null }, aiEngine: {} },
    requireLicense: () => ({ licenseId: 'L1' }),
    requireAdmin: () => true,
    readIdempotencyKey: () => undefined,
  } as unknown as RouteDeps;
  registerDirectorRoutes(app, deps);
  await app.ready();
  const post = async (url: string, payload: object) => {
    const r = await app.inject({ method: 'POST', url, headers: AUTH, payload });
    return { status: r.statusCode, json: r.json() as Record<string, any> };
  };
  return { app, sent, post };
}

const savedEnv = process.env.VF_AGENTS;
afterEach(() => {
  Object.assign(capsRef, CAPS);
  setAgentLlmForTests(null);
  if (savedEnv === undefined) delete process.env.VF_AGENTS; else process.env.VF_AGENTS = savedEnv;
});

test('VF_AGENTS=off: el body enviado a produce-local es idéntico al de hoy (deepEqual)', async () => {
  process.env.VF_AGENTS = 'off';
  const { llm, calls } = fakeLlm({ director: dirRaw(sceneCount()), producer: prodRaw(sceneCount()) });
  setAgentLlmForTests(llm);
  const input = { ...INPUT, voice: 'femenina', character: { id: 'c1', mode: 'auto' } };
  const { app, sent, post } = await setup();
  const r = await post('/v1/director/produce', input);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.agentsRun, { director: 'rules', producer: 'rules' });
  assert.equal(calls.director + calls.producer, 0);
  const expected = buildBrief({ ...input, voice: 'femenina', subtitleStyle: 'auto' } as never, CAPS, 1).body;
  const { idempotencyKey, ...body } = sent[0];
  assert.ok(String(idempotencyKey).startsWith('dir_'));
  assert.deepEqual(body, JSON.parse(JSON.stringify(expected)));
  await app.close();
});

test('/brief con LLM falso devuelve plan y planId', async () => {
  const n = sceneCount();
  setAgentLlmForTests(fakeLlm({ director: dirRaw(n) }).llm);
  const { app, post } = await setup();
  const r = await post('/v1/director/brief', INPUT);
  assert.equal(r.status, 200);
  assert.match(r.json.planId, /^[0-9a-f]{12}$/);
  assert.equal(r.json.plan.scenes.length, n);
  assert.equal(r.json.plan.source, 'ai');
  await app.close();
});

test('/produce con planId y mismo texto NO vuelve a llamar al Director; con texto distinto sí', async () => {
  const n = sceneCount();
  const { llm, calls } = fakeLlm({ director: dirRaw(n), producer: prodRaw(n) });
  setAgentLlmForTests(llm);
  const { app, sent, post } = await setup();
  const planId = (await post('/v1/director/brief', INPUT)).json.planId as string;
  assert.equal(calls.director, 1);
  const r = await post('/v1/director/produce', { ...INPUT, planId });
  assert.equal(r.json.ok, true);
  assert.equal(calls.director, 1, 'reutiliza el plan');
  assert.equal(calls.producer, 1);
  assert.equal((sent[0].sceneMedia as Array<{ kind: string }>)[0].kind, 'ai', 'el gancho va con el motor principal');
  assert.equal((sent[0].sceneStyle as Array<{ transition: string }>)[0].transition, 'zoom');
  const other = TEXT + ' Y esto es nuevo.';
  await post('/v1/director/produce', { ...INPUT, text: other, planId });
  assert.equal(calls.director, 2, 'texto distinto: llama otra vez');
  await app.close();
});

test('Director responde y Productor null: agentsRun ai/rules, el job se crea y la nota lo dice', async () => {
  const n = sceneCount();
  setAgentLlmForTests(fakeLlm({ director: dirRaw(n), producer: null }).llm);
  const { app, sent, post } = await setup();
  const r = await post('/v1/director/produce', INPUT);
  assert.equal(r.status, 200);
  assert.equal(r.json.jobId, 'job1');
  assert.deepEqual(r.json.agentsRun, { director: 'ai', producer: 'rules' });
  assert.equal(sent[0].audioMix, undefined);
  assert.equal((sent[0].sceneStyle as unknown[]).length, n);
  const notes = r.json.agents as Array<{ agent: string; text: string }>;
  assert.match(notes.find((a) => a.agent === 'productor')!.text, /Productor: reglas \(sin respuesta de IA\)/);
  await app.close();
});

test('el Productor rellena solo lo que la persona no fijó, más audioMix y sfx por escena', async () => {
  const n = sceneCount();
  setAgentLlmForTests(fakeLlm({ director: dirRaw(n), producer: prodRaw(n) }).llm);
  const { app, sent, post } = await setup();
  const r = await post('/v1/director/produce', { ...INPUT, voice: 'femenina', subtitleStyle: 'cinema', withMusic: false, character: { id: 'c1', mode: 'walk_across' } });
  assert.deepEqual(r.json.agentsRun, { director: 'ai', producer: 'ai' });
  const b = sent[0] as Record<string, any>;
  assert.equal(b.voiceId, VOICE_IDS.femenina);
  assert.equal(b.subtitleStyle, 'cinema');
  assert.equal(b.music, 'none');
  assert.deepEqual(b.audioMix, { loudnessTarget: -14, musicDuckDb: -6 });
  assert.equal(b.sceneStyle[0].sfx, 'whoosh');
  assert.equal(b.sceneStyle[0].transition, 'zoom');
  await app.close();
});

test('sceneOverrides en la escena 1 se conserva aunque el Director proponga otra cosa', async () => {
  const n = sceneCount();
  setAgentLlmForTests(fakeLlm({ director: dirRaw(n, { route: 'ai_image' }), producer: prodRaw(n) }).llm);
  const { app, sent, post } = await setup();
  const overrides = Array.from({ length: n }, (_, i) => (i === 1 ? { kind: 'text' } : null));
  await post('/v1/director/produce', { ...INPUT, sceneOverrides: overrides });
  const media = sent[0].sceneMedia as Array<{ kind: string }>;
  assert.equal(media[1].kind, 'text');
  assert.equal(media[0].kind, 'ai', 'lo que no toca la persona va con el motor principal');
  await app.close();
});

test('el Productor decide solo audio: visualMood intacto y musicMood puesto', async () => {
  const n = sceneCount();
  setAgentLlmForTests(fakeLlm({ director: dirRaw(n), producer: prodRaw(n) }).llm);
  const { app, sent, post } = await setup();
  await post('/v1/director/produce', INPUT);
  const expected = buildBrief(INPUT as never, CAPS, 1).body;
  const b = sent[0] as Record<string, any>;
  assert.equal(b.visualMood, expected.visualMood);
  assert.equal(b.musicMood, 'cinematic');
  await app.close();
});

test('retry no vuelve a llamar al Productor y reutiliza su mezcla', async () => {
  const n = sceneCount();
  const { llm, calls } = fakeLlm({ director: dirRaw(n), producer: prodRaw(n) });
  setAgentLlmForTests(llm);
  const { app, sent, post } = await setup();
  await post('/v1/director/produce', INPUT);
  assert.equal(calls.producer, 1);
  const r = await post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(calls.producer, 1, 'sin segunda llamada del Productor');
  assert.deepEqual((sent[1] as Record<string, any>).audioMix, { loudnessTarget: -14, musicDuckDb: -6 });
  await app.close();
});

test('retry reutiliza el plan del Director si las rutas permitidas no cambian, y lo vuelve a pedir si cambian', async () => {
  const n = sceneCount();
  // Sin IA de vídeo/imagen: el intento 1 y el 2 permiten solo archivo y texto -> misma clave.
  Object.assign(capsRef, { aiVideo: false, aiImage: false });
  const same = fakeLlm({ director: dirRaw(n), producer: prodRaw(n) });
  setAgentLlmForTests(same.llm);
  let t = await setup();
  await t.post('/v1/director/produce', INPUT);
  await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(same.calls.director, 1, 'misma clave: plan reutilizado');
  await t.app.close();

  Object.assign(capsRef, CAPS);
  const diff = fakeLlm({ director: dirRaw(n), producer: prodRaw(n) });
  setAgentLlmForTests(diff.llm);
  t = await setup();
  await t.post('/v1/director/produce', INPUT);
  await t.post('/v1/director/retry', { jobId: 'job1' });
  assert.equal(diff.calls.director, 2, 'clave distinta: nueva llamada');
  await t.app.close();
});

test('intento 3 (solo tarjetas): no se llama al Director', async () => {
  const n = sceneCount();
  Object.assign(capsRef, { aiVideo: false, aiImage: false, stock: false });
  const { llm, calls } = fakeLlm({ director: dirRaw(n), producer: prodRaw(n) });
  setAgentLlmForTests(llm);
  const { app, post } = await setup();
  await post('/v1/director/produce', INPUT);
  assert.equal(calls.director, 0);
  await app.close();
});
