import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventLog } from '../../src/core/db/event-log.js';
import { openDurable } from '../../src/core/db/index.js';
import { Migrator } from '../../src/core/db/migrator.js';
import { PgStateStore } from '../../src/core/db/pg-state-store.js';
import { WorkspaceRegistry } from '../../src/core/db/workspaces.js';
import { PersistentStateStore, type PersistedStudioProject } from '../../src/core/state-store.js';
import type { GatewayJob } from '../../src/core/job-store.js';
import { SKIP, makeTestDb, type TestDb, track } from './helpers.js';

let db: TestDb;
before(async () => {
  if (SKIP) return;
  db = await makeTestDb('st');
  await new Migrator(db.pool).up();
});
after(async () => {
  if (db) await db.drop();
});

const now = () => new Date().toISOString();

function project(licenseId: string, id: string, title = 'Proyecto ' + id): PersistedStudioProject {
  return {
    id, licenseId, title, aspectRatio: '9:16', subtitleStyle: 'viral', sceneCount: 3,
    totalDurationSec: 30, payload: { escenas: [{ n: 1 }] }, createdAt: now(), updatedAt: now(),
  };
}

function job(licenseId: string, id: string, status: GatewayJob['status'] = 'queued'): GatewayJob {
  return {
    id, engine: 'render', kind: 'composition_export', provider: 'ffmpeg_local', licenseId, status,
    progress: 0, creditCost: 5, creditsRefunded: false, logs: [], createdAt: now(), updatedAt: now(),
  };
}

async function open(pool = db.pool, opts = {}) {
  const reg = new WorkspaceRegistry(pool);
  await reg.list();
  const store = track(new PgStateStore(pool, reg, { debounceMs: 5, ...opts }));
  await store.hydrate();
  return { store, reg };
}

test('A10 proyectos, jobs, creditos, assets, licencias e idempotencia sobreviven a un reinicio', { skip: SKIP }, async () => {
  const { store } = await open();
  store.saveProject(project('lic-1', 'p1'));
  store.saveProject(project('lic-1', 'p2'));
  store.saveJobs([job('lic-1', 'job_render_a1')]);
  store.saveIdempotencyRecords([{ key: 'idem-1', licenseId: 'lic-1', jobId: 'job_render_a1', createdAt: now() }]);
  store.appendCreditLedger({ id: 'led_1', licenseId: 'lic-1', engine: 'render', delta: -5, reason: 'export', jobId: 'job_render_a1', timestamp: now() });
  store.saveAsset({ id: 'as_1', licenseId: 'lic-1', kind: 'audio', provider: 'edge_tts', url: 'http://x/a.wav', createdAt: now() });
  store.saveLicenseState('lic-1', { creditsUsed: 5, requestsByEngine: { ingest: 0, ai: 0, media: 0, render: 1 }, lastUsedAt: now() });
  await store.flush();

  // "Reinicio": proceso nuevo con pool nuevo
  const { store: s2 } = await open(db.reopen());
  assert.deepEqual(s2.listProjects('lic-1').map((p) => p.id).sort(), ['p1', 'p2']);
  assert.equal(s2.getProject('lic-1', 'p1')!.title, 'Proyecto p1');
  assert.deepEqual(s2.getProject('lic-1', 'p1')!.payload, { escenas: [{ n: 1 }] });
  assert.equal(s2.getJobs().length, 1);
  assert.equal(s2.getJobs()[0].id, 'job_render_a1');
  assert.equal(s2.getIdempotencyRecords()[0].key, 'idem-1');
  assert.equal(s2.getCreditLedger('lic-1')[0].delta, -5);
  assert.equal(s2.getCreditLedger('lic-1')[0].jobId, 'job_render_a1');
  assert.equal(s2.listAssets('lic-1')[0].id, 'as_1');
  assert.equal(s2.getLicenseState('lic-1')!.creditsUsed, 5);
  assert.equal(s2.isPersistent(), true);
  assert.equal(s2.persistenceMode(), 'postgres');

  // Borrar un proyecto tambien persiste
  assert.equal(s2.deleteProject('lic-1', 'p2'), true);
  await s2.flush();
  const { store: s3 } = await open(db.reopen());
  assert.deepEqual(s3.listProjects('lic-1').map((p) => p.id), ['p1']);
});

test('A10 la escritura diferida llega sola a la base (sin flush explicito)', { skip: SKIP }, async () => {
  const { store } = await open(db.reopen());
  store.saveProject(project('lic-auto', 'pa'));
  for (let i = 0; i < 40 && store.getHealth().pendingWrites; i++) await new Promise((r) => setTimeout(r, 25));
  const r = await db.pool.query(
    `SELECT count(*)::int AS n FROM studio_projects p JOIN workspaces w ON w.id = p.workspace_id WHERE w.slug = 'lic-auto'`
  );
  assert.equal(r.rows[0].n, 1);
});

test('A11 aislamiento: una licencia no ve ni toca los datos de otra', { skip: SKIP }, async () => {
  const { store } = await open(db.reopen());
  store.saveProject(project('lic-X', 'pX'));
  store.saveProject(project('lic-Y', 'pY'));
  await store.flush();
  const { store: s2 } = await open(db.reopen());
  assert.deepEqual(s2.listProjects('lic-X').map((p) => p.id), ['pX']);
  assert.deepEqual(s2.listProjects('lic-Y').map((p) => p.id), ['pY']);
  assert.equal(s2.getProject('lic-X', 'pY'), undefined);
  const rows = await db.pool.query(
    `SELECT w.slug, p.id FROM studio_projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id IN ('pX','pY') ORDER BY 1`
  );
  assert.deepEqual(rows.rows.map((r) => `${r.slug}:${r.id}`), ['lic-X:pX', 'lic-Y:pY']);
});

test('el mismo id de proyecto en dos workspaces no colisiona', { skip: SKIP }, async () => {
  const { store } = await open(db.reopen());
  store.saveProject(project('lic-P', 'comun', 'de P'));
  store.saveProject(project('lic-Q', 'comun', 'de Q'));
  await store.flush();
  const { store: s2 } = await open(db.reopen());
  assert.equal(s2.getProject('lic-P', 'comun')!.title, 'de P');
  assert.equal(s2.getProject('lic-Q', 'comun')!.title, 'de Q');
});

test('los cambios de estado de un job y los movimientos de creditos generan eventos', { skip: SKIP }, async () => {
  const { store, reg } = await open(db.reopen());
  const j = job('lic-ev', 'job_ev_1');
  store.saveJobs([j]);
  await store.flush();
  store.saveJobs([{ ...j, status: 'processing', progress: 40, updatedAt: now() }]);
  await store.flush();
  store.saveJobs([{ ...j, status: 'processing', progress: 60, updatedAt: now() }]);
  await store.flush(); // mismo estado: sin evento nuevo
  store.saveJobs([{ ...j, status: 'failed', error: 'fallo con Bearer abcdef123456', updatedAt: now() }]);
  store.appendCreditLedger({ id: 'led_ev_1', licenseId: 'lic-ev', engine: 'render', delta: -5, reason: 'cargo', jobId: 'job_ev_1', timestamp: now() });
  store.appendCreditLedger({ id: 'led_ev_2', licenseId: 'lic-ev', engine: 'render', delta: 5, reason: 'reembolso', jobId: 'job_ev_1', timestamp: now() });
  await store.flush();
  const ws = await reg.resolve('lic-ev');
  const evs = await new EventLog(db.pool).list({ workspaceId: ws.id, subjectId: 'job_ev_1' });
  assert.deepEqual(
    evs.map((e) => e.type),
    ['job.created', 'job.processing', 'job.failed', 'credits.charged', 'credits.refunded']
  );
  assert.ok(!JSON.stringify(evs).includes('abcdef123456'), 'el error del job se guarda redactado');
});

test('A15 si PostgreSQL falla no se lanza en la peticion, se refleja en salud y se recupera', { skip: SKIP }, async () => {
  const { store } = await open(db.reopen(), { retryMs: 50 });
  store.saveProject(project('lic-F', 'pF1'));
  await store.flush();
  await db.pool.query('ALTER TABLE studio_projects RENAME TO studio_projects_roto');
  try {
    assert.doesNotThrow(() => store.saveProject(project('lic-F', 'pF2')), 'escribir no lanza aunque la base falle');
    assert.equal(store.listProjects('lic-F').length, 2, 'la memoria sigue funcionando');
    await assert.rejects(store.flush(), /No se pudo guardar en PostgreSQL/);
    const h = store.getHealth();
    assert.ok(h.failures >= 1);
    assert.equal(h.pendingWrites, true);
    assert.ok(h.lastError && !h.lastError.includes('@'), 'el error no incluye credenciales');
  } finally {
    await db.pool.query('ALTER TABLE studio_projects_roto RENAME TO studio_projects');
  }
  await store.flush(); // ahora si: lo pendiente se escribe
  assert.equal(store.getHealth().lastError, null);
  const { store: s2 } = await open(db.reopen());
  assert.deepEqual(s2.listProjects('lic-F').map((p) => p.id).sort(), ['pF1', 'pF2']);
});

test('A12 importacion unica desde el JSON existente, sin modificarlo', { skip: SKIP }, async () => {
  const other = await makeTestDb('imp');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-imp-'));
  const file = path.join(dir, 'gateway-state.json');
  try {
    const src = new PersistentStateStore(file);
    src.saveProject(project('lic-J', 'pj1'));
    src.saveJobs([job('lic-J', 'job_j1', 'completed')]);
    src.appendCreditLedger({ id: 'led_j1', licenseId: 'lic-J', engine: 'render', delta: -3, reason: 'x', timestamp: now() });
    src.saveLicenseState('lic-J', { creditsUsed: 3, requestsByEngine: { ingest: 0, ai: 0, media: 0, render: 1 }, lastUsedAt: now() });
    const before = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

    const d1 = track(await openDurable({ connectionString: other.url, importJsonPath: file }));
    assert.deepEqual(d1.importResult, { projects: 1, jobs: 1, creditLedger: 1, assets: 0, licenses: 1 });
    assert.equal(d1.stateStore.getProject('lic-J', 'pj1')!.title, 'Proyecto pj1');
    await d1.stateStore.flush();
    await d1.pool.end();

    const after1 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(after1, before, 'el JSON original no se modifica');

    const d2 = track(await openDurable({ connectionString: other.url, importJsonPath: file }));
    assert.equal(d2.importResult, 'already_imported', 'no se importa dos veces');
    assert.equal(d2.stateStore.listProjects('lic-J').length, 1);
    assert.equal(d2.stateStore.getCreditLedger('lic-J').length, 1, 'sin duplicados');
    await d2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await other.drop();
  }
});

test('openDurable: base con datos previos no se pisa con el JSON; sin JSON informa no_json', { skip: SKIP }, async () => {
  const other = await makeTestDb('imp2');
  try {
    const d0 = track(await openDurable({ connectionString: other.url, importJsonPath: '/ruta/que/no/existe.json' }));
    assert.equal(d0.importResult, 'no_json');
    d0.stateStore.saveProject(project('lic-K', 'pk'));
    await d0.close();
    await other.pool.query(`DELETE FROM app_meta`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-imp2-'));
    const file = path.join(dir, 's.json');
    new PersistentStateStore(file).saveProject(project('lic-K', 'otro'));
    const d1 = track(await openDurable({ connectionString: other.url, importJsonPath: file }));
    assert.equal(d1.importResult, 'skipped_nonempty');
    assert.deepEqual(d1.stateStore.listProjects('lic-K').map((p) => p.id), ['pk']);
    await d1.close();
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    await other.drop();
  }
});

test('openDurable: error de conexion no filtra usuario ni clave', { skip: SKIP }, async () => {
  await assert.rejects(
    openDurable({ connectionString: 'postgres://usuario_x:clave_secreta_9@127.0.0.1:1/nada' }),
    (err: Error) => {
      assert.match(err.message, /No se pudo abrir PostgreSQL/);
      assert.ok(!err.message.includes('clave_secreta_9'));
      assert.ok(!err.message.includes('usuario_x'));
      return true;
    }
  );
});

test('H3 fail-closed sin ventana: isDegraded() sigue siendo true MIENTRAS un reintento esta en curso, y vuelve a false al confirmarse', { skip: SKIP }, async () => {
  const { store } = await open(db.reopen(), { retryMs: 60_000 }); // sin reintento automatico: lo disparamos a mano
  store.saveProject(project('lic-W', 'pW1'));
  await store.flush();
  // 1) primer intento: falla de verdad (tabla renombrada) -> degradado
  await db.pool.query('ALTER TABLE studio_projects RENAME TO studio_projects_roto');
  try {
    store.saveProject(project('lic-W', 'pW2'));
    await assert.rejects(store.flush(), /No se pudo guardar en PostgreSQL/);
    assert.equal(store.isDegraded(), true);
  } finally {
    await db.pool.query('ALTER TABLE studio_projects_roto RENAME TO studio_projects');
  }
  // 2) reintento "en vuelo": se detiene dentro de la escritura para observar el estado a mitad del intento
  const internals = store as unknown as { writeChanges: () => Promise<void> };
  const realWrite = internals.writeChanges.bind(store);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let inside!: () => void;
  const entered = new Promise<void>((r) => (inside = r));
  internals.writeChanges = async () => {
    inside();
    await gate;
    return realWrite();
  };
  const retry = store.flush();
  await entered;
  try {
    assert.equal(store.isDegraded(), true, 'durante el reintento sigue cerrado: no entra ninguna escritura nueva');
    assert.equal(store.hasPendingWrites(), true);
  } finally {
    release();
  }
  await retry;
  assert.equal(store.isDegraded(), false, 'confirmado: vuelve a aceptar escrituras');
  assert.equal(store.hasPendingWrites(), false);
  const { store: s2 } = await open(db.reopen());
  assert.deepEqual(s2.listProjects('lic-W').map((p) => p.id).sort(), ['pW1', 'pW2'], 'nada se perdio');
});
