// Hallazgo 3 del cierre de 4b: comportamiento documentado y probado de los 503 `persistence_unavailable`.
//   not_applied   -> la operacion NO se aplico (fail-closed).   Reintentar es seguro.
//   indeterminate -> se aplico en memoria y PostgreSQL no la confirmo: puede guardarse despues (o perderse si el proceso se
//                    detiene antes). El cliente nunca recibio un "ok". Debe comprobar el estado antes de repetirla.
// Aqui se demuestra, con filas reales en PostgreSQL, que NO hay perdida de lo confirmado ni duplicacion en los reintentos idempotentes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { SKIP, makeTestDb, sleep, track, type TestDb } from './helpers.js';

// Tokens FALSOS de prueba (no son credenciales reales).
const TOKEN = 'vf_test_token_p5030003';
const auth = { authorization: `Bearer ${TOKEN}` };

const cfg = () =>
  loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: `${TOKEN}:pro:100`,
    ADMIN_API_KEY: 'admin_prueba_no_real',
    WEBHOOK_SECRET: 'hook_prueba_no_real',
    RATE_LIMIT_MAX_PER_MIN: '100000',
  });

type G = Awaited<ReturnType<typeof buildGatewayApp>>;
const open = async (db: TestDb): Promise<G> => track(await buildGatewayApp(cfg(), { databaseUrl: db.url, stateFilePath: null }));
const lic = (g: G) => g.ctx.auth.authenticateBearer(auth.authorization)!.licenseId;
const postProject = (g: G, payload: Record<string, unknown>) => g.app.inject({ method: 'POST', url: '/v1/projects', headers: auth, payload });
const listProjects = async (g: G) => ((await g.app.inject({ method: 'GET', url: '/v1/projects', headers: auth })).json().projects as { id: string }[]).map((p) => p.id);
const count = async (db: TestDb, sql: string, params: unknown[] = []) => Number((await db.pool.query(sql, params)).rows[0].n);
const projectRows = (db: TestDb, id: string) => count(db, 'SELECT count(*)::int AS n FROM studio_projects WHERE id = $1', [id]);

/** Rompe a proposito una tabla (la base "rechaza escrituras") y garantiza restaurarla aunque la aserción falle. */
async function withOutage<T>(db: TestDb, table: string, fn: () => Promise<T>): Promise<T> {
  await db.pool.query(`ALTER TABLE ${table} RENAME TO ${table}_roto`);
  try {
    return await fn();
  } finally {
    await db.pool.query(`ALTER TABLE ${table}_roto RENAME TO ${table}`);
  }
}
async function untilConfirmed(g: G, ms = 8000) {
  const t0 = Date.now();
  while (g.ctx.durable!.stateStore.hasPendingWrites()) {
    if (Date.now() - t0 > ms) throw new Error('el reintento automatico no confirmo lo pendiente a tiempo');
    await sleep(50);
  }
}
const eventTypes = async (db: TestDb, subjectId: string) =>
  (await db.pool.query(`SELECT type FROM event_log WHERE subject_id = $1 ORDER BY id`, [subjectId])).rows.map((r) => r.type as string);

test('P1 contrato del 503: not_applied (fail-closed) frente a indeterminate (sin confirmar), con cuerpo y cabecera legibles por maquina', { skip: SKIP }, async () => {
  const db = await makeTestDb('p503a');
  try {
    const g = await open(db);
    await withOutage(db, 'studio_projects', async () => {
      const ind = await postProject(g, { id: 'proy_indet', title: 'Indeterminado', payload: { scenes: [] } });
      assert.equal(ind.statusCode, 503);
      assert.equal(ind.json().error, 'persistence_unavailable');
      assert.equal(ind.json().outcome, 'indeterminate');
      assert.equal(ind.headers['x-vf-outcome'], 'indeterminate');
      assert.equal(ind.headers['retry-after'], '5');
      assert.match(ind.json().message, /comprueba el estado antes de reintentar/);

      const blocked = await postProject(g, { id: 'proy_bloq', title: 'Bloqueado', payload: { scenes: [] } });
      assert.equal(blocked.statusCode, 503);
      assert.equal(blocked.json().outcome, 'not_applied');
      assert.equal(blocked.headers['x-vf-outcome'], 'not_applied');
      assert.match(blocked.json().message, /NO se ha realizado/);
      assert.equal(g.ctx.stateStore.getProject(lic(g), 'proy_bloq'), undefined, 'not_applied: ni siquiera esta en memoria');
      assert.ok(g.ctx.stateStore.getProject(lic(g), 'proy_indet'), 'indeterminate: SI esta en memoria (pendiente de confirmar)');
      for (const r of [ind, blocked]) assert.ok(!r.body.includes('postgres://'), 'sin credenciales en el cuerpo');
    });
    await untilConfirmed(g);
    assert.equal(await projectRows(db, 'proy_indet'), 1, 'indeterminate: quedo guardada tras recuperarse la base');
    assert.equal(await projectRows(db, 'proy_bloq'), 0, 'not_applied: nunca se guardo');
  } finally {
    await db.drop();
  }
});

test('P2 reintento IDEMPOTENTE de una operacion indeterminada (proyecto con id propio): una sola fila, un solo "created", sin perdida', { skip: SKIP }, async () => {
  const db = await makeTestDb('p503b');
  try {
    const g = await open(db);
    await withOutage(db, 'studio_projects', async () => {
      assert.equal((await postProject(g, { id: 'proy_idem', title: 'Version 1', payload: { scenes: [{ durationSec: 4 }] } })).statusCode, 503);
    });
    await untilConfirmed(g);
    assert.equal(await projectRows(db, 'proy_idem'), 1);
    // el cliente comprueba el estado ...
    assert.deepEqual(await listProjects(g), ['proy_idem'], 'la lectura ya muestra el proyecto confirmado');
    // ... y/o repite la operacion sin mas: sigue siendo una sola fila (upsert por id)
    const retry = await postProject(g, { id: 'proy_idem', title: 'Version 2', payload: { scenes: [{ durationSec: 4 }] } });
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.headers['x-vf-outcome'], undefined);
    assert.equal(await projectRows(db, 'proy_idem'), 1, 'sin duplicar');
    assert.equal((await db.pool.query(`SELECT title FROM studio_projects WHERE id = 'proy_idem'`)).rows[0].title, 'Version 2', 'el reintento no se pierde');
    assert.deepEqual(await eventTypes(db, 'proy_idem'), ['project.created', 'project.updated'], 'un solo created: el reintento es una actualizacion');
    // el reintento aunque la primera NO hubiera llegado a guardarse tambien es seguro (ver P4)
  } finally {
    await db.drop();
  }
});

test('P3 LIMITE DOCUMENTADO: reintentar a ciegas un POST /v1/projects SIN id tras un 503 indeterminado puede duplicar el proyecto (por eso el mensaje exige comprobar antes)', { skip: SKIP }, async () => {
  const db = await makeTestDb('p503c');
  try {
    const g = await open(db);
    await withOutage(db, 'studio_projects', async () => {
      const r = await postProject(g, { title: 'Sin id', payload: { scenes: [] } });
      assert.equal(r.statusCode, 503);
      assert.equal(r.json().outcome, 'indeterminate');
    });
    await untilConfirmed(g);
    assert.equal((await listProjects(g)).length, 1, 'el primer intento (503) quedo guardado');
    assert.equal((await postProject(g, { title: 'Sin id', payload: { scenes: [] } })).statusCode, 200);
    assert.equal((await listProjects(g)).length, 2, 'el reintento ciego creo OTRO proyecto: el cliente debe comprobar antes o enviar `id`');
  } finally {
    await db.drop();
  }
});

test('P4 si el proceso se detiene antes de recuperarse la base, una operacion indeterminada se PIERDE: el cliente nunca recibio un ok, y reintentarla funciona', { skip: SKIP }, async () => {
  const db = await makeTestDb('p503d');
  try {
    const g1 = await open(db);
    await withOutage(db, 'studio_projects', async () => {
      assert.equal((await postProject(g1, { id: 'proy_perdido', title: 'Perdido', payload: { scenes: [] } })).statusCode, 503);
      await assert.rejects(g1.app.close(), /No se pudo guardar en PostgreSQL/, 'el apagado no oculta que habia datos sin guardar');
    });
    const g2 = await open(db);
    assert.deepEqual(await listProjects(g2), [], 'tras reiniciar no existe: nunca se confirmo (y el cliente fue avisado con 503)');
    assert.equal(await projectRows(db, 'proy_perdido'), 0);
    assert.equal((await postProject(g2, { id: 'proy_perdido', title: 'Perdido', payload: { scenes: [] } })).statusCode, 200);
    assert.equal(await projectRows(db, 'proy_perdido'), 1, 'el reintento lo crea una sola vez');
    assert.deepEqual(await eventTypes(db, 'proy_perdido'), ['project.created']);
  } finally {
    await db.drop();
  }
});

test('P5 creditos + job con Idempotency-Key: un 503 indeterminado y su reintento cobran UNA vez y crean UN job; tambien tras reiniciar', { skip: SKIP }, async () => {
  const db = await makeTestDb('p503e');
  try {
    const g = await open(db);
    // Ruta SOLO de prueba que reproduce el patron de /v1/render/*: idempotencia por clave + cobro + job (sin llamar a proveedores).
    // El job usa un proveedor REMOTO: los renders locales (ffmpeg_local) se marcan fallidos y reembolsan al reiniciar, por diseno.
    g.app.post('/test/charge', async (req, reply) => {
      const rec = g.ctx.auth.authenticateBearer(String(req.headers.authorization))!;
      const key = String(req.headers['idempotency-key']);
      const existing = g.ctx.jobStore.findByIdempotencyKey(rec.licenseId, key);
      if (existing) return reply.code(200).send({ ok: true, idempotent: true, job: existing });
      if (!g.ctx.auth.consumeCredits(rec, 'render', 5, { reason: 'test_charge' })) return reply.code(402).send({ ok: false });
      const job = g.ctx.jobStore.create({ engine: 'render', provider: 'json2video', licenseId: rec.licenseId, idempotencyKey: key, creditCost: 5 });
      return reply.code(202).send({ ok: true, idempotent: false, job });
    });
    const charge = (gg: G, key: string) => gg.app.inject({ method: 'POST', url: '/test/charge', headers: { ...auth, 'idempotency-key': key }, payload: {} });
    const charges = () => count(db, `SELECT count(*)::int AS n FROM credit_ledger WHERE reason = 'test_charge'`);
    const jobs = () => count(db, `SELECT count(*)::int AS n FROM gateway_jobs WHERE data->>'idempotencyKey' = 'clave-cobro-1' OR id IN (SELECT job_id FROM credit_ledger WHERE reason='test_charge')`);
    const before = g.ctx.auth.snapshot(g.ctx.auth.authenticateBearer(auth.authorization)!).creditsRemaining;

    let firstJobId = '';
    await withOutage(db, 'credit_ledger', async () => {
      const r = await charge(g, 'clave-cobro-1');
      assert.equal(r.statusCode, 503);
      assert.equal(r.json().outcome, 'indeterminate');
      firstJobId = g.ctx.jobStore.findByIdempotencyKey(lic(g), 'clave-cobro-1')!.id; // se aplico en memoria
      assert.equal((await charge(g, 'clave-otra')).json().outcome, 'not_applied', 'otra operacion durante la caida: bloqueada');
    });
    await untilConfirmed(g);
    assert.equal(await charges(), 1, 'un unico cobro confirmado');

    const retry = await charge(g, 'clave-cobro-1');
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.json().idempotent, true);
    assert.equal(retry.json().job.id, firstJobId, 'el reintento devuelve el MISMO job');
    assert.equal(await charges(), 1, 'sin segundo cobro');
    assert.equal(g.ctx.auth.snapshot(g.ctx.auth.authenticateBearer(auth.authorization)!).creditsRemaining, before - 5, 'creditos descontados exactamente una vez');
    assert.equal(await jobs(), 1);

    await g.app.close(); // reinicio con la base sana: nada se pierde ni se duplica
    const g2 = await open(db);
    assert.equal(g2.ctx.jobStore.findByIdempotencyKey(lic(g2), 'clave-cobro-1')?.id, firstJobId);
    assert.equal(g2.ctx.stateStore.getCreditLedger(lic(g2)).filter((e) => e.delta < 0).length, 1);
    assert.equal(g2.ctx.auth.snapshot(g2.ctx.auth.authenticateBearer(auth.authorization)!).creditsRemaining, before - 5);
    assert.equal(await charges(), 1);
  } finally {
    await db.drop();
  }
});
