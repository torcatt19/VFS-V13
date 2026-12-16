import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { SKIP, makeTestDb, type TestDb, track } from './helpers.js';

// Tokens FALSOS de prueba (no son credenciales reales).
const TOKEN_A = 'vf_test_token_aaaa1111';
const TOKEN_B = 'vf_test_token_bbbb2222';
const authA = { authorization: `Bearer ${TOKEN_A}` };
const authB = { authorization: `Bearer ${TOKEN_B}` };

function cfg() {
  return loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: `${TOKEN_A}:pro:100,${TOKEN_B}:pro:100`,
    ADMIN_API_KEY: 'admin_prueba_no_real',
    WEBHOOK_SECRET: 'hook_prueba_no_real',
  });
}

let db: TestDb;
before(async () => {
  if (!SKIP) db = await makeTestDb('gw');
});
after(async () => {
  if (db) await db.drop();
});

test('A14 Gateway con PostgreSQL: crear, cerrar, reabrir y leer; eventos y aislamiento por licencia', { skip: SKIP }, async () => {
  const g1 = track(await buildGatewayApp(cfg(), { databaseUrl: db.url, stateFilePath: null }));
  const health = (await g1.app.inject({ method: 'GET', url: '/v1/health' })).json();
  assert.equal(health.persistenceMode, 'postgres');
  assert.equal(health.persistenceEnabled, true);
  assert.equal(health.database.ok, true);
  assert.ok(!JSON.stringify(health).includes('postgres://'), 'la salud publica no expone la conexion');

  const mk = async (auth: Record<string, string>, id: string, title: string) =>
    g1.app.inject({ method: 'POST', url: '/v1/projects', headers: auth, payload: { id, title, payload: { scenes: [{ durationSec: 4 }] } } });
  assert.equal((await mk(authA, 'proy_a_1', 'Video de A')).statusCode, 200);
  assert.equal((await mk(authB, 'proy_b_1', 'Video de B')).statusCode, 200);

  // Un job que cambia de estado genera eventos
  const recA = g1.ctx.auth.authenticateBearer(authA.authorization)!;
  const job = g1.ctx.jobStore.create({ engine: 'render', provider: 'json2video', licenseId: recA.licenseId, creditCost: 3 });
  g1.ctx.jobStore.update(job.id, { status: 'processing', progress: 30 });
  g1.ctx.jobStore.update(job.id, { status: 'completed', progress: 100 });
  await g1.ctx.durable!.stateStore.flush();

  const ev1 = (await g1.app.inject({ method: 'GET', url: '/v1/events', headers: authA })).json();
  assert.equal(ev1.ok, true);
  assert.deepEqual(
    ev1.events.filter((e: { subjectId: string }) => e.subjectId === job.id).map((e: { type: string }) => e.type),
    ['job.created', 'job.completed'],
    'estados intermedios coalescidos por la escritura diferida: se ven creado y completado'
  );
  assert.ok(ev1.events.every((e: { workspaceId?: string }) => e.workspaceId === undefined), 'no se expone workspaceId');
  await g1.app.close(); // vacia y cierra el pool

  // "Reinicio" del Gateway
  const g2 = track(await buildGatewayApp(cfg(), { databaseUrl: db.url, stateFilePath: null }));
  const listA = (await g2.app.inject({ method: 'GET', url: '/v1/projects', headers: authA })).json();
  const listB = (await g2.app.inject({ method: 'GET', url: '/v1/projects', headers: authB })).json();
  assert.deepEqual(listA.projects.map((p: { id: string }) => p.id), ['proy_a_1']);
  assert.deepEqual(listB.projects.map((p: { id: string }) => p.id), ['proy_b_1']);
  assert.equal(g2.ctx.jobStore.get(job.id)!.status, 'completed', 'el job sobrevive al reinicio');

  const evA = (await g2.app.inject({ method: 'GET', url: '/v1/events', headers: authA })).json();
  const evB = (await g2.app.inject({ method: 'GET', url: '/v1/events', headers: authB })).json();
  assert.ok(evA.events.some((e: { subjectId: string }) => e.subjectId === job.id));
  assert.equal(evB.events.some((e: { subjectId: string }) => e.subjectId === job.id), false, 'B no ve eventos de A');

  // cursor y filtros
  const last = evA.events[evA.events.length - 1].id;
  const none = (await g2.app.inject({ method: 'GET', url: `/v1/events?after=${last}`, headers: authA })).json();
  assert.deepEqual(none.events, []);
  assert.equal(none.nextAfter, last);
  const filtered = (await g2.app.inject({ method: 'GET', url: `/v1/events?subjectId=${job.id}&limit=1`, headers: authA })).json();
  assert.equal(filtered.events.length, 1);

  // validacion y autenticacion
  assert.equal((await g2.app.inject({ method: 'GET', url: '/v1/events?after=abc', headers: authA })).statusCode, 400);
  assert.equal((await g2.app.inject({ method: 'GET', url: '/v1/events?limit=0', headers: authA })).statusCode, 400);
  assert.equal((await g2.app.inject({ method: 'GET', url: '/v1/events' })).statusCode, 401);
  await g2.app.close();
});

test('recuperacion tras reinicio: un render local interrumpido se marca fallido y se reembolsa una sola vez', { skip: SKIP }, async () => {
  const other = await makeTestDb('gw2');
  try {
    const g1 = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
    const rec = g1.ctx.auth.authenticateBearer(authA.authorization)!;
    g1.ctx.auth.consumeCredits(rec, 'render', 5, { reason: 'export_test' });
    const job = g1.ctx.jobStore.create({ engine: 'render', provider: 'ffmpeg_local', licenseId: rec.licenseId, creditCost: 5 });
    g1.ctx.jobStore.update(job.id, { status: 'processing', progress: 50 });
    await g1.app.close(); // el proceso "muere" con el render a medias

    const g2 = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
    const j = g2.ctx.jobStore.get(job.id)!;
    assert.equal(j.status, 'failed');
    assert.match(j.error || '', /interrumpido por reinicio/);
    assert.equal(j.creditsRefunded, true);
    const ledger = g2.ctx.stateStore.getCreditLedger(rec.licenseId);
    assert.equal(ledger.filter((e) => e.delta > 0).length, 1, 'un unico reembolso');
    await g2.app.close();

    const g3 = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
    assert.equal(g3.ctx.stateStore.getCreditLedger(rec.licenseId).filter((e) => e.delta > 0).length, 1, 'no se reembolsa de nuevo');
    assert.equal(g3.ctx.jobStore.get(job.id)!.status, 'failed');
    await g3.app.close();
  } finally {
    await other.drop();
  }
});

test('A13 sin DATABASE_URL el Gateway sigue en modo memoria/JSON y /v1/events avisa', async () => {
  const g = track(await buildGatewayApp(cfg(), { databaseUrl: null, stateFilePath: null }));
  const h = (await g.app.inject({ method: 'GET', url: '/v1/health' })).json();
  assert.equal(h.persistenceMode, 'memory');
  assert.equal(h.persistenceEnabled, false);
  assert.equal(h.database, undefined);
  const r = await g.app.inject({ method: 'GET', url: '/v1/events', headers: authA });
  assert.equal(r.statusCode, 503);
  assert.equal(r.json().code, 'events_unavailable');
  assert.equal(g.ctx.durable, undefined);
  await g.app.close();
});

test('si DATABASE_URL esta definida pero la base no responde, el Gateway aborta sin filtrar la clave', async () => {
  await assert.rejects(
    buildGatewayApp(cfg(), { databaseUrl: 'postgres://u_x:clave_zzz_77@127.0.0.1:1/nada', stateFilePath: null }),
    (err: Error) => {
      assert.match(err.message, /No se pudo abrir PostgreSQL/);
      assert.match(err.message, /quita DATABASE_URL/);
      assert.ok(!err.message.includes('clave_zzz_77') && !err.message.includes('u_x'));
      return true;
    }
  );
});
