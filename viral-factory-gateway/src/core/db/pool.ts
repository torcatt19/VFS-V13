import pg from 'pg';
import { redactSecrets } from '../security.js';

export type DbPool = pg.Pool;
export type DbClient = pg.PoolClient;
export type Queryable = Pick<pg.Pool, 'query'> | Pick<pg.PoolClient, 'query'>;

/** Quita usuario y clave de cualquier cadena de conexion que aparezca en un texto. */
export function redactDbUrl(text: string): string {
  return redactSecrets(String(text || '')).replace(
    /\b(postgres(?:ql)?:\/\/)[^@\s/]*@/gi,
    '$1[REDACTED]@'
  );
}

export interface PoolOptions {
  connectionString: string;
  max?: number;
  connectionTimeoutMs?: number;
  statementTimeoutMs?: number;
  applicationName?: string;
}

/**
 * Crea un pool. No abre conexiones hasta la primera consulta. Nunca registra la cadena de conexion.
 * Los errores de clientes inactivos se capturan para que no tumben el proceso.
 */
export function createPool(opts: PoolOptions): DbPool {
  const pool = new pg.Pool({
    connectionString: opts.connectionString,
    max: opts.max ?? 8,
    connectionTimeoutMillis: opts.connectionTimeoutMs ?? 5000,
    statement_timeout: opts.statementTimeoutMs ?? 30000,
    application_name: opts.applicationName ?? 'viral-factory-gateway',
  });
  pool.on('error', () => {
    // Cliente inactivo caido (reinicio de PostgreSQL): el pool abrira otro en la siguiente consulta.
  });
  return pool;
}

export async function withTransaction<T>(pool: DbPool, fn: (client: DbClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // la conexion ya estaba rota
    }
    throw err;
  } finally {
    client.release();
  }
}

export interface DbPing {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export async function pingDb(pool: DbPool): Promise<DbPing> {
  const started = Date.now();
  try {
    await pool.query('SELECT 1');
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: redactDbUrl((err as Error).message) };
  }
}
