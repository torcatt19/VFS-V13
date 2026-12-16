// FIXTURE (no es una prueba de la suite: su nombre no termina en .test.ts). Lo lanza test/db/cleanup.test.ts en un proceso aparte.
// Abre una app del Gateway con PostgreSQL, un almacen y un worker, FALLA una asercion a proposito y, al final, cuenta cuantas
// conexiones de ESTE proceso siguen abiertas en PostgreSQL. Con la limpieza garantizada deben ser 0.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { buildGatewayApp } from '../../../src/app.js';
import { loadGatewayConfig } from '../../../src/core/config.js';
import { WorkQueue } from '../../../src/core/db/work-queue.js';
import { QueueWorker } from '../../../src/core/db/queue-worker.js';
import { TEST_DB_URL, makeTestDb, track, trackClose } from '../helpers.js';

const TOKEN = 'vf_test_token_fx000001';
const APP_NAME = `vfs_cleanup_fx_${process.pid}`;
const TRACK = process.env.VF_FX_TRACK !== '0'; // VF_FX_TRACK=0: variante SIN limpieza, para demostrar que el detector funciona

const db = await makeTestDb('cleanupfx');
after(async () => {
  await db.drop();
});

test('prueba que FALLA a proposito con recursos abiertos', async () => {
  const u = new URL(db.url);
  u.searchParams.set('application_name', APP_NAME);
  const cfg = loadGatewayConfig({
    NODE_ENV: 'test', PORT: '8787', ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: `${TOKEN}:pro:100`, ADMIN_API_KEY: 'admin_prueba_no_real', WEBHOOK_SECRET: 'hook_prueba_no_real',
  });
  const g = await buildGatewayApp(cfg, { databaseUrl: u.toString(), stateFilePath: null });
  const q = new WorkQueue(g.ctx.durable!.pool);
  const worker = new QueueWorker(q, { queue: 'fx', pollIntervalMs: 20, leaseMs: 1000 });
  await worker.start();
  if (TRACK) {
    track(g);
    trackClose(() => worker.stop());
  }
  assert.equal(1, 2, 'FALLO INTENCIONADO (la prueba que lanza este fixture lo espera)');
});

// Se registra la ULTIMA: se ejecuta cuando ya corrieron afterEach y el drop.
after(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB_URL });
  await admin.connect();
  const r = await admin.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1', [APP_NAME]);
  await admin.end();
  console.log(`LEAKED=${r.rows[0].n}`);
  if (process.env.VF_FX_EXIT === '1') setTimeout(() => process.exit(0), 50);
});
