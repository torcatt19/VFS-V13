import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Migrator, checksumOf, type Migration } from '../../src/core/db/migrator.js';
import { MIGRATIONS } from '../../src/core/db/migrations/index.js';
import { SKIP, makeTestDb, type TestDb } from './helpers.js';

let db: TestDb;
before(async () => {
  if (!SKIP) db = await makeTestDb('mig');
});
after(async () => {
  if (db) await db.drop();
});

async function tables(): Promise<string[]> {
  const r = await db.pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY 1`
  );
  return r.rows.map((x) => x.table_name as string);
}

test('A1 migraciones: suben, son idempotentes y bajan a cero sin residuos', { skip: SKIP }, async () => {
  const m = new Migrator(db.pool);
  assert.deepEqual(await m.up(), MIGRATIONS.map((x) => x.version));
  assert.deepEqual(await m.up(), [], 'segunda ejecucion no aplica nada');
  const t = await tables();
  for (const name of ['workspaces', 'event_log', 'work_queue', 'studio_projects', 'gateway_jobs', 'credit_ledger', 'license_state']) {
    assert.ok(t.includes(name), `falta la tabla ${name}`);
  }
  const st = await m.status();
  assert.ok(st.every((s) => s.applied && s.checksumOk));

  assert.deepEqual(await m.down(1), [3]);
  await db.pool.query('TRUNCATE event_log'); // sin la migracion 3, TRUNCATE vuelve a estar permitido (documentado)
  assert.deepEqual(await m.up(), [3], 'subir de nuevo tras bajar funciona');
  await assert.rejects(db.pool.query('TRUNCATE event_log'), /no permitido/);
  assert.deepEqual(await m.down(2), [3, 2]);
  assert.ok(!(await tables()).includes('studio_projects'));
  assert.deepEqual(await m.up(), [2, 3]);
  assert.deepEqual(await m.down(99), [3, 2, 1]);
  assert.deepEqual(await tables(), ['schema_migrations'], 'solo queda la tabla de control');
  const fns = await db.pool.query(`SELECT proname FROM pg_proc WHERE proname = 'event_log_immutable' AND pronamespace = current_schema()::regnamespace`);
  assert.equal(fns.rowCount, 0, 'la funcion del trigger tambien se elimina');
  const fns3 = await db.pool.query(`SELECT proname FROM pg_proc WHERE proname = 'event_log_no_truncate' AND pronamespace = current_schema()::regnamespace`);
  assert.equal(fns3.rowCount, 0);
  await m.up();
});

test('A2 migraciones: dos migradores simultaneos no se corrompen', { skip: SKIP }, async () => {
  const other = await makeTestDb('migc');
  try {
    const results = await Promise.all([1, 2, 3, 4].map(() => new Migrator(other.pool).up()));
    const applied = results.flat().sort();
    assert.deepEqual(applied, MIGRATIONS.map((x) => x.version), 'cada version se aplica exactamente una vez');
    const r = await other.pool.query('SELECT count(*)::int AS n FROM schema_migrations');
    assert.equal(r.rows[0].n, MIGRATIONS.length);
  } finally {
    await other.drop();
  }
});

test('A3 migraciones: una migracion ya aplicada y editada se detecta por checksum', { skip: SKIP }, async () => {
  const other = await makeTestDb('migk');
  try {
    await new Migrator(other.pool).up();
    const tampered: Migration[] = MIGRATIONS.map((x, i) => (i === 0 ? { ...x, up: x.up + '\n-- editada' } : x));
    await assert.rejects(new Migrator(other.pool, tampered).up(), /checksum distinto/);
    assert.notEqual(checksumOf(tampered[0]), checksumOf(MIGRATIONS[0]));
  } finally {
    await other.drop();
  }
});

test('migraciones: una migracion que falla hace rollback y no deja version registrada', { skip: SKIP }, async () => {
  const other = await makeTestDb('migf');
  try {
    const bad: Migration[] = [
      { version: 1, name: 'ok', up: 'CREATE TABLE t1 (id int)', down: 'DROP TABLE t1' },
      { version: 2, name: 'rota', up: 'CREATE TABLE t2 (id int); SELECT * FROM no_existe;', down: 'DROP TABLE t2' },
    ];
    await assert.rejects(new Migrator(other.pool, bad).up(), /Fallo al aplicar la migracion 2/);
    const r = await other.pool.query('SELECT version FROM schema_migrations ORDER BY 1');
    assert.deepEqual(r.rows.map((x) => x.version), [1]);
    const t2 = await other.pool.query(`SELECT to_regclass('t2') AS t`);
    assert.equal(t2.rows[0].t, null, 'la tabla de la migracion fallida no quedo creada');
  } finally {
    await other.drop();
  }
});

test('migraciones: versiones no consecutivas se rechazan al construir', () => {
  assert.throws(
    () => new Migrator({} as never, [{ version: 2, name: 'x', up: '', down: '' }]),
    /no consecutivas/
  );
});

// ---------------------------------------------------------------------------------------------------------------
// Hallazgo 1 del cierre de 4b: down() debe verificar el checksum ANTES de ejecutar cualquier reversion.
// ---------------------------------------------------------------------------------------------------------------

/** Foto del estado observable de la base: tablas, versiones+checksums registrados, y si TRUNCATE sigue prohibido. */
async function snapshot(pool: TestDb['pool']) {
  const t = await pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY 1`);
  const m = await pool.query('SELECT version, name, checksum FROM schema_migrations ORDER BY version');
  const fns = await pool.query(`SELECT proname FROM pg_proc WHERE pronamespace = current_schema()::regnamespace ORDER BY 1`);
  const trg = await pool.query(`SELECT tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal ORDER BY 1`);
  return { tables: t.rows.map((x) => x.table_name), migrations: m.rows, functions: fns.rows.map((x) => x.proname), triggers: trg.rows.map((x) => x.tgname) };
}

/** Misma lista de migraciones, con el `down` de la version indicada alterado (peligroso a proposito). */
const withEditedDown = (version: number): Migration[] =>
  MIGRATIONS.map((x) => (x.version === version ? { ...x, down: `${x.down}\nDROP TABLE IF EXISTS workspaces CASCADE;` } : x));

test('H1 down() con la ultima migracion editada: rechaza, no revierte nada y la base queda identica', { skip: SKIP }, async () => {
  const other = await makeTestDb('migd1');
  try {
    await new Migrator(other.pool).up();
    const before = await snapshot(other.pool);
    const edited = new Migrator(other.pool, withEditedDown(3));
    await assert.rejects(edited.down(1), /migracion 3 .*checksum distinto.*No se modifico la base/s);
    assert.deepEqual(await snapshot(other.pool), before, 'ni tablas, ni versiones, ni funciones, ni triggers cambiaron');
    await assert.rejects(other.pool.query('TRUNCATE event_log'), /no permitido/, 'el efecto de la migracion 3 sigue activo');
    const st = await edited.status();
    assert.equal(st.find((s) => s.version === 3)!.checksumOk, false, 'status() tambien lo senala');
  } finally {
    await other.drop();
  }
});

test('H1 down(N) es todo-o-nada: una migracion intermedia editada impide revertir incluso las intactas posteriores', { skip: SKIP }, async () => {
  const other = await makeTestDb('migd2');
  try {
    await new Migrator(other.pool).up();
    const before = await snapshot(other.pool);
    const edited = new Migrator(other.pool, withEditedDown(2));
    await assert.rejects(edited.down(2), /migracion 2 .*checksum distinto/s);
    assert.deepEqual(await snapshot(other.pool), before, 'la 3 (intacta) tampoco se revirtio: se valida todo antes de ejecutar algo');
    await assert.rejects(edited.planDown(2), /migracion 2 .*checksum distinto/s, 'planDown() da el mismo veredicto sin escribir');
    // la 3 si se puede revertir sola: la editada (2) no esta entre las que se piden
    assert.deepEqual(await edited.down(1), [3]);
    assert.equal((await snapshot(other.pool)).migrations.length, 2);
  } finally {
    await other.drop();
  }
});

test('H1 down() con el checksum guardado en la base alterado: rechaza; con el codigo correcto restaurado, revierte', { skip: SKIP }, async () => {
  const other = await makeTestDb('migd3');
  try {
    const m = new Migrator(other.pool);
    await m.up();
    const good = (await other.pool.query('SELECT checksum FROM schema_migrations WHERE version = 3')).rows[0].checksum as string;
    await other.pool.query(`UPDATE schema_migrations SET checksum = 'alterado' WHERE version = 3`);
    const before = await snapshot(other.pool);
    await assert.rejects(m.down(1), /checksum distinto/);
    assert.deepEqual(await snapshot(other.pool), before);
    assert.deepEqual(await m.planDown(1).catch(() => 'rechazado'), 'rechazado');
    await other.pool.query('UPDATE schema_migrations SET checksum = $1 WHERE version = 3', [good]);
    assert.deepEqual(await m.planDown(1), [3], 'planDown() no escribe: la migracion sigue aplicada');
    assert.equal((await snapshot(other.pool)).migrations.length, 3);
    assert.deepEqual(await m.down(1), [3], 'con el checksum correcto la reversion funciona');
  } finally {
    await other.drop();
  }
});

test('H1 down() sobre una version que el codigo no conoce: rechaza sin tocar nada (ni las conocidas posteriores)', { skip: SKIP }, async () => {
  const other = await makeTestDb('migd4');
  try {
    await new Migrator(other.pool).up();
    const before = await snapshot(other.pool);
    const old = new Migrator(other.pool, MIGRATIONS.slice(0, 2)); // codigo "antiguo": no conoce la 3
    await assert.rejects(old.down(1), /migracion 3 que este codigo no conoce.*No se modifico la base/s);
    await assert.rejects(old.down(3), /no conoce/);
    assert.deepEqual(await snapshot(other.pool), before);
  } finally {
    await other.drop();
  }
});

test('H1 CLI: `db:rollback --yes` con checksum alterado se rechaza ANTES de respaldar o tocar la base', { skip: SKIP }, async () => {
  const other = await makeTestDb('migd5');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vfs-cli-'));
  try {
    await new Migrator(other.pool).up();
    await other.pool.query(`UPDATE schema_migrations SET checksum = 'alterado' WHERE version = 3`);
    const before = await snapshot(other.pool);
    const tsx = path.resolve('node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
    const script = path.resolve('scripts', 'db.ts');
    const r = spawnSync(tsx, [script, 'rollback', '--yes'], { cwd, env: { PATH: process.env.PATH ?? '', DATABASE_URL: other.url }, encoding: 'utf8', timeout: 60_000, shell: process.platform === 'win32' });
    assert.equal(r.status, 1, `salida: ${r.stderr}`);
    assert.match(r.stderr, /checksum distinto/);
    assert.ok(!r.stdout.includes('Respaldo verificado') && !r.stderr.includes('respaldo'), 'no llego a intentar el respaldo');
    assert.ok(!fs.existsSync(path.join(cwd, 'data', 'backups')), 'no se creo ningun respaldo');
    assert.ok(!(r.stdout + r.stderr).includes(other.url), 'la cadena de conexion no se imprime');
    assert.deepEqual(await snapshot(other.pool), before, 'la base no cambio');
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
    await other.drop();
  }
});
