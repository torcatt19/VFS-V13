// Hallazgo 2 del cierre de 4b: GET /v1/events — nextAfter, limites, >500 registros, orden, duplicados y parametros invalidos.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { SKIP, makeTestDb, track, type TestDb } from './helpers.js';

// Tokens FALSOS de prueba (no son credenciales reales).
const TOKEN_A = 'vf_test_token_evaa1111';
const TOKEN_B = 'vf_test_token_evbb2222';
const authA = { authorization: `Bearer ${TOKEN_A}` };
const authB = { authorization: `Bearer ${TOKEN_B}` };
const BULK = 1200; // > 2 paginas de 500

const cfg = () =>
  loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: `${TOKEN_A}:pro:100,${TOKEN_B}:pro:100`,
    ADMIN_API_KEY: 'admin_prueba_no_real',
    WEBHOOK_SECRET: 'hook_prueba_no_real',
    RATE_LIMIT_MAX_PER_MIN: '100000', // el recorrido completo hace cientos de peticiones; el limite por defecto es 120/min
  });

type Ev = { id: number; type: string; subjectId: string };
type Page = { ok: boolean; events: Ev[]; nextAfter: number };

let db: TestDb;
before(async () => {
  if (!SKIP) db = await makeTestDb('evapi');
});
after(async () => {
  if (db) await db.drop();
});

/** App nueva sobre un esquema propio con BULK eventos x.bulk para la licencia A y 3 para la B. Todo se cierra siempre. */
async function seeded() {
  const other = await makeTestDb('evbulk');
  const g = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
  const licA = g.ctx.auth.authenticateBearer(authA.authorization)!.licenseId;
  const licB = g.ctx.auth.authenticateBearer(authB.authorization)!.licenseId;
  const wsA = (await g.ctx.durable!.workspaces.resolve(licA)).id;
  const wsB = (await g.ctx.durable!.workspaces.resolve(licB)).id;
  await other.pool.query(
    `INSERT INTO event_log (workspace_id, type, subject_type, subject_id) SELECT $1, 'x.bulk', 'seed', i::text FROM generate_series(1, $2) AS i`,
    [wsA, BULK]
  );
  for (let i = 0; i < 3; i++) await g.ctx.durable!.events.append({ workspaceId: wsB, type: 'x.bulk', subjectType: 'seed', subjectId: `b${i}` });
  const get = async (qs: string, headers: Record<string, string> = authA) => g.app.inject({ method: 'GET', url: `/v1/events${qs}`, headers });
  const page = async (qs: string, headers: Record<string, string> = authA) => (await get(qs, headers)).json() as Page;
  return { g, other, wsA, wsB, get, page };
}

/** Recorre todas las paginas con el cursor nextAfter. Devuelve ids, tamanos de pagina y el ultimo nextAfter. */
async function walk(page: (qs: string) => Promise<Page>, base: string, limit: number | null, maxPages = 5000, between?: (n: number) => Promise<void>) {
  const ids: number[] = [];
  const sizes: number[] = [];
  let after = 0;
  let last = 0;
  for (let n = 0; n < maxPages; n++) {
    const r = await page(`?${base}${limit === null ? '' : `&limit=${limit}`}&after=${after}`);
    assert.equal(r.ok, true);
    if (r.events.length === 0) {
      assert.equal(r.nextAfter, after, 'pagina vacia: nextAfter no retrocede ni avanza');
      return { ids, sizes, last: r.nextAfter };
    }
    sizes.push(r.events.length);
    ids.push(...r.events.map((e) => e.id));
    assert.equal(r.nextAfter, r.events[r.events.length - 1].id, 'nextAfter es el id del ultimo evento devuelto');
    assert.ok(r.nextAfter > after, 'el cursor siempre avanza');
    after = r.nextAfter;
    last = after;
    if (between) await between(n);
  }
  throw new Error(`no termino en ${maxPages} paginas (ultimo cursor ${last})`);
}

test('E1 >500 registros: el limite se acota a 500 y por defecto son 100', { skip: SKIP }, async () => {
  const { other, page } = await seeded();
  try {
    assert.equal((await page('?type=x.bulk')).events.length, 100, 'por defecto 100');
    for (const asked of [500, 501, 1000, 99999, 999999999999999]) {
      const r = await page(`?type=x.bulk&limit=${asked}`);
      assert.equal(r.events.length, 500, `limit=${asked} se acota a 500 (hay ${BULK})`);
    }
    for (const asked of [1, 2, 499]) assert.equal((await page(`?type=x.bulk&limit=${asked}`)).events.length, asked);
  } finally {
    await other.drop();
  }
});

test('E2 recorrido completo con nextAfter: sin huecos, sin repetidos, en orden y coincide con la base', { skip: SKIP }, async () => {
  const { other, wsA, page } = await seeded();
  try {
    const truth = (await other.pool.query('SELECT id::int AS id FROM event_log WHERE workspace_id = $1 AND type = $2 ORDER BY id', [wsA, 'x.bulk'])).rows.map((x) => x.id as number);
    assert.equal(truth.length, BULK);
    for (const limit of [500, 333, 7, null]) {
      const w = await walk((qs) => page(qs), 'type=x.bulk', limit, 400);
      assert.equal(w.ids.length, BULK, `limit=${limit}: se devuelven los ${BULK}`);
      assert.equal(new Set(w.ids).size, BULK, `limit=${limit}: sin repetidos`);
      assert.deepEqual(w.ids, truth, `limit=${limit}: mismos ids que la base, en orden ascendente estricto`);
      assert.equal(w.last, truth[truth.length - 1], 'el ultimo cursor es el id mas alto');
      if (limit === 500) assert.deepEqual(w.sizes, [500, 500, 200]);
      if (limit === 333) assert.deepEqual(w.sizes, [333, 333, 333, 201]);
      if (limit === null) assert.equal(w.sizes.length, 12, 'por defecto (100): 12 paginas');
    }
  } finally {
    await other.drop();
  }
});

test('E3 el cursor es estable si llegan eventos NUEVOS mientras se pagina: no se pierde ni se repite ninguno', { skip: SKIP }, async () => {
  const { g, other, wsA, page } = await seeded();
  try {
    const extra: string[] = [];
    const w = await walk(
      (qs) => page(qs),
      'type=x.bulk',
      500,
      50,
      async (n) => {
        if (n === 0) for (let i = 0; i < 30; i++) { await g.ctx.durable!.events.append({ workspaceId: wsA, type: 'x.bulk', subjectType: 'seed', subjectId: `nuevo${i}` }); extra.push(`nuevo${i}`); }
      }
    );
    assert.equal(w.ids.length, BULK + 30, 'los 30 nuevos aparecen una sola vez');
    assert.equal(new Set(w.ids).size, w.ids.length);
    assert.deepEqual([...w.ids].sort((a, b) => a - b), w.ids, 'orden ascendente');
    const all = await page('?type=x.bulk&limit=500&after=0');
    assert.ok(all.events.length > 0);
    const again = await walk((qs) => page(qs), 'type=x.bulk', 500, 50);
    assert.deepEqual(again.ids, w.ids, 'una segunda pasada devuelve exactamente lo mismo');
  } finally {
    await other.drop();
  }
});

test('E4 filtros + cursor: type/subjectId respetan paginacion; cursor al final y mas alla devuelven vacio con nextAfter estable', { skip: SKIP }, async () => {
  const { other, page } = await seeded();
  try {
    const one = await page('?subjectType=seed&subjectId=777');
    assert.equal(one.events.length, 1);
    assert.equal(one.events[0].subjectId, '777');
    assert.equal(one.nextAfter, one.events[0].id);
    const none = await page('?type=no.existe');
    assert.deepEqual(none.events, []);
    assert.equal(none.nextAfter, 0, 'sin cursor de entrada y sin resultados: nextAfter 0');
    const edge = await page('?type=x.bulk&limit=1&after=0');
    const beyond = await page('?after=999999999999999');
    assert.deepEqual(beyond.events, []);
    assert.equal(beyond.nextAfter, 999999999999999, 'cursor mas alla del final: se conserva (sin desbordar bigint)');
    assert.ok(edge.nextAfter > 0);
  } finally {
    await other.drop();
  }
});

test('E5 aislamiento: cada licencia solo recorre SUS eventos, tambien al paginar', { skip: SKIP }, async () => {
  const { other, page, get } = await seeded();
  try {
    const b = await walk((qs) => page(qs, authB), 'type=x.bulk', 2, 50);
    assert.equal(b.ids.length, 3);
    const aIds = new Set((await walk((qs) => page(qs), 'type=x.bulk', 500, 50)).ids);
    assert.ok(b.ids.every((id) => !aIds.has(id)), 'ningun id de B aparece en A');
    assert.equal((await get('?limit=5', {})).statusCode, 401);
    assert.equal((await get('?limit=5', { authorization: 'Bearer token_incorrecto' })).statusCode, 401);
  } finally {
    await other.drop();
  }
});

test('E6 parametros invalidos: 400 con mensaje claro y SIN consultar datos; los validos limite siguen funcionando', { skip: SKIP }, async () => {
  const { other, get } = await seeded();
  try {
    const bad = [
      'after=-1', 'after=abc', 'after=1.5', 'after=1.5x', 'after=1e3', 'after=%2B5', 'after=0x10', 'after=NaN', 'after=Infinity', 'after=',
      'after=%20', 'after=9999999999999999', 'after=1&after=2',
      'limit=0', 'limit=-1', 'limit=abc', 'limit=1.5', 'limit=1e2', 'limit=NaN', 'limit=Infinity', 'limit=', 'limit=%20', 'limit=1&limit=2', 'limit=9999999999999999',
    ];
    for (const qs of bad) {
      const r = await get(`?${qs}`);
      assert.equal(r.statusCode, 400, qs);
      assert.equal(r.json().ok, false, qs);
      assert.match(r.json().error, /enteros positivos/, qs);
    }
    for (const qs of ['after=0', 'after=1', 'limit=1', 'limit=500', 'limit=999999999999999', 'after=0&limit=1']) {
      assert.equal((await get(`?${qs}`)).statusCode, 200, qs);
    }
  } finally {
    await other.drop();
  }
});

test('E7 sin PostgreSQL /v1/events responde 503 events_unavailable (modo JSON/memoria no se ve afectado)', async () => {
  const g = track(await buildGatewayApp(cfg(), { databaseUrl: null, stateFilePath: null }));
  const r = await g.app.inject({ method: 'GET', url: '/v1/events?limit=5', headers: authA });
  assert.equal(r.statusCode, 503);
  assert.equal(r.json().code, 'events_unavailable');
  const bad = await g.app.inject({ method: 'GET', url: '/v1/events?limit=abc', headers: authA });
  assert.equal(bad.statusCode, 503, 'sin base no hay nada que validar: el aviso de indisponibilidad prevalece');
});

// RIESGO CONOCIDO P-14 (NO corregido en este cierre; marcado `todo`: se ejecuta y se informa, pero no cuenta como fallo).
// Los ids de event_log se asignan al INSERTAR, no al CONFIRMAR. Si una transaccion con un id menor confirma DESPUES de otra con
// un id mayor, un consumidor que ya avanzo su cursor (`nextAfter`) pasa por encima del evento tardio y nunca lo ve.
// Solo ocurre con escritores concurrentes (p. ej. el worker de la cola y el flush de estado a la vez). Correccion posible:
// serializar los INSERT de eventos con pg_advisory_xact_lock, o paginar por (xmin) / snapshot. Ver TECHNICAL_DEBT.md P-14.
test('E8 [TODO P-14] un evento con id menor que confirma TARDE deberia aparecer en la siguiente pagina del cursor', { skip: SKIP, todo: 'P-14: riesgo conocido, no corregido en este cierre' }, async () => {
  const other = await makeTestDb('evgap');
  try {
    const g = track(await buildGatewayApp(cfg(), { databaseUrl: other.url, stateFilePath: null }));
    const licA = g.ctx.auth.authenticateBearer(authA.authorization)!.licenseId;
    const ws = (await g.ctx.durable!.workspaces.resolve(licA)).id;
    const slow = await other.pool.connect();
    try {
      await slow.query('BEGIN');
      await slow.query(`INSERT INTO event_log (workspace_id, type) VALUES ($1, 'tardio')`, [ws]); // id menor, sin confirmar todavia
      await g.ctx.durable!.events.append({ workspaceId: ws, type: 'rapido' }); // id mayor, confirmado
      const p1 = (await g.app.inject({ method: 'GET', url: '/v1/events', headers: authA })).json() as Page;
      assert.deepEqual(p1.events.map((e) => e.type), ['rapido']);
      await slow.query('COMMIT'); // el id menor confirma despues
      const p2 = (await g.app.inject({ method: 'GET', url: `/v1/events?after=${p1.nextAfter}`, headers: authA })).json() as Page;
      assert.deepEqual(p2.events.map((e) => e.type), ['tardio'], 'el consumidor deberia recibir el evento tardio');
    } finally {
      await slow.query('ROLLBACK').catch(() => undefined);
      slow.release();
    }
  } finally {
    await other.drop();
  }
});
