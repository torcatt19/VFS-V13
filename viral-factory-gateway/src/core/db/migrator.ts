import crypto from 'node:crypto';
import type { DbPool } from './pool.js';
import { MIGRATIONS } from './migrations/index.js';

export interface Migration {
  version: number;
  name: string;
  up: string;
  down: string;
}

export interface MigrationStatus {
  version: number;
  name: string;
  applied: boolean;
  appliedAt?: string;
  checksumOk?: boolean;
}

const LOCK_KEY_1 = 0x5646; // 'VF'
const LOCK_KEY_2 = 0x4d47; // 'MG'

export function checksumOf(m: Migration): string {
  return crypto.createHash('sha256').update(`${m.version}\n${m.name}\n${m.up}\n${m.down}`).digest('hex');
}

function assertSequential(list: Migration[]): void {
  list.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`Migraciones no consecutivas: se esperaba version ${i + 1} y hay ${m.version} (${m.name}).`);
    }
  });
}

/**
 * Migrador versionado con `down` por migracion, checksum y bloqueo consultivo.
 * Cada migracion corre en su propia transaccion (PostgreSQL admite DDL transaccional).
 */
export class Migrator {
  constructor(
    private readonly pool: DbPool,
    private readonly migrations: Migration[] = MIGRATIONS
  ) {
    assertSequential(migrations);
  }

  private async ensureTable(c: { query: DbPool['query'] }): Promise<void> {
    await c.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     integer PRIMARY KEY,
        name        text NOT NULL,
        checksum    text NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )`);
  }

  private async withLock<T>(fn: (c: import('pg').PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1, $2)', [LOCK_KEY_1, LOCK_KEY_2]);
      try {
        await this.ensureTable(client);
        return await fn(client);
      } finally {
        await client.query('SELECT pg_advisory_unlock($1, $2)', [LOCK_KEY_1, LOCK_KEY_2]);
      }
    } finally {
      client.release();
    }
  }

  private async appliedRows(c: { query: DbPool['query'] }): Promise<Map<number, { name: string; checksum: string; applied_at: Date }>> {
    const r = await c.query('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version');
    return new Map(r.rows.map((x) => [x.version as number, x]));
  }

  /** Aplica las pendientes (hasta `target` si se indica). Devuelve las versiones aplicadas. */
  async up(target?: number): Promise<number[]> {
    return this.withLock(async (c) => {
      const applied = await this.appliedRows(c);
      for (const m of this.migrations) {
        const row = applied.get(m.version);
        if (row && row.checksum !== checksumOf(m)) {
          throw new Error(
            `La migracion ${m.version} (${m.name}) ya aplicada fue modificada (checksum distinto). No se edita una migracion aplicada: crea una nueva.`
          );
        }
      }
      const done: number[] = [];
      for (const m of this.migrations) {
        if (applied.has(m.version)) continue;
        if (target !== undefined && m.version > target) break;
        await c.query('BEGIN');
        try {
          await c.query(m.up);
          await c.query('INSERT INTO schema_migrations(version, name, checksum) VALUES ($1,$2,$3)', [
            m.version,
            m.name,
            checksumOf(m),
          ]);
          await c.query('COMMIT');
          done.push(m.version);
        } catch (err) {
          await c.query('ROLLBACK');
          throw new Error(`Fallo al aplicar la migracion ${m.version} (${m.name}): ${(err as Error).message}`);
        }
      }
      return done;
    });
  }

  /**
   * Valida, SIN escribir nada, que las ultimas `steps` migraciones aplicadas se pueden revertir:
   * el codigo las conoce y su checksum coincide con el registrado al aplicarlas. Si el `down` del codigo
   * ya no es el de la migracion que se aplico, ejecutarlo podria borrar o dejar cosas distintas de las esperadas.
   * Devuelve las migraciones a revertir (de la mas reciente a la mas antigua) o lanza sin haber tocado la base.
   */
  private async selectForDown(
    c: { query: DbPool['query'] },
    steps: number
  ): Promise<Migration[]> {
    const applied = await this.appliedRows(c);
    const versions = [...applied.keys()].sort((a, b) => b - a).slice(0, Math.max(0, steps));
    const selected: Migration[] = [];
    for (const v of versions) {
      const m = this.migrations.find((x) => x.version === v);
      if (!m) throw new Error(`La base tiene la migracion ${v} que este codigo no conoce; no se puede revertir. No se modifico la base.`);
      if (applied.get(v)!.checksum !== checksumOf(m)) {
        throw new Error(
          `La migracion ${v} (${m.name}) aplicada tiene un checksum distinto del codigo actual: se rechaza la reversion ` +
            `(su down() ya no es el que corresponde a lo que se aplico). No se modifico la base.`
        );
      }
      selected.push(m);
    }
    return selected;
  }

  /** Comprueba (solo lectura) que `down(steps)` seria aceptado. Devuelve las versiones que revertiria. */
  async planDown(steps = 1): Promise<number[]> {
    return this.withLock(async (c) => (await this.selectForDown(c, steps)).map((m) => m.version));
  }

  /**
   * Revierte las ultimas `steps` migraciones aplicadas (por defecto 1). Devuelve las versiones revertidas.
   * Antes de ejecutar CUALQUIER `down` se verifica el checksum de TODAS las que se van a revertir: si una no coincide
   * (o es desconocida) se rechaza la operacion completa sin tocar la base.
   */
  async down(steps = 1): Promise<number[]> {
    return this.withLock(async (c) => {
      const selected = await this.selectForDown(c, steps);
      const done: number[] = [];
      for (const m of selected) {
        await c.query('BEGIN');
        try {
          await c.query(m.down);
          await c.query('DELETE FROM schema_migrations WHERE version = $1', [m.version]);
          await c.query('COMMIT');
          done.push(m.version);
        } catch (err) {
          await c.query('ROLLBACK');
          throw new Error(`Fallo al revertir la migracion ${m.version} (${m.name}): ${(err as Error).message}`);
        }
      }
      return done;
    });
  }

  async status(): Promise<MigrationStatus[]> {
    return this.withLock(async (c) => {
      const applied = await this.appliedRows(c);
      return this.migrations.map((m) => {
        const row = applied.get(m.version);
        return {
          version: m.version,
          name: m.name,
          applied: Boolean(row),
          appliedAt: row?.applied_at.toISOString(),
          checksumOk: row ? row.checksum === checksumOf(m) : undefined,
        };
      });
    });
  }
}
