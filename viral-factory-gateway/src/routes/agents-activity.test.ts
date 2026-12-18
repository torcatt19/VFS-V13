import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerAgentRoutes } from './agents.js';
import { activityBus } from '../engines/agents/activity-bus.js';
import type { RouteDeps } from './types.js';

function makeApp() {
  const deps = {
    ctx: { config: { ffmpegBin: 'ffmpeg-no-existe-xyz', cloudflareAi: {} }, aiEngine: {} },
    requireLicense: (r: { headers: Record<string, string | undefined> }, reply: { code: (n: number) => { send: (b: unknown) => void } }) => {
      const auth = r.headers.authorization;
      if (!auth || !auth.startsWith('Bearer ')) { reply.code(401).send({ ok: false, error: 'Licencia requerida' }); return null; }
      return { licenseId: auth.slice(7) };
    },
  } as unknown as RouteDeps;
  const app = Fastify();
  registerAgentRoutes(app, deps);
  return app;
}

test('GET /v1/agents/activity sin licencia -> 401 (y el stream tambien)', async () => {
  const app = makeApp();
  await app.ready();
  assert.equal((await app.inject({ method: 'GET', url: '/v1/agents/activity' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/v1/agents/activity/stream' })).statusCode, 401);
  // ?token= no se acepta: los secretos no viajan en la URL.
  assert.equal((await app.inject({ method: 'GET', url: '/v1/agents/activity/stream?token=LACT1' })).statusCode, 401);
  await app.close();
});

test('?after filtra, no devuelve licenseId y no mezcla licencias', async () => {
  const app = makeApp();
  await app.ready();
  const a1 = activityBus.emit({ licenseId: 'LACT1', agent: 'director', state: 'thinking', text: 'uno' });
  const a2 = activityBus.emit({ licenseId: 'LACT1', agent: 'producer', state: 'working', text: 'dos' });
  activityBus.emit({ licenseId: 'LACT-OTRA', agent: 'inspector', state: 'working', text: 'ajena' });
  const get = async (q: string) => {
    const r = await app.inject({ method: 'GET', url: `/v1/agents/activity${q}`, headers: { authorization: 'Bearer LACT1' } });
    return { status: r.statusCode, json: r.json() as { ok: boolean; events: Array<Record<string, unknown>>; nextAfter: number } };
  };
  const all = await get('');
  assert.equal(all.status, 200);
  assert.equal(all.json.ok, true);
  assert.deepEqual(all.json.events.map((e) => e.text), ['uno', 'dos']);
  assert.ok(all.json.events.every((e) => !('licenseId' in e)));
  assert.equal(all.json.nextAfter, a2.seq);
  const after = await get(`?after=${a1.seq}`);
  assert.deepEqual(after.json.events.map((e) => e.text), ['dos']);
  const none = await get(`?after=${a2.seq}`);
  assert.deepEqual(none.json.events, []);
  assert.equal(none.json.nextAfter, a2.seq);
  const bad = await get('?after=abc');
  assert.equal(bad.status, 200);
  assert.deepEqual(bad.json.events.map((e) => e.text), ['uno', 'dos']);
  await app.close();
});

test('stream: text/event-stream, envia los eventos emitidos de su licencia y se desuscribe al cerrar', async () => {
  const app = makeApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as { port: number }).port;
  const ctrl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/v1/agents/activity/stream`, { headers: { authorization: 'Bearer LSTREAM' }, signal: ctrl.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  setTimeout(() => {
    activityBus.emit({ licenseId: 'LSTREAM-OTRA', agent: 'guardian', state: 'working', text: 'no-deberia-llegar' });
    activityBus.emit({ licenseId: 'LSTREAM', agent: 'director', state: 'thinking', text: 'hola-stream' });
  }, 50);
  const deadline = Date.now() + 3000;
  while (!buf.includes('hola-stream') && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
  }
  assert.match(buf, /event: activity\n(id: \d+\n)?data: \{.*"hola-stream".*\}\n\n/);
  assert.ok(!buf.includes('no-deberia-llegar'));
  assert.ok(!buf.includes('"licenseId"'));
  ctrl.abort();
  await reader.cancel().catch(() => {});
  // Al cerrar el cliente, el servidor quita la suscripcion (app.close no se queda colgado).
  await new Promise((r) => setTimeout(r, 100));
  const subs = (activityBus as unknown as { subs: Map<string, Set<unknown>> }).subs.get('LSTREAM');
  assert.equal(subs?.size ?? 0, 0);
  await app.close();
});

test('stream abierto no bloquea app.close()', async () => {
  const app = makeApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as { port: number }).port;
  const res = await fetch(`http://127.0.0.1:${port}/v1/agents/activity/stream`, { headers: { authorization: 'Bearer LCLOSE' } });
  assert.equal(res.status, 200);
  const t0 = Date.now();
  await app.close();
  assert.ok(Date.now() - t0 < 2000);
  const subs = (activityBus as unknown as { subs: Map<string, Set<unknown>> }).subs.get('LCLOSE');
  assert.equal(subs?.size ?? 0, 0);
  await res.body?.cancel().catch(() => {});
});
