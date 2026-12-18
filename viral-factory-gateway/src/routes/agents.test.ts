import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerAgentRoutes } from './agents.js';
import { VOICE_IDS } from '../engines/render/director.js';
import { sanitizeNarrationText } from '../engines/render/narration-sanitize.js';
import { planLocalProduction } from '../engines/render/local-production.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';
import type { RouteDeps } from './types.js';
import { scriptPolishCache } from '../engines/render/script-polish-cache.js';

const SCRIPT = 'Nadie te cuenta esto sobre el ahorro. Primero, gasta menos de lo que ganas. Segundo, invierte cada mes sin falta. Tercero, revisa tus gastos hormiga cada semana. Sigue para más trucos.';
const N = planLocalProduction(SCRIPT).scenes.length;
const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
const dirRaw = () => ({
  scenes: Array.from({ length: N }, () => ({ route: 'stock', visualPrompt: 'v', stockQuery: 'ahorro', motion: 'pan_right', transition: 'zoom', characterBeat: 'none', why: 'w' })),
  style: 'cálido', hookTreatment: 'pregunta', pacing: 'fast',
});
const prodRaw = () => ({ voiceId: VOICE_IDS.masculina, subtitleStyle: 'gaming', music: 'cinematic', musicVolume: 0.2, sfxByScene: Array.from({ length: N }, () => 'whoosh'), audioMix: { loudnessTarget: -14, musicDuckDb: -6 } });

function fakeLlm(opts: { director?: unknown; producer?: unknown }): AgentLlm {
  return {
    available: () => true,
    vision: () => false,
    async json<T>(p: { validate: (r: unknown) => T | null; trace?: { agent: string } }) {
      const raw = p.trace?.agent === 'producer' ? opts.producer : opts.director;
      if (raw == null) return null;
      const data = p.validate(raw);
      return data === null ? null : { data, meta };
    },
  };
}

async function setup(authed = true) {
  const app = Fastify();
  app.get('/v1/render/produce-local/capabilities', async () => ({ capabilities: { aiVideo: { available: false }, aiImage: { available: false }, stock: { available: true }, stickman: { available: false } } }));
  const deps = {
    ctx: { config: { cloudflareAi: { accountId: '', apiToken: '', baseUrl: '', dailyTexts: 0 } }, aiEngine: {} },
    requireLicense: (_req: unknown, reply: { code: (n: number) => { send: (b: unknown) => void } }) => { if (!authed) { reply.code(401).send({ ok: false }); return null; } return { licenseId: 'L1' }; },
  } as unknown as RouteDeps;
  registerAgentRoutes(app, deps);
  await app.ready();
  const post = async (payload: object) => {
    const r = await app.inject({ method: 'POST', url: '/v1/agents/plan', headers: { authorization: 'Bearer t' }, payload });
    return { status: r.statusCode, json: r.json() as Record<string, any> };
  };
  return { post };
}

afterEach(() => { setAgentLlmForTests(null); delete process.env.VF_AGENTS; });

test('escena explícita se conserva y la nula la sugiere el Director', async () => {
  setAgentLlmForTests(fakeLlm({ director: dirRaw(), producer: prodRaw() }));
  const { post } = await setup();
  const { status, json } = await post({ script: SCRIPT, sceneMedia: [{ kind: 'stock', query: 'x' }, null] });
  assert.equal(status, 200);
  assert.deepEqual(json.sceneMedia[0], { kind: 'stock', query: 'x' });
  assert.equal(json.suggested[0], false);
  assert.equal(json.suggested[1], true);
  assert.equal(json.sceneMedia.length, N);
  assert.equal(json.sceneStyle.length, N);
  assert.deepEqual(json.agentsRun, { director: 'ai', producer: 'ai' });
  assert.equal(json.mix.source, 'ai');
  assert.equal(typeof json.planId, 'string');
});

test('sin licencia responde 401', async () => {
  const { post } = await setup(false);
  const { status } = await post({ script: SCRIPT });
  assert.equal(status, 401);
});

test('VF_AGENTS=off: todo reglas y estilo sin cambios', async () => {
  process.env.VF_AGENTS = 'off';
  setAgentLlmForTests(fakeLlm({ director: dirRaw(), producer: prodRaw() }));
  const { post } = await setup();
  const { json } = await post({ script: SCRIPT, sceneMedia: [null] });
  assert.deepEqual(json.agentsRun, { director: 'rules', producer: 'rules' });
  assert.deepEqual(json.sceneStyle, Array.from({ length: N }, () => ({})));
  assert.ok(json.suggested.every((s: boolean) => s === false));
  assert.equal(json.mix.source, 'rules');
  assert.deepEqual(json.sceneMedia[1], { kind: 'auto' });
});

test('cupo agotado en el Productor: Director IA + mezcla por reglas', async () => {
  setAgentLlmForTests(fakeLlm({ director: dirRaw(), producer: null }));
  const { post } = await setup();
  const { json } = await post({ script: SCRIPT });
  assert.deepEqual(json.agentsRun, { director: 'ai', producer: 'rules' });
  assert.equal(json.mix.source, 'rules');
});

test('lo fijado por la persona manda en la mezcla', async () => {
  setAgentLlmForTests(fakeLlm({ director: dirRaw(), producer: prodRaw() }));
  const { post } = await setup();
  const { json } = await post({ script: SCRIPT, locked: { subtitleStyle: 'hormozi', music: 'none' } });
  assert.equal(json.mix.subtitleStyle, 'hormozi');
  assert.equal(json.mix.music, 'none');
});

test('guion vacío da 400', async () => {
  const { post } = await setup();
  assert.equal((await post({ script: '' })).status, 400);
});

test('misma cantidad de escenas que produce-local con acotaciones y marcas en el guion', async () => {
  const dirty = 'Escena 1: Nadie te cuenta esto sobre el ahorro (ai_video 3-5 s). Paso 2: gasta menos de lo que ganas, siempre. Enfoque: invierte cada mes sin falta en 9:16. Revisa tus gastos hormiga cada semana con ffmpeg ahora.';
  const expected = planLocalProduction(sanitizeNarrationText(dirty)).scenes.length;
  setAgentLlmForTests(fakeLlm({ director: { scenes: Array.from({ length: expected }, () => ({ route: 'stock', visualPrompt: 'v', stockQuery: 'q', motion: 'static', transition: 'cut', characterBeat: 'none', why: 'w' })), style: 's', hookTreatment: 'h', pacing: 'fast' }, producer: null }));
  const { post } = await setup();
  const { json } = await post({ script: dirty });
  assert.equal(json.sceneMedia.length, expected);
  assert.equal(json.sceneStyle.length, expected);
});

test('el Director devuelve otro número de escenas: se trata como reglas', async () => {
  const bad = dirRaw();
  const llm: AgentLlm = {
    available: () => true, vision: () => false,
    async json<T>(p: { validate: (r: unknown) => T | null; trace?: { agent: string } }) {
      if (p.trace?.agent === 'producer') return null;
      // validate() normaliza el nº de escenas; simulamos un plan con longitud distinta tras validar.
      const data = p.validate(bad) as unknown as { scenes: unknown[] };
      return { data: { ...data, scenes: data.scenes.slice(0, Math.max(1, N - 1)) } as unknown as T, meta };
    },
  };
  setAgentLlmForTests(llm);
  const { post } = await setup();
  const { json } = await post({ script: SCRIPT, sceneMedia: [null, null] });
  assert.equal(json.agentsRun.director, 'rules');
  assert.ok(json.suggested.every((s: boolean) => !s));
  assert.equal(json.sceneMedia.length, N);
});

// --- POST /v1/agents/polish-script ---
const OWNER_RAW = 'Mostrar un amanecer sobre el mar con primeros planos. Explicar por qué el agua calma la mente. Narración en español, utilizar imágenes de olas y datos sorprendentes.';
const POLISHED = 'El mar al amanecer tiene un truco secreto. Su ruido baja el ritmo de tu mente. Guarda este vídeo y vuelve cuando lo necesites.';
async function polishSetup(authed = true) {
  const app = Fastify();
  const deps = {
    ctx: { config: { cloudflareAi: { accountId: '', apiToken: '', baseUrl: '', dailyTexts: 0 } }, aiEngine: {} },
    requireLicense: (_req: unknown, reply: { code: (n: number) => { send: (b: unknown) => void } }) => { if (!authed) { reply.code(401).send({ ok: false }); return null; } return { licenseId: 'L-polish' }; },
  } as unknown as RouteDeps;
  registerAgentRoutes(app, deps);
  await app.ready();
  return (payload: object) => app.inject({ method: 'POST', url: '/v1/agents/polish-script', headers: { authorization: 'Bearer t' }, payload });
}
function countingPolishLlm(raw: unknown, calls: { n: number }): AgentLlm {
  return { available: () => true, vision: () => false, async json<T>(p: { validate: (r: unknown) => T | null }) { calls.n++; const d = p.validate(raw); return d === null ? null : { data: d, meta }; } };
}

test('polish-script: la IA reescribe, 0 créditos, y la segunda llamada igual sale de la caché', async () => {
  scriptPolishCache.clear();
  const calls = { n: 0 };
  setAgentLlmForTests(countingPolishLlm({ narration: POLISHED }, calls));
  const post = await polishSetup();
  const r1 = await post({ script: OWNER_RAW, targetSec: 30 });
  assert.equal(r1.statusCode, 200, r1.body);
  const j = r1.json();
  assert.equal(j.ok, true);
  assert.equal(j.source, 'ai');
  assert.equal(j.changed, true);
  assert.equal(j.narration, POLISHED);
  assert.ok(j.removed.length >= 2);
  const r2 = await post({ script: OWNER_RAW, targetSec: 30 });
  assert.equal(r2.json().narration, POLISHED);
  assert.equal(calls.n, 1);
  scriptPolishCache.clear();
});

test('polish-script: sin licencia 401; sin guion 400; bloqueado 422 script_has_instructions', async () => {
  assert.equal((await (await polishSetup(false))({ script: OWNER_RAW })).statusCode, 401);
  const post = await polishSetup();
  assert.equal((await post({ script: '  ' })).statusCode, 400);
  setAgentLlmForTests({ available: () => false, vision: () => false, async json() { return null; } });
  const r = await post({ script: OWNER_RAW });
  assert.equal(r.statusCode, 422, r.body);
  const b = r.json();
  assert.equal(b.ok, false);
  assert.equal(b.code, 'script_has_instructions');
  assert.ok(b.removed.length >= 2);
  assert.match(b.error, /instrucciones/i);
});
