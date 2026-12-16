import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBackup, restoreBackup, verifyBackup } from '../../src/core/db/backup.js';
import { openDurable } from '../../src/core/db/index.js';
import { Migrator } from '../../src/core/db/migrator.js';
import { MIGRATIONS } from '../../src/core/db/migrations/index.js';
import { ensureWorkspace } from '../../src/core/db/workspaces.js';
import { PersistentStateStore, type PersistedStudioProject } from '../../src/core/state-store.js';
import { SKIP, makeTestDb, type TestDb, track } from './helpers.js';

const defaultBin = '/usr/lib/postgresql/16/bin';
const pgBinDir = process.env.PG_BIN_DIR || (fs.existsSync(defaultBin) ? defaultBin : undefined);
const hasTools = spawnSync(pgBinDir ? path.join(pgBinDir, 'pg_dump') : 'pg_dump', ['--version']).status === 0;
const SKIP_TOOLS = SKIP || (hasTools ? false : 'pg_dump/pg_restore no disponibles: pruebas de respaldo omitidas');

let db: TestDb;
let tmp: string;
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-bk-'));
  if (!SKIP) db = await makeTestDb('bk');
});
after(async () => {
  if (db) await db.drop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const now = () => new Date().toISOString();
const project = (licenseId: string, id: string): PersistedStudioProject => ({
  id, licenseId, title: 'P ' + id, aspectRatio: '9:16', subtitleStyle: 'viral', sceneCount: 1,
  totalDurationSec: 5, payload: {}, createdAt: now(), updatedAt: now(),
});

test('C6 respaldo verificado -> rollback destructivo -> restauracion: los datos vuelven; un respaldo alterado se rechaza', { skip: SKIP_TOOLS }, async () => {
  const m = new Migrator(db.pool);
  await m.up();
  const ws = await ensureWorkspace(db.pool, 'lic-BK');
  await db.pool.query(`INSERT INTO studio_projects (workspace_id, id, title, data, created_at, updated_at) VALUES ($1,'pbk1','Uno','{}'::jsonb, now(), now())`, [ws.id]);
  await db.pool.query(`INSERT INTO event_log (workspace_id, type) VALUES ($1,'bk.test')`, [ws.id]);

  const b = await createBackup({ connectionString: db.url, dir: tmp, schema: db.schema, pgBinDir });
  assert.ok(b.bytes > 0 && b.tocEntries > 0 && /^[0-9a-f]{64}$/.test(b.sha256));
  assert.equal((await verifyBackup(b.file, pgBinDir)).sha256, b.sha256);

  // alterado => rechazado
  const bad = path.join(tmp, 'alterado.dump');
  fs.copyFileSync(b.file, bad);
  fs.copyFileSync(`${b.file}.sha256`, `${bad}.sha256`);
  const buf = fs.readFileSync(bad);
  buf[Math.floor(buf.length / 2)] ^= 0xff;
  fs.writeFileSync(bad, buf);
  await assert.rejects(verifyBackup(bad, pgBinDir), /SHA-256 del respaldo no coincide/);

  // rollback destructivo de TODO (con 3 migraciones, el event_log se elimina)
  await m.down(MIGRATIONS.length);
  const gone = await db.pool.query(`SELECT to_regclass('studio_projects') AS t`);
  assert.equal(gone.rows[0].t, null, 'las tablas ya no existen');

  await restoreBackup({ connectionString: db.url, file: b.file, schema: db.schema, pgBinDir });
  const back = await db.pool.query(`SELECT id FROM studio_projects`);
  assert.deepEqual(back.rows.map((r) => r.id), ['pbk1'], 'el dato se recupero');
  const ev = await db.pool.query(`SELECT count(*)::int n FROM event_log WHERE type='bk.test'`);
  assert.equal(ev.rows[0].n, 1, 'el event log tambien');
  await assert.rejects(db.pool.query('TRUNCATE event_log'), /no permitido/, 'el trigger de inmutabilidad tambien se restauro');
});

test('C6 un respaldo no se acepta si falta su .sha256', { skip: SKIP_TOOLS }, async () => {
  const b = await createBackup({ connectionString: db.url, dir: tmp, schema: db.schema, pgBinDir });
  fs.rmSync(`${b.file}.sha256`);
  await assert.rejects(verifyBackup(b.file, pgBinDir), /Falta el archivo \.sha256/);
});

test('C7 importacion JSON: verificada, repetible sin duplicados y el origen no se modifica', { skip: SKIP }, async () => {
  const other = await makeTestDb('imp2');
  const file = path.join(tmp, 'gateway-state.json');
  try {
    const src = new PersistentStateStore(file);
    for (let i = 0; i < 12; i++) src.saveProject(project(i % 2 ? 'lic-X' : 'lic-Y', `p${i}`));
    const sha = () => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const shaBefore = sha();
    const d1 = track(await openDurable({ connectionString: other.url, importJsonPath: file }));
    assert.equal(sha(), shaBefore, 'el JSON de origen no cambio ni un byte');
    assert.equal((d1.importResult as Record<string, number>).projects, 12);
    assert.deepEqual(await d1.stateStore.verifyAgainst(new PersistentStateStore(file)), [], 'IDs y relaciones coinciden');

    // repetir la importacion sobre la misma base no duplica
    await d1.stateStore.importFrom(new PersistentStateStore(file));
    const n1 = (await other.pool.query('SELECT count(*)::int n FROM studio_projects')).rows[0].n;
    assert.equal(n1, 12);

    // la verificacion detecta una discrepancia
    await other.pool.query(`DELETE FROM studio_projects WHERE id='p3'`);
    const probs = await d1.stateStore.verifyAgainst(new PersistentStateStore(file));
    assert.equal(probs.length, 1);
    assert.match(probs[0], /proyectos: faltan 1/);
    await d1.pool.end();

    // reabrir (marcador presente) no reimporta
    const d2 = track(await openDurable({ connectionString: other.url, importJsonPath: file }));
    assert.equal(d2.importResult, 'already_imported');
    await d2.pool.end();
  } finally {
    await other.drop();
  }
});

test('C8 Gateway no arranca con migraciones pendientes en una base con datos; en base nueva migra solo', { skip: SKIP }, async () => {
  const other = await makeTestDb('pend');
  try {
    const m = new Migrator(other.pool);
    await m.up(1); // base "antigua" con solo la migracion 1
    await assert.rejects(openDurable({ connectionString: other.url }), /migracion\(es\) pendiente\(s\).*npm run db:migrate/);
    await m.up();
    const d = track(await openDurable({ connectionString: other.url }));
    await d.close();
    const fresh = await makeTestDb('fresh');
    try {
      const d2 = track(await openDurable({ connectionString: fresh.url }));
      await d2.close();
    } finally {
      await fresh.drop();
    }
  } finally {
    await other.drop();
  }
});
