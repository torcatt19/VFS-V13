import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { EVENT_TYPES } from '../../src/core/db/event-types.js';
import { Migrator } from '../../src/core/db/migrator.js';
import { PgStateStore } from '../../src/core/db/pg-state-store.js';
import { QueueWorker } from '../../src/core/db/queue-worker.js';
import { WorkQueue } from '../../src/core/db/work-queue.js';
import { WorkspaceRegistry, ensureWorkspace, type Workspace } from '../../src/core/db/workspaces.js';
import type { GatewayJob } from '../../src/core/job-store.js';
import { SKIP, makeTestDb, sleep, type TestDb, track, trackClose } from './helpers.js';

const TOKEN = 'vf_test_token_dddd4444';
const auth = { authorization: `Bearer ${TOKEN}` };
const ADMIN = 'admin_prueba_no_real';

const cfg = () =>
  loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: `${TOKEN}:pro:100`,
    ADMIN_API_KEY: ADMIN,
    WEBHOOK_SECRET: 'hook_prueba_no_real',
  });

let db: TestDb;
let ws: Workspace;
let q: WorkQueue;
before(async () => {
  if (SKIP) return;
  db = await makeTestDb('hard');
  await new Migrator(db.pool).up();
  ws = await ensureWorkspace(db.pool, 'lic-H');
  q = new WorkQueue(db.pool, { baseBackoffMs: 20, maxBackoffMs: 50 });
});
after(async () => {
  if (db) await db.drop();
});

const now = () => new Date().toISOString();
const job = (licenseId: string, id: string, status: GatewayJob['status']): GatewayJob => ({
  id, engine: 'render', kind: 'composition_export', provider: 'ffmpeg_local', licenseId, status,
  progress: 0, creditCost: 5, creditsRefunded: false, logs: [], createdAt: now(), updatedAt: now(),
});

/** Trigger temporal que hace fallar la insercion de un tipo de evento concreto (simula caida en mitad de la transaccion). */
async function breakEvents(type: string) {
  await db.pool.query(`
    CREATE OR REPLACE FUNCTION t_fail_ev() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.type = '${type}' THEN RAISE EXCEPTION 'fallo simulado al escribir evento'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER t_fail_ev BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION t_fail_ev();`);
}
async function fixEvents() {
  await db.pool.query('DROP TRIGGER IF EXISTS t_fail_ev ON event_log; DROP FUNCTION IF EXISTS t_fail_ev();');
}

test('A4 el event log no admite UPDATE, DELETE ni TRUNCATE desde SQL de aplicacion', { skip: SKIP }, async () => {
  await db.pool.query(`INSERT INTO event_log (workspace_id, type) VALUES ($1, 'x.test')`, [ws.id]);
  await assert.rejects(db.pool.query(`UPDATE event_log SET type='otro'`), /solo anadir/);
  await assert.rejects(db.pool.query(`DELETE FROM event_log`), /solo anadir/);
  await assert.rejects(db.pool.query(`TRUNCATE event_log`), /TRUNCATE no permitido/);
  const n = (await db.pool.query(`SELECT count(*)::int n FROM event_log WHERE type='x.test'`)).rows[0].n;
  assert.equal(n, 1, 'el evento sigue ahi');
});

test('C2 atomicidad de la cola: si falla el evento, complete() se revierte por completo', { skip: SKIP }, async () => {
  const { job: j } = await q.enqueue({ workspaceId: ws.id, type: 'at', queue: 'atom' });
  const [c] = await q.claim({ workerId: 'w1', queue: 'atom' });
  await breakEvents('queue.completed');
  try {
    await assert.rejects(q.complete(j.id, 'w1', c.attempts, { ok: 1 }), /fallo simulado/);
  } finally {
    await fixEvents();
  }
  const after = await q.get(ws.id, j.id);
  assert.equal(after!.status, 'running', 'el estado no cambio sin su evento');
  assert.equal(after!.result, null);
  assert.equal((await db.pool.query(`SELECT count(*)::int n FROM event_log WHERE subject_id=$1 AND type='queue.completed'`, [j.id])).rows[0].n, 0);
  assert.equal(await q.complete(j.id, 'w1', c.attempts, { ok: 2 }), true, 'con la base sana se completa y deja su evento');
});

test('C2 atomicidad del estado: si falla un evento, el flush revierte TODA la transaccion y el estado queda pendiente, no "guardado"', { skip: SKIP }, async () => {
  const reg = new WorkspaceRegistry(db.pool);
  await reg.list();
  const store = track(new PgStateStore(db.pool, reg, { debounceMs: 5, retryMs: 50 }));
  await store.hydrate();
  store.saveJobs([job('lic-AT', 'job_at1', 'queued')]);
  await store.flush();
  store.saveJobs([job('lic-AT', 'job_at1', 'completed')]);
  await breakEvents('job.completed');
  try {
    await assert.rejects(store.flush(), /No se pudo guardar en PostgreSQL/);
    const row = (await db.pool.query(`SELECT data->>'status' s FROM gateway_jobs WHERE id='job_at1'`)).rows[0];
    assert.equal(row.s, 'queued', 'la fila NO avanzo: estado y evento van en la misma transaccion');
    assert.equal(store.getHealth().pendingWrites, true);
    assert.equal(store.isDegraded(), true);
  } finally {
    await fixEvents();
  }
  await store.flush();
  assert.equal((await db.pool.query(`SELECT data->>'status' s FROM gateway_jobs WHERE id='job_at1'`)).rows[0].s, 'completed');
  assert.equal(store.isDegraded(), false);
  await store.close();
});

test('C3 duplicados: efecto externo ya hecho + muerte antes de complete(); el reintento usa la misma clave y el efecto ocurre una vez', { skip: SKIP }, async () => {
  await db.pool.query('CREATE TABLE efectos (clave text PRIMARY KEY, veces int NOT NULL DEFAULT 1)');
  const { job: j } = await q.enqueue({ workspaceId: ws.id, type: 'efecto', queue: 'dup', idempotencyKey: 'trabajo-dup-1' });
  // Proceso 1: reclama, ejecuta el efecto y "muere" sin registrar el resultado
  const [c] = await q.claim({ workerId: 'proceso-1', queue: 'dup', leaseMs: 1000 });
  await db.pool.query('INSERT INTO efectos (clave) VALUES ($1) ON CONFLICT (clave) DO UPDATE SET veces = efectos.veces + 1', [c.idempotencyKey]);
  await db.pool.query(`UPDATE work_queue SET locked_until = now() - interval '1 second' WHERE id=$1`, [j.id]);
  assert.equal((await q.recoverExpired()).length, 1);
  // Proceso 2: reejecuta el MISMO trabajo; el manejador es idempotente por ctx.idempotencyKey
  const w = new QueueWorker(q, { queue: 'dup', pollIntervalMs: 20, leaseMs: 2000 });
  trackClose(() => w.stop());
  const keys: string[] = [];
  w.register('efecto', async (ctx) => {
    keys.push(ctx.idempotencyKey);
    const r = await db.pool.query('INSERT INTO efectos (clave) VALUES ($1) ON CONFLICT (clave) DO NOTHING RETURNING clave', [ctx.idempotencyKey]);
    return { aplicado: r.rowCount === 1 };
  });
  w.start();
  for (let i = 0; i < 100 && (await q.get(ws.id, j.id))!.status !== 'succeeded'; i++) await sleep(30);
  await w.stop();
  assert.deepEqual(keys, ['trabajo-dup-1'], 'se re-ejecuto una vez, con la misma clave');
  assert.equal((await q.get(ws.id, j.id))!.result && ((await q.get(ws.id, j.id))!.result as { aplicado: boolean }).aplicado, false, 'la 2a ejecucion detecto el efecto previo');
  const efectos = (await db.pool.query('SELECT veces FROM efectos WHERE clave=$1', ['trabajo-dup-1'])).rows;
  assert.equal(efectos.length, 1);
  assert.equal(efectos[0].veces, 1, 'un unico efecto');
});

test('C4 eventos de administracion y seguridad: se auditan en sys:system y no exponen secretos; una accion admin sin auditoria NO se aplica', { skip: SKIP }, async () => {
  const other = await makeTestDb('audit');
  try {
    const g = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
    // intento sin credenciales -> security.denied (limitado en frecuencia)
    for (let i = 0; i < 5; i++) await g.app.inject({ method: 'GET', url: '/v1/projects?token=SECRETO_EN_QUERY' });
    await g.app.inject({ method: 'GET', url: '/v1/admin/engines', headers: { 'x-admin-key': 'clave_mala_zzz' } });
    const r = await g.app.inject({ method: 'PATCH', url: '/v1/admin/engines/render', headers: { 'x-admin-key': ADMIN }, payload: { enabled: true } });
    assert.equal(r.statusCode, 200);
    for (let i = 0; i < 40; i++) {
      const n = (await other.pool.query(`SELECT count(*)::int n FROM event_log WHERE type = 'security.denied'`)).rows[0].n;
      if (n >= 2) break;
      await sleep(25);
    }
    const ev = (await other.pool.query(`SELECT e.type, e.subject_id, e.actor, e.payload FROM event_log e JOIN workspaces w ON w.id=e.workspace_id WHERE w.slug='sys:system' ORDER BY e.id`)).rows;
    const types = ev.map((e) => e.type);
    assert.ok(types.includes(EVENT_TYPES.adminEngineUpdated));
    assert.equal(types.filter((t) => t === EVENT_TYPES.securityDenied).length, 2, '5 intentos seguidos de licencia = 1 evento (limitado) + 1 de admin');
    const dump = JSON.stringify(ev);
    assert.ok(!dump.includes('SECRETO_EN_QUERY') && !dump.includes('clave_mala_zzz') && !dump.includes(ADMIN), 'sin secretos ni query string en eventos');

    // Auditoria rota => la accion admin se rechaza y NO se aplica
    await other.pool.query(`CREATE FUNCTION t_f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'x'; END $$;
      CREATE TRIGGER t_f BEFORE INSERT ON event_log FOR EACH ROW WHEN (NEW.type LIKE 'admin.%') EXECUTE FUNCTION t_f();`);
    const before = g.ctx.config.engines.render.enabled;
    const r2 = await g.app.inject({ method: 'PATCH', url: '/v1/admin/engines/render', headers: { 'x-admin-key': ADMIN }, payload: { enabled: !before } });
    assert.equal(r2.statusCode, 503);
    assert.equal(g.ctx.config.engines.render.enabled, before, 'la configuracion no cambio');
    await g.app.close();
  } finally {
    await other.drop();
  }
});

test('C4 eventos de proyecto: crear, modificar y borrar quedan en la linea de tiempo en orden', { skip: SKIP }, async () => {
  const other = await makeTestDb('pev');
  try {
    const g = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
    const body = { id: 'proy_ev', title: 'Uno', payload: { scenes: [{ durationSec: 4 }] } };
    assert.equal((await g.app.inject({ method: 'POST', url: '/v1/projects', headers: auth, payload: body })).statusCode, 200);
    assert.equal((await g.app.inject({ method: 'POST', url: '/v1/projects', headers: auth, payload: { ...body, title: 'Dos' } })).statusCode, 200);
    const del = await g.app.inject({ method: 'DELETE', url: '/v1/projects/proy_ev', headers: auth });
    assert.equal(del.statusCode, 200);
    const ev = (await g.app.inject({ method: 'GET', url: '/v1/events?subjectId=proy_ev', headers: auth })).json();
    assert.deepEqual(ev.events.map((e: { type: string }) => e.type), ['project.created', 'project.updated', 'project.deleted']);
    await g.app.close();
  } finally {
    await other.drop();
  }
});

test('C5 /v1/events: limite maximo, paginacion completa sin huecos ni repetidos y rechazo de parametros invalidos', { skip: SKIP }, async () => {
  const other = await makeTestDb('pag');
  try {
    const g = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
    const lic = g.ctx.auth.authenticateBearer(auth.authorization)!.licenseId;
    const reg = g.ctx.durable!.workspaces;
    const wsId = (await reg.resolve(lic)).id;
    for (let i = 0; i < 25; i++) await g.ctx.durable!.events.append({ workspaceId: wsId, type: 'x.seed', subjectType: 'seed', subjectId: String(i) });
    const seen: number[] = [];
    let after = 0;
    for (let page = 0; page < 20; page++) {
      const r = (await g.app.inject({ method: 'GET', url: `/v1/events?type=x.seed&limit=7&after=${after}`, headers: auth })).json();
      if (r.events.length === 0) break;
      assert.ok(r.events.length <= 7);
      seen.push(...r.events.map((e: { id: number }) => e.id));
      after = r.nextAfter;
    }
    assert.equal(seen.length, 25);
    assert.equal(new Set(seen).size, 25, 'sin repetidos');
    assert.deepEqual([...seen].sort((a, b) => a - b), seen, 'en orden');
    const big = (await g.app.inject({ method: 'GET', url: '/v1/events?type=x.seed&limit=99999', headers: auth })).json();
    assert.equal(big.events.length, 25, 'limite grande aceptado pero acotado a 500 en servidor');
    for (const bad of ['limit=-1', 'limit=abc', 'after=-5', 'after=1.5x']) {
      assert.equal((await g.app.inject({ method: 'GET', url: `/v1/events?${bad}`, headers: auth })).statusCode, 400, bad);
    }
    await g.app.close();
  } finally {
    await other.drop();
  }
});
