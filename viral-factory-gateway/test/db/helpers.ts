import crypto from 'node:crypto';
import { afterEach } from 'node:test';
import pg from 'pg';
import { createPool, type DbPool } from '../../src/core/db/pool.js';

/** Cadena de conexion de pruebas: variable VF_TEST_DATABASE_URL. Sin ella, las pruebas de BD se OMITEN. */
export const TEST_DB_URL = process.env.VF_TEST_DATABASE_URL || '';
export const SKIP = TEST_DB_URL ? false : 'VF_TEST_DATABASE_URL no definida: pruebas contra PostgreSQL omitidas';

// --- Limpieza garantizada --------------------------------------------------------------------------------------
// Todo recurso que una prueba abre (app Fastify, almacen, pool de openDurable...) se REGISTRA con track()/trackClose().
// Se cierra (1) tras CADA prueba (afterEach, se cumpla o no la asercion) y (2) otra vez antes de borrar un esquema.
// Cerrar dos veces es inocuo; los errores de cierre (p. ej. base caida a proposito) se ignoran aqui: la prueba que
// los espera ya los comprobo explicitamente.
type Closer = () => Promise<unknown>;
const closers: Closer[] = [];

/** Registra para cierre garantizado una app del Gateway (`{ app }`) o cualquier objeto con `close()`. */
export function track<T extends { app: { close(): Promise<unknown> } } | { close(): Promise<unknown> }>(res: T): T {
  closers.push(() => ('app' in res ? res.app.close() : res.close()));
  return res;
}
/** Registra un cierre arbitrario (p. ej. `pool.end()`). */
export function trackClose(fn: Closer): void {
  closers.push(fn);
}
/** Cierra en orden inverso todo lo registrado. Devuelve cuantos cierres fallaron (ya ignorados). */
export async function closeTracked(): Promise<number> {
  let failed = 0;
  while (closers.length) {
    const fn = closers.pop()!;
    try {
      await fn();
    } catch {
      failed++;
    }
  }
  return failed;
}
afterEach(async () => {
  await closeTracked();
});

export interface TestDb {
  url: string;
  schema: string;
  pool: DbPool;
  /** Nuevo pool sobre el mismo esquema (simula un proceso nuevo tras reiniciar). */
  reopen(): DbPool;
  drop(): Promise<void>;
}

/** Crea un esquema aislado por prueba, para que los archivos puedan correr en paralelo sin pisarse. */
export async function makeTestDb(tag: string): Promise<TestDb> {
  const schema = `t_${tag}_${crypto.randomBytes(4).toString('hex')}`.replace(/[^a-z0-9_]/gi, '_').toLowerCase();
  const admin = new pg.Client({ connectionString: TEST_DB_URL });
  try {
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schema}"`);
  } finally {
    await admin.end().catch(() => undefined);
  }
  const u = new URL(TEST_DB_URL);
  u.searchParams.set('options', `-c search_path=${schema}`);
  const url = u.toString();
  const pools: DbPool[] = [];
  const open = () => {
    const p = createPool({ connectionString: url, max: 10 });
    pools.push(p);
    return p;
  };
  const pool = open();
  let dropped = false;
  return {
    url,
    schema,
    pool,
    reopen: open,
    async drop() {
      if (dropped) return;
      dropped = true;
      await closeTracked(); // primero apps/almacenes que usan este esquema
      await Promise.allSettled(pools.map((p) => p.end()));
      const a = new pg.Client({ connectionString: TEST_DB_URL });
      try {
        await a.connect();
        await a.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await a.end().catch(() => undefined);
      }
    },
  };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
