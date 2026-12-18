import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerAgentRoutes } from './agents.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import { activityBus } from '../engines/agents/activity-bus.js';
import type { AgentLlm } from '../engines/agents/types.js';
import type { RouteDeps } from './types.js';

const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
afterEach(() => setAgentLlmForTests(null));

async function setup(opts: { authed?: boolean } = {}) {
  const calls = { n: 0 };
  const llm: AgentLlm = {
    available: () => true, vision: () => false,
    async json<T>(p: { validate: (r: unknown) => T | null }) { calls.n++; const d = p.validate({ summary: 'Resumen IA.' }); return d === null ? null : { data: d, meta }; },
  };
  setAgentLlmForTests(llm);
  const deps = {
    ctx: { config: { ffmpegBin: 'ffmpeg-no-existe-xyz', cloudflareAi: {} }, aiEngine: {} },
    requireLicense: (_r: unknown, reply: { code: (n: number) => { send: (b: unknown) => void } }) => { if (opts.authed === false) { reply.code(401).send({ ok: false, error: 'Licencia requerida' }); return null; } return { licenseId: String((_r as { headers: Record<string, string> }).headers.authorization).replace('Bearer ', '') }; },
  } as unknown as RouteDeps;
  let t = 1_000_000;
  const app = Fastify();
  registerAgentRoutes(app, deps, { systemCheck: { now: () => t } });
  await app.ready();
  const get = async (q = '', lic = 'LSC') => { const r = await app.inject({ method: 'GET', url: `/v1/agents/system-check${q}`, headers: { authorization: `Bearer ${lic}` } }); return { status: r.statusCode, json: r.json() as Record<string, any> }; };
  return { get, calls, advance: (ms: number) => { t += ms; } };
}

test('sin licencia -> 401', async () => {
  const { get } = await setup({ authed: false });
  assert.equal((await get()).status, 401);
});

test('devuelve items, summary y source; emite eventos del guardian', async () => {
  const before = activityBus.since('LSC', 0).length;
  const { get } = await setup();
  const r = await get();
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.items.length, 11);
  assert.equal(r.json.items.find((i: any) => i.id === 'ffmpeg').status, 'fail');
  assert.equal(r.json.source, 'ai');
  assert.equal(r.json.summary, 'Resumen IA.');
  const ev = activityBus.since('LSC', 0).slice(before).filter((e) => e.agent === 'guardian');
  assert.ok(ev.length >= 2);
  assert.equal(ev[0].state, 'working');
});

test('cache 60 s por licencia; refresh=1 y expiracion lo saltan', async () => {
  const { get, calls, advance } = await setup();
  await get(); await get();
  assert.equal(calls.n, 1);
  await get('?refresh=1');
  assert.equal(calls.n, 2);
  advance(59_000); await get();
  assert.equal(calls.n, 2);
  advance(2_000); await get();
  assert.equal(calls.n, 3);
});

test('la cache de la licencia A no se sirve a la licencia B', async () => {
  const { get, calls } = await setup();
  await get('', 'LA');
  await get('', 'LB');
  assert.equal(calls.n, 2);
  await get('', 'LA'); await get('', 'LB');
  assert.equal(calls.n, 2);
});

test('el Guardián emite en cada system-check, también cuando responde desde la caché', async () => {
  const { get } = await setup();
  await get('', 'LGCACHE');
  const first = activityBus.since('LGCACHE', 0).filter((e) => e.agent === 'guardian').length;
  await get('', 'LGCACHE');
  const ev = activityBus.since('LGCACHE', 0).filter((e) => e.agent === 'guardian');
  assert.ok(ev.length > first, 'la respuesta en caché también avisa a la Sala de control');
  assert.match(ev[ev.length - 1].text, /Guardián/);
  assert.equal(ev[ev.length - 1].state, 'done');
});
