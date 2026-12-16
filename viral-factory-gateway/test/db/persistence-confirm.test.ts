import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { SKIP, makeTestDb, sleep, type TestDb, track } from './helpers.js';

// Tokens FALSOS de prueba (no son credenciales reales).
const TOKEN = 'vf_test_token_cccc3333';
const auth = { authorization: `Bearer ${TOKEN}` };

function cfg() {
  return loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: `${TOKEN}:pro:100`,
    ADMIN_API_KEY: 'admin_prueba_no_real',
    WEBHOOK_SECRET: 'hook_prueba_no_real',
  });
}

let db: TestDb;
before(async () => {
  if (!SKIP) db = await makeTestDb('conf');
});
after(async () => {
  if (db) await db.drop();
});

const mk = (g: Awaited<ReturnType<typeof buildGatewayApp>>, id: string) =>
  g.app.inject({ method: 'POST', url: '/v1/projects', headers: auth, payload: { id, title: `Video ${id}`, payload: { scenes: [{ durationSec: 4 }] } } });

const rowCount = async (id: string) =>
  Number((await db.pool.query('SELECT count(*)::int AS n FROM studio_projects WHERE id=$1', [id])).rows[0].n);

test('C1 una operacion que responde 200 ya esta CONFIRMADA en PostgreSQL en ese instante', { skip: SKIP }, async () => {
  const g = track(await buildGatewayApp(cfg(), { databaseUrl: db.url, stateFilePath: null }));
  const r = await mk(g, 'proy_ok_1');
  assert.equal(r.statusCode, 200);
  assert.equal(await rowCount('proy_ok_1'), 1, 'al recibir 200 la fila ya existe en la base (sin esperar al debounce)');
  assert.equal(r.headers['x-vf-persistence-pending'], undefined);
  await g.app.close();
});

test('C1 con la base caida: la escritura NO se informa como guardada (503), se bloquean nuevas escrituras y se recupera', { skip: SKIP }, async () => {
  const g = track(await buildGatewayApp(cfg(), { databaseUrl: db.url, stateFilePath: null }));
  assert.equal((await mk(g, 'proy_base')).statusCode, 200);

  await db.pool.query('ALTER TABLE studio_projects RENAME TO studio_projects_roto');
  try {
    // 1) La operacion que choca con la caida NO devuelve exito
    const fail = await mk(g, 'proy_durante_caida');
    assert.equal(fail.statusCode, 503);
    assert.equal(fail.json().error, 'persistence_unavailable');
    assert.ok(!fail.body.includes('postgres://'), 'sin credenciales en el mensaje');

    // 2) Estado degradado visible en salud y en lecturas
    const health = (await g.app.inject({ method: 'GET', url: '/v1/health' })).json();
    assert.equal(health.database.pendingWrites, true);
    assert.ok(health.database.writeFailures >= 1);
    const read = await g.app.inject({ method: 'GET', url: '/v1/projects', headers: auth });
    assert.equal(read.statusCode, 200);
    assert.equal(read.headers['x-vf-persistence-pending'], '1', 'las lecturas avisan de datos sin confirmar');

    // 3) Fail-closed: una nueva escritura ni siquiera se aplica en memoria
    const blocked = await mk(g, 'proy_bloqueado');
    assert.equal(blocked.statusCode, 503);
    assert.equal(g.ctx.stateStore.getProject(g.ctx.auth.authenticateBearer(auth.authorization)!.licenseId, 'proy_bloqueado'), undefined);
  } finally {
    await db.pool.query('ALTER TABLE studio_projects_roto RENAME TO studio_projects');
  }

  // 4) Recuperacion: la base vuelve; lo pendiente se confirma y se vuelve a aceptar escritura
  let recovered = false;
  for (let i = 0; i < 60 && !recovered; i++) {
    recovered = !g.ctx.durable!.stateStore.hasPendingWrites();
    if (!recovered) await sleep(100);
  }
  assert.equal(recovered, true, 'el reintento automatico confirma lo pendiente');
  assert.equal(await rowCount('proy_durante_caida'), 1, 'la operacion 503 quedo confirmada despues (resultado indeterminado, documentado)');
  assert.equal(await rowCount('proy_bloqueado'), 0, 'la operacion bloqueada nunca se aplico');
  assert.equal((await mk(g, 'proy_tras_recuperar')).statusCode, 200);
  assert.equal(await rowCount('proy_tras_recuperar'), 1);
  await g.app.close();
});

test('C1 apagado ordenado con la base caida no se cuelga y no oculta el fallo', { skip: SKIP }, async () => {
  const other = await makeTestDb('conf2');
  try {
    const g = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
    await other.pool.query('ALTER TABLE studio_projects RENAME TO studio_projects_roto');
    await mk(g, 'proy_sin_base'); // 503
    const t0 = Date.now();
    await assert.rejects(g.app.close(), /No se pudo guardar en PostgreSQL/);
    assert.ok(Date.now() - t0 < 5000, 'el cierre termina rapido');
  } finally {
    await other.drop();
  }
});
