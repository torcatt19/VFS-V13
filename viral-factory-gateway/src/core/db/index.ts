import fs from 'node:fs';
import { EventLog } from './event-log.js';
import { Migrator } from './migrator.js';
import { PgStateStore, type PgStateStoreOptions } from './pg-state-store.js';
import { createPool, pingDb, redactDbUrl, type DbPool } from './pool.js';
import { PersistentStateStore } from '../state-store.js';
import { WorkQueue } from './work-queue.js';
import { WorkspaceRegistry } from './workspaces.js';

export * from './pool.js';
export * from './migrator.js';
export * from './event-log.js';
export * from './work-queue.js';
export * from './queue-worker.js';
export * from './workspaces.js';
export * from './pg-state-store.js';
export * from './backup.js';
export * from './event-types.js';
export * from './audit.js';

export interface DurableServices {
  pool: DbPool;
  workspaces: WorkspaceRegistry;
  events: EventLog;
  queue: WorkQueue;
  stateStore: PgStateStore;
  importResult?: Record<string, number> | 'skipped_nonempty' | 'already_imported' | 'no_json';
  health(): Promise<{
    mode: 'postgres';
    ok: boolean;
    latencyMs: number;
    error?: string;
    store: ReturnType<PgStateStore['getHealth']>;
    queue?: Record<string, number>;
  }>;
  close(): Promise<void>;
}

export interface OpenDurableOptions {
  connectionString: string;
  /**
   * Aplica migraciones pendientes al abrir (por defecto true) SOLO si la base es nueva (ninguna migracion aplicada).
   * Si ya hay datos y faltan migraciones, el Gateway no arranca: hay que ejecutar `npm run db:migrate`,
   * que hace antes un respaldo verificado.
   */
  autoMigrate?: boolean;
  /** Ruta del JSON previo a importar una sola vez si la base esta vacia. Nunca se modifica. */
  importJsonPath?: string | null;
  poolMax?: number;
  store?: PgStateStoreOptions;
}

/** Abre PostgreSQL, migra, carga el estado en memoria e importa el JSON previo si corresponde. */
export async function openDurable(opts: OpenDurableOptions): Promise<DurableServices> {
  const pool = createPool({ connectionString: opts.connectionString, max: opts.poolMax });
  try {
    if (opts.autoMigrate !== false) {
      const migrator = new Migrator(pool);
      const st = await migrator.status();
      const pending = st.filter((x) => !x.applied).length;
      const applied = st.length - pending;
      if (pending > 0 && applied > 0) {
        throw new Error(
          `Hay ${pending} migracion(es) pendiente(s) en una base con datos. Ejecuta "npm run db:migrate" (hace un respaldo verificado antes) y reinicia el Gateway.`
        );
      }
      await migrator.up();
    }
    const workspaces = new WorkspaceRegistry(pool);
    await workspaces.list();
    const stateStore = new PgStateStore(pool, workspaces, opts.store);
    await stateStore.hydrate();

    let importResult: DurableServices['importResult'];
    const marker = await pool.query(`SELECT value FROM app_meta WHERE key = 'json_import_v1'`);
    if (marker.rows.length > 0) {
      importResult = 'already_imported';
    } else if (!(await stateStore.isEmpty())) {
      importResult = 'skipped_nonempty';
      await pool.query(`INSERT INTO app_meta(key, value) VALUES ('json_import_v1', '"skipped_nonempty"') ON CONFLICT DO NOTHING`);
    } else if (opts.importJsonPath && fs.existsSync(opts.importJsonPath)) {
      const source = new PersistentStateStore(opts.importJsonPath);
      importResult = await stateStore.importFrom(source);
      // El marcador solo se escribe si PostgreSQL coincide con el JSON (mismos conjuntos de IDs por licencia).
      const problems = await stateStore.verifyAgainst(source);
      if (problems.length > 0) {
        throw new Error(`La verificacion de la importacion desde JSON fallo: ${problems.join('; ')}. No se marco como importado.`);
      }
      await pool.query(
        `INSERT INTO app_meta(key, value) VALUES ('json_import_v1', $1::jsonb) ON CONFLICT DO NOTHING`,
        [JSON.stringify({ at: new Date().toISOString(), counts: importResult })]
      );
    } else {
      importResult = 'no_json';
    }

    const queue = new WorkQueue(pool);
    const events = new EventLog(pool);
    return {
      pool,
      workspaces,
      events,
      queue,
      stateStore,
      importResult,
      async health() {
        const ping = await pingDb(pool);
        let q: Record<string, number> | undefined;
        if (ping.ok) {
          try {
            q = await queue.stats();
          } catch {
            q = undefined;
          }
        }
        return { mode: 'postgres', ok: ping.ok, latencyMs: ping.latencyMs, error: ping.error, store: stateStore.getHealth(), queue: q };
      },
      async close() {
        try {
          await stateStore.close();
        } finally {
          await pool.end();
        }
      },
    };
  } catch (err) {
    await pool.end().catch(() => undefined);
    throw new Error(`No se pudo abrir PostgreSQL: ${redactDbUrl((err as Error).message)}`);
  }
}
