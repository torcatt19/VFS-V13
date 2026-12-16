import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { EventLog } from '../../src/core/db/event-log.js';
import { Migrator } from '../../src/core/db/migrator.js';
import { QueueWorker } from '../../src/core/db/queue-worker.js';
import { NonRetryableError, WorkQueue } from '../../src/core/db/work-queue.js';
import { ensureWorkspace, type Workspace } from '../../src/core/db/workspaces.js';
import { SKIP, makeTestDb, sleep, trackClose, type TestDb } from './helpers.js';

let db: TestDb;
let ws: Workspace;
let ws2: Workspace;
let q: WorkQueue;

before(async () => {
  if (SKIP) return;
  db = await makeTestDb('q');
  await new Migrator(db.pool).up();
  ws = await ensureWorkspace(db.pool, 'lic-1');
  ws2 = await ensureWorkspace(db.pool, 'lic-2');
  q = new WorkQueue(db.pool, { baseBackoffMs: 50, maxBackoffMs: 200 });
});
after(async () => {
  if (db) await db.drop();
});

test('A6 enqueue: la misma clave de idempotencia no duplica (ni en concurrencia)', { skip: SKIP }, async () => {
  const rs = await Promise.all(
    Array.from({ length: 10 }, () => q.enqueue({ workspaceId: ws.id, type: 'render', queue: 'idem', idempotencyKey: 'k-1', payload: { a: 1 } }))
  );
  assert.equal(rs.filter((r) => r.created).length, 1);
  assert.equal(new Set(rs.map((r) => r.job.id)).size, 1);
  const other = await q.enqueue({ workspaceId: ws2.id, type: 'render', queue: 'idem', idempotencyKey: 'k-1' });
  assert.equal(other.created, true, 'la misma clave en otro workspace es un trabajo distinto');
});

test('A5 claim: 20 trabajos y 5 reclamadores concurrentes, cada trabajo una sola vez', { skip: SKIP }, async () => {
  for (let i = 0; i < 20; i++) await q.enqueue({ workspaceId: ws.id, type: 'x', queue: 'conc', payload: { i } });
  const claimed: string[] = [];
  await Promise.all(
    Array.from({ length: 5 }, (_, w) =>
      (async () => {
        for (;;) {
          const got = await q.claim({ workerId: `w${w}`, queue: 'conc', limit: 3 });
          if (got.length === 0) break;
          claimed.push(...got.map((j) => j.id));
        }
      })()
    )
  );
  assert.equal(claimed.length, 20);
  assert.equal(new Set(claimed).size, 20, 'ningun trabajo reclamado dos veces');
  assert.equal((await q.stats(ws.id)).running >= 20, true);
});

test('claim: respeta prioridad, run_at futuro y filtro por tipo', { skip: SKIP }, async () => {
  const lo = await q.enqueue({ workspaceId: ws.id, type: 'a', queue: 'prio', priority: 0 });
  const hi = await q.enqueue({ workspaceId: ws.id, type: 'a', queue: 'prio', priority: 10 });
  const later = await q.enqueue({ workspaceId: ws.id, type: 'a', queue: 'prio', priority: 99, delayMs: 60_000 });
  const other = await q.enqueue({ workspaceId: ws.id, type: 'b', queue: 'prio', priority: 50 });
  const first = await q.claim({ workerId: 'w', queue: 'prio', types: ['a'], limit: 5 });
  assert.deepEqual(first.map((j) => j.id), [hi.job.id, lo.job.id]);
  assert.ok(!first.some((j) => j.id === later.job.id), 'el trabajo diferido no se reclama aun');
  assert.ok(!first.some((j) => j.id === other.job.id), 'el filtro de tipo excluye b');
});

test('A7 fail: reintento con espera y paso a dead al agotar intentos', { skip: SKIP }, async () => {
  const { job } = await q.enqueue({ workspaceId: ws.id, type: 'f', queue: 'fail', maxAttempts: 2 });
  let [c] = await q.claim({ workerId: 'w', queue: 'fail' });
  assert.equal(c.attempts, 1);
  assert.equal(await q.fail(c.id, 'w', c.attempts, new Error('boom 1')), 'retry');
  assert.equal((await q.get(ws.id, job.id))!.status, 'queued');
  assert.equal((await q.claim({ workerId: 'w', queue: 'fail' })).length, 0, 'aun en espera (backoff)');
  await sleep(120);
  [c] = await q.claim({ workerId: 'w', queue: 'fail' });
  assert.equal(c.attempts, 2);
  assert.equal(await q.fail(c.id, 'w', c.attempts, new Error('boom 2')), 'dead');
  const final = await q.get(ws.id, job.id);
  assert.equal(final!.status, 'dead');
  assert.match(final!.lastError || '', /boom 2/);
});

test('fail no reintentable pasa directo a dead; el error se redacta', { skip: SKIP }, async () => {
  await q.enqueue({ workspaceId: ws.id, type: 'n', queue: 'nr', maxAttempts: 9 });
  const [c] = await q.claim({ workerId: 'w', queue: 'nr' });
  const fake = 'sk-' + 'B'.repeat(30);
  assert.equal(await q.fail(c.id, 'w', c.attempts, new Error(`clave ${fake}`), { retryable: false }), 'dead');
  const j = await q.get(ws.id, c.id);
  assert.ok(!(j!.lastError || '').includes(fake));
});

test('A8 lease vencido se recupera y un worker zombi no puede cerrar el trabajo', { skip: SKIP }, async () => {
  const { job } = await q.enqueue({ workspaceId: ws.id, type: 'l', queue: 'lease' });
  const [a] = await q.claim({ workerId: 'zombi', queue: 'lease', leaseMs: 1000 });
  assert.equal((await q.recoverExpired()).length, 0, 'lease vigente: no se recupera');
  await db.pool.query(`UPDATE work_queue SET locked_until = now() - interval '1 second' WHERE id = $1`, [job.id]);
  const rec = await q.recoverExpired();
  assert.deepEqual(rec.map((j) => j.id), [job.id]);
  const [b] = await q.claim({ workerId: 'sano', queue: 'lease' });
  assert.equal(b.id, job.id);
  assert.equal(b.attempts, 2);
  assert.equal(await q.heartbeat(job.id, 'zombi', a.attempts), false, 'el zombi no puede renovar');
  assert.equal(await q.complete(job.id, 'zombi', a.attempts, { x: 1 }), false, 'el zombi no puede completar');
  assert.equal(await q.fail(job.id, 'zombi', a.attempts, 'x'), 'lost');
  assert.equal((await q.get(ws.id, job.id))!.status, 'running', 'el trabajo sigue en manos del worker sano');
  assert.equal(await q.complete(job.id, 'sano', b.attempts, { ok: true }), true);
  const done = await q.get(ws.id, job.id);
  assert.equal(done!.status, 'succeeded');
  assert.deepEqual(done!.result, { ok: true });
});

test('lease vencido con intentos agotados pasa a dead', { skip: SKIP }, async () => {
  const { job } = await q.enqueue({ workspaceId: ws.id, type: 'l', queue: 'lease2', maxAttempts: 1 });
  await q.claim({ workerId: 'w', queue: 'lease2' });
  await db.pool.query(`UPDATE work_queue SET locked_until = now() - interval '1 second' WHERE id = $1`, [job.id]);
  await q.recoverExpired();
  assert.equal((await q.get(ws.id, job.id))!.status, 'dead');
});

test('A9 reinicio: un proceso nuevo (pool nuevo) retoma el trabajo que dejo en running el anterior', { skip: SKIP }, async () => {
  const { job } = await q.enqueue({ workspaceId: ws.id, type: 'resume', queue: 'boot', payload: { n: 7 } });
  const claimed = await q.claim({ workerId: 'proceso-viejo', queue: 'boot', leaseMs: 60_000 });
  assert.equal(claimed.length, 1);
  // "El proceso muere": se pierde el worker. Un proceso nuevo abre otro pool y arranca en modo un-solo-nodo.
  const pool2 = db.reopen();
  const q2 = new WorkQueue(pool2, { baseBackoffMs: 10 });
  const seen: number[] = [];
  const w2 = new QueueWorker(q2, { queue: 'boot', singleNode: true, pollIntervalMs: 50, leaseMs: 5000 });
  trackClose(() => w2.stop());
  w2.register('resume', async ({ job: j }) => {
    seen.push(j.payload.n as number);
    return { handledBy: 'proceso-nuevo' };
  });
  await w2.start();
  for (let i = 0; i < 40 && seen.length === 0; i++) await sleep(50);
  await w2.stop();
  assert.deepEqual(seen, [7]);
  const done = await q2.get(ws.id, job.id);
  assert.equal(done!.status, 'succeeded');
  assert.equal(done!.attempts, 2, 'el primer intento (proceso viejo) se contabiliza');
  const ev = await new EventLog(pool2).list({ workspaceId: ws.id, subjectId: job.id });
  assert.deepEqual(
    ev.map((e) => e.type),
    ['queue.enqueued', 'queue.claimed', 'queue.recovered', 'queue.claimed', 'queue.completed']
  );
});

test('worker: ejecuta, reintenta con backoff, respeta NonRetryableError y renueva el lease', { skip: SKIP }, async () => {
  const qq = new WorkQueue(db.pool, { baseBackoffMs: 20, maxBackoffMs: 50 });
  const okJob = await qq.enqueue({ workspaceId: ws.id, type: 'ok', queue: 'wk' });
  const flaky = await qq.enqueue({ workspaceId: ws.id, type: 'flaky', queue: 'wk', maxAttempts: 4 });
  const bad = await qq.enqueue({ workspaceId: ws.id, type: 'bad', queue: 'wk', maxAttempts: 9 });
  const slow = await qq.enqueue({ workspaceId: ws.id, type: 'slow', queue: 'wk' });
  let flakyCalls = 0;
  const w = new QueueWorker(qq, { queue: 'wk', pollIntervalMs: 30, leaseMs: 1000, concurrency: 4 });
  trackClose(() => w.stop());
  w.register('ok', async () => 'listo');
  w.register('flaky', async () => {
    if (++flakyCalls < 3) throw new Error('transitorio');
    return { calls: flakyCalls };
  });
  w.register('bad', async () => {
    throw new NonRetryableError('payload invalido');
  });
  w.register('slow', async () => {
    await sleep(1500); // mas largo que el lease: solo termina bien si el heartbeat lo renueva
    return 'lento ok';
  });
  await w.start();
  for (let i = 0; i < 120; i++) {
    const s = await qq.stats(ws.id);
    const ids = await Promise.all([okJob, flaky, bad, slow].map((x) => qq.get(ws.id, x.job.id)));
    if (ids.every((j) => j && (j.status === 'succeeded' || j.status === 'dead'))) break;
    await sleep(50);
    void s;
  }
  await w.stop();
  const [a, b, c, d] = await Promise.all([okJob, flaky, bad, slow].map((x) => qq.get(ws.id, x.job.id)));
  assert.equal(a!.status, 'succeeded');
  assert.equal(b!.status, 'succeeded');
  assert.equal(b!.attempts, 3);
  assert.equal(c!.status, 'dead');
  assert.equal(c!.attempts, 1, 'NonRetryableError no reintenta');
  assert.equal(d!.status, 'succeeded');
  assert.equal(d!.attempts, 1, 'el heartbeat evito que el lease venciera y se duplicara el trabajo');
});

test('A11 cola: aislamiento por workspace (cancelar y consultar)', { skip: SKIP }, async () => {
  const { job } = await q.enqueue({ workspaceId: ws.id, type: 'iso', queue: 'iso' });
  assert.equal(await q.get(ws2.id, job.id), null);
  assert.equal(await q.cancel(ws2.id, job.id), false);
  assert.equal(await q.cancel(ws.id, job.id), true);
  assert.equal((await q.get(ws.id, job.id))!.status, 'cancelled');
  assert.equal(await q.cancel(ws.id, job.id), false, 'ya no esta en cola');
});

test('H4 worker: stop() llamado mientras start() aun espera no deja un temporizador huerfano', { skip: SKIP }, async () => {
  const w = new QueueWorker(q, { queue: 'race', pollIntervalMs: 20, leaseMs: 1000 });
  trackClose(() => w.stop());
  w.register('x', async () => 'x');
  const started = w.start(); // sin await: start() queda esperando la recuperacion de trabajos vencidos
  await w.stop(); // stop() se cuela antes de que start() cree su setInterval
  await started;
  assert.equal((w as unknown as { timer: unknown }).timer, null, 'start() no debe crear el temporizador tras un stop()');
  assert.equal(await w.tick(), 0, 'detenido: no reclama nada');
});
