import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { EventLog } from '../../src/core/db/event-log.js';
import { Migrator } from '../../src/core/db/migrator.js';
import { ensureWorkspace, type Workspace } from '../../src/core/db/workspaces.js';
import { SKIP, makeTestDb, type TestDb } from './helpers.js';

let db: TestDb;
let wsA: Workspace;
let wsB: Workspace;
let log: EventLog;

before(async () => {
  if (SKIP) return;
  db = await makeTestDb('ev');
  await new Migrator(db.pool).up();
  wsA = await ensureWorkspace(db.pool, 'lic-A');
  wsB = await ensureWorkspace(db.pool, 'lic-B');
  log = new EventLog(db.pool);
});
after(async () => {
  if (db) await db.drop();
});

test('ensureWorkspace es idempotente y concurrente', { skip: SKIP }, async () => {
  const all = await Promise.all(Array.from({ length: 8 }, () => ensureWorkspace(db.pool, 'lic-C')));
  assert.equal(new Set(all.map((w) => w.id)).size, 1);
  await assert.rejects(ensureWorkspace(db.pool, 'bad slug!'), /Slug de workspace invalido/);
});

test('A4 event log: orden por id, cursor y filtros', { skip: SKIP }, async () => {
  const e1 = await log.append({ workspaceId: wsA.id, type: 'job.created', subjectType: 'job', subjectId: 'j1', payload: { n: 1 } });
  const e2 = await log.append({ workspaceId: wsA.id, type: 'job.completed', subjectType: 'job', subjectId: 'j1' });
  const e3 = await log.append({ workspaceId: wsA.id, type: 'job.created', subjectType: 'job', subjectId: 'j2' });
  assert.ok(e1.id < e2.id && e2.id < e3.id);
  assert.deepEqual((await log.list({ workspaceId: wsA.id })).map((x) => x.id), [e1.id, e2.id, e3.id]);
  assert.deepEqual((await log.list({ workspaceId: wsA.id, after: e1.id })).map((x) => x.id), [e2.id, e3.id]);
  assert.deepEqual((await log.list({ workspaceId: wsA.id, subjectId: 'j1' })).map((x) => x.type), ['job.created', 'job.completed']);
  assert.deepEqual((await log.list({ workspaceId: wsA.id, type: 'job.created', limit: 1 })).map((x) => x.id), [e1.id]);
  assert.equal(e1.payload.n, 1);
});

test('A11 event log: aislamiento entre workspaces', { skip: SKIP }, async () => {
  await log.append({ workspaceId: wsB.id, type: 'solo.b', subjectId: 'x' });
  const a = await log.list({ workspaceId: wsA.id, type: 'solo.b' });
  const b = await log.list({ workspaceId: wsB.id, type: 'solo.b' });
  assert.equal(a.length, 0);
  assert.equal(b.length, 1);
});

test('A4 event log: es de solo anadir (UPDATE y DELETE se rechazan)', { skip: SKIP }, async () => {
  const e = await log.append({ workspaceId: wsA.id, type: 'inmutable' });
  await assert.rejects(db.pool.query('UPDATE event_log SET type = $1 WHERE id = $2', ['x', e.id]), /solo anadir/);
  await assert.rejects(db.pool.query('DELETE FROM event_log WHERE id = $1', [e.id]), /solo anadir/);
  const still = await log.list({ workspaceId: wsA.id, type: 'inmutable' });
  assert.equal(still.length, 1);
});

test('A4 event log: redacta secretos y limita el tamano del payload', { skip: SKIP }, async () => {
  const fakeKey = 'sk-' + 'A'.repeat(30); // clave FALSA de prueba con forma de secreto
  const e = await log.append({
    workspaceId: wsA.id,
    type: 'prueba.secreto',
    payload: { detalle: `fallo con Bearer abcdef123456 y ${fakeKey}` },
  });
  const text = JSON.stringify(e.payload);
  assert.ok(!text.includes(fakeKey));
  assert.ok(!text.includes('abcdef123456'));
  assert.match(text, /REDACTED/);
  const big = await log.append({ workspaceId: wsA.id, type: 'prueba.grande', payload: { x: 'y'.repeat(40_000) } });
  assert.equal(big.payload.truncated, true);
});
