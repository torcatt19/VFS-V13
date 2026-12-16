import {
  PersistentStateStore,
  type CreditLedgerEntry,
  type GatewayPersistedState,
  type IdempotencyRecord,
  type PersistedLicenseState,
  type PersistedMediaAsset,
  type PersistedStudioProject,
} from '../state-store.js';
import type { GatewayJob } from '../job-store.js';
import { appendEventTx } from './event-log.js';
import { redactDbUrl, withTransaction, type DbPool } from './pool.js';
import type { WorkspaceRegistry } from './workspaces.js';

export interface PgStoreHealth {
  mode: 'postgres';
  pendingWrites: boolean;
  /** true si hay escrituras pendientes Y el ultimo intento de guardarlas fallo. */
  degraded: boolean;
  /** Desde cuando hay cambios en memoria sin confirmar en PostgreSQL (ISO), o null. */
  unconfirmedSince: string | null;
  flushes: number;
  failures: number;
  lastFlushAt: string | null;
  lastError: string | null;
}

export interface PgStateStoreOptions {
  debounceMs?: number;
  retryMs?: number;
  onError?: (err: Error) => void;
}

const MAX = { jobs: 1000, idempotency: 1500, ledger: 2000, assets: 1000, projects: 200 };

function toDate(v: unknown): Date {
  const d = new Date(String(v || ''));
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

type Snapshot = {
  projects: Map<string, string>;
  jobs: Map<string, string>;
  idempotency: Map<string, string>;
  ledger: Map<string, string>;
  assets: Map<string, string>;
  licenses: Map<string, string>;
};

function emptySnapshot(): Snapshot {
  return {
    projects: new Map(),
    jobs: new Map(),
    idempotency: new Map(),
    ledger: new Map(),
    assets: new Map(),
    licenses: new Map(),
  };
}

/**
 * Almacen de estado respaldado por PostgreSQL con la MISMA API sincrona que `PersistentStateStore`.
 * Lee de memoria; las escrituras se agrupan y se envian a PostgreSQL en orden (escritura diferida).
 * Transitorio: ver FICHA_FASE_4B.md seccion 2 para la limitacion de durabilidad y su plan (4b-4).
 */
export class PgStateStore extends PersistentStateStore {
  private snapshot: Snapshot = emptySnapshot();
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> | null = null;
  private closed = false;
  private flushes = 0;
  private failures = 0;
  private lastFlushAt: string | null = null;
  private lastError: string | null = null;
  private dirtySince: string | null = null;
  private readonly debounceMs: number;
  private readonly retryMs: number;
  private readonly onError?: (err: Error) => void;

  constructor(
    private readonly pool: DbPool,
    private readonly registry: WorkspaceRegistry,
    opts: PgStateStoreOptions = {}
  ) {
    super(null);
    this.debounceMs = opts.debounceMs ?? 25;
    this.retryMs = opts.retryMs ?? 1500;
    this.onError = opts.onError;
  }

  override isPersistent(): boolean {
    return true;
  }

  override persistenceMode(): 'postgres' {
    return 'postgres';
  }

  hasPendingWrites(): boolean {
    return this.dirty || this.current !== null;
  }

  /**
   * PostgreSQL esta rechazando escrituras: hay cambios sin confirmar y el ultimo intento fallo.
   * Sigue siendo true MIENTRAS un reintento esta en curso (`current`): durante el intento `dirty` pasa un instante a false
   * y, sin esta condicion, el modo fail-closed se abria justo en esa ventana y dejaba entrar escrituras nuevas.
   */
  isDegraded(): boolean {
    return this.lastError !== null && (this.dirty || this.current !== null);
  }

  /**
   * Barrera de durabilidad: no devuelve hasta que todo lo escrito en memoria este CONFIRMADO por PostgreSQL.
   * Lanza si no se pudo confirmar. Si no hay nada pendiente, vuelve de inmediato.
   */
  async confirm(): Promise<void> {
    if (!this.hasPendingWrites()) return;
    await this.flush();
  }

  getHealth(): PgStoreHealth {
    return {
      mode: 'postgres',
      pendingWrites: this.hasPendingWrites(),
      degraded: this.isDegraded(),
      unconfirmedSince: this.dirtySince,
      flushes: this.flushes,
      failures: this.failures,
      lastFlushAt: this.lastFlushAt,
      lastError: this.lastError,
    };
  }

  // ---------- Carga ----------

  /** Carga el estado desde PostgreSQL a memoria. Debe llamarse antes de crear JobStore/AuthManager. */
  async hydrate(): Promise<void> {
    const st: GatewayPersistedState = {
      schemaVersion: 3,
      updatedAt: new Date().toISOString(),
      jobs: [],
      idempotency: [],
      licenses: {},
      creditLedger: [],
      assets: [],
      projects: [],
    };
    const q = (sql: string, params: unknown[] = []) => this.pool.query(sql, params);

    const jobs = await q(`SELECT data FROM gateway_jobs ORDER BY created_at DESC, id DESC LIMIT $1`, [MAX.jobs]);
    st.jobs = jobs.rows.map((r) => r.data as GatewayJob).reverse();

    const idem = await q(
      `SELECT w.slug, i.key, i.job_id, i.created_at FROM idempotency_keys i JOIN workspaces w ON w.id = i.workspace_id
        ORDER BY i.created_at DESC LIMIT $1`,
      [MAX.idempotency]
    );
    st.idempotency = idem.rows
      .map(
        (r): IdempotencyRecord => ({
          key: r.key,
          licenseId: r.slug,
          jobId: r.job_id,
          createdAt: (r.created_at as Date).toISOString(),
        })
      )
      .reverse();

    const led = await q(
      `SELECT w.slug, l.* FROM credit_ledger l JOIN workspaces w ON w.id = l.workspace_id
        ORDER BY l.ts DESC, l.id DESC LIMIT $1`,
      [MAX.ledger]
    );
    st.creditLedger = led.rows
      .map((r): CreditLedgerEntry => {
        const e: CreditLedgerEntry = {
          id: r.id,
          licenseId: r.slug,
          engine: r.engine,
          delta: r.delta,
          reason: r.reason,
          timestamp: (r.ts as Date).toISOString(),
        };
        if (r.job_id) e.jobId = r.job_id;
        if (r.project_id) e.projectId = r.project_id;
        if (r.estimated_cost_usd !== null && r.estimated_cost_usd !== undefined) e.estimatedCostUsd = r.estimated_cost_usd;
        return e;
      })
      .reverse();

    const assets = await q(`SELECT data FROM media_assets ORDER BY created_at DESC LIMIT $1`, [MAX.assets]);
    st.assets = assets.rows.map((r) => r.data as PersistedMediaAsset).reverse();

    const projects = await q(`SELECT data FROM studio_projects ORDER BY updated_at DESC LIMIT $1`, [MAX.projects]);
    st.projects = projects.rows.map((r) => r.data as PersistedStudioProject).reverse();

    const lic = await q(`SELECT w.slug, s.data FROM license_state s JOIN workspaces w ON w.id = s.workspace_id`);
    for (const r of lic.rows) st.licenses[r.slug as string] = r.data as PersistedLicenseState;

    this.state = st;
    this.snapshot = this.buildSnapshot();
  }

  /** Cuenta filas de negocio (para decidir la importacion inicial desde JSON). */
  async isEmpty(): Promise<boolean> {
    const r = await this.pool.query(
      `SELECT (SELECT count(*) FROM studio_projects) + (SELECT count(*) FROM gateway_jobs)
            + (SELECT count(*) FROM credit_ledger) + (SELECT count(*) FROM media_assets) AS n`
    );
    return Number(r.rows[0].n) === 0;
  }

  /**
   * Copia a memoria el contenido de un `PersistentStateStore` (p. ej. el JSON previo) y lo guarda.
   * No modifica ni borra el origen.
   */
  async importFrom(source: PersistentStateStore): Promise<Record<string, number>> {
    const src = (source as unknown as { state: GatewayPersistedState }).state;
    this.state = {
      ...this.state,
      jobs: [...src.jobs],
      idempotency: [...src.idempotency],
      licenses: { ...src.licenses },
      creditLedger: [...src.creditLedger],
      assets: [...src.assets],
      projects: [...src.projects],
    };
    await this.flush();
    return {
      projects: src.projects.length,
      jobs: src.jobs.length,
      creditLedger: src.creditLedger.length,
      assets: src.assets.length,
      licenses: Object.keys(src.licenses).length,
    };
  }

  /**
   * Comprueba que lo que hay en PostgreSQL coincide con el origen importado: mismos conjuntos de identificadores
   * (por licencia/workspace) en proyectos, jobs, libro de creditos, assets, claves de idempotencia y licencias.
   * Devuelve la lista de discrepancias (vacia = coincide). Solo lee.
   */
  async verifyAgainst(source: PersistentStateStore): Promise<string[]> {
    const src = (source as unknown as { state: GatewayPersistedState }).state;
    const problems: string[] = [];
    const check = async (label: string, sql: string, expected: string[]) => {
      const r = await this.pool.query(sql);
      const got = new Set((r.rows as { slug: string; k: string }[]).map((x) => `${x.slug}\u0000${x.k}`));
      const exp = new Set(expected);
      const missing = [...exp].filter((x) => !got.has(x)).length;
      const extra = [...got].filter((x) => !exp.has(x)).length;
      if (missing || extra) problems.push(`${label}: faltan ${missing}, sobran ${extra} (origen ${exp.size}, base ${got.size})`);
    };
    const ws = (t: string, col: string) =>
      `SELECT w.slug AS slug, t.${col} AS k FROM ${t} t JOIN workspaces w ON w.id = t.workspace_id`;
    await check('proyectos', ws('studio_projects', 'id'), src.projects.map((x) => `${x.licenseId}\u0000${x.id}`));
    await check('jobs', ws('gateway_jobs', 'id'), src.jobs.map((x) => `${x.licenseId}\u0000${x.id}`));
    await check('libro de creditos', ws('credit_ledger', 'id'), src.creditLedger.map((x) => `${x.licenseId}\u0000${x.id}`));
    await check('assets', ws('media_assets', 'id'), src.assets.map((x) => `${x.licenseId}\u0000${x.id}`));
    await check('idempotencia', ws('idempotency_keys', 'key'), src.idempotency.map((x) => `${x.licenseId}\u0000${x.key}`));
    const lic = await this.pool.query('SELECT w.slug AS slug, \'\' AS k FROM license_state t JOIN workspaces w ON w.id = t.workspace_id');
    const gotLic = new Set((lic.rows as { slug: string }[]).map((x) => x.slug));
    const expLic = Object.keys(src.licenses);
    const missLic = expLic.filter((x) => !gotLic.has(x)).length;
    if (missLic) problems.push(`licencias: faltan ${missLic} de ${expLic.length}`);
    return problems;
  }

  // ---------- Escritura diferida ----------

  protected override persist(): void {
    if (!this.dirtySince) this.dirtySince = new Date().toISOString();
    this.dirty = true;
    this.schedule(this.debounceMs);
  }

  private schedule(ms: number): void {
    if (this.closed || this.timer || this.current) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drain();
    }, ms);
  }

  private async drain(): Promise<void> {
    if (this.current) return;
    this.current = (async () => {
      while (this.dirty) {
        this.dirty = false;
        try {
          await this.writeChanges();
          this.lastError = null;
          if (!this.dirty) this.dirtySince = null;
        } catch (err) {
          this.dirty = true;
          this.failures++;
          this.lastError = redactDbUrl((err as Error).message).slice(0, 300);
          this.onError?.(err as Error);
          break; // se reintenta tras retryMs sin bloquear el proceso
        }
      }
    })();
    try {
      await this.current;
    } finally {
      this.current = null;
      if (this.dirty && !this.closed) {
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.drain();
        }, this.retryMs);
        this.timer.unref?.();
      }
    }
  }

  /** Espera a que todo lo pendiente quede escrito. Lanza si PostgreSQL no responde. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.dirty = true;
    if (this.current) await this.current.catch(() => undefined);
    await this.drain();
    if (this.dirty) throw new Error(`No se pudo guardar en PostgreSQL: ${this.lastError || 'error desconocido'}`);
  }

  /** Vacia lo pendiente y deja de programar escrituras. */
  async close(): Promise<void> {
    try {
      await this.flush();
    } finally {
      this.closed = true;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    }
  }

  // ---------- Diferencias y escritura ----------

  private buildSnapshot(): Snapshot {
    const safe = this.sanitizeForPersistence();
    const s = emptySnapshot();
    for (const p of safe.projects) s.projects.set(`${p.licenseId}\u0000${p.id}`, JSON.stringify(p));
    for (const j of safe.jobs) s.jobs.set(`${j.licenseId}\u0000${j.id}`, JSON.stringify(j));
    for (const i of safe.idempotency) s.idempotency.set(`${i.licenseId}\u0000${i.key}`, JSON.stringify(i));
    for (const e of safe.creditLedger) s.ledger.set(`${e.licenseId}\u0000${e.id}`, JSON.stringify(e));
    for (const a of safe.assets) s.assets.set(`${a.licenseId}\u0000${a.id}`, JSON.stringify(a));
    for (const [id, l] of Object.entries(safe.licenses)) s.licenses.set(id, JSON.stringify(l));
    return s;
  }

  private async writeChanges(): Promise<void> {
    const safe = this.sanitizeForPersistence();
    const prev = this.snapshot;
    const next = emptySnapshot();

    const changedProjects: PersistedStudioProject[] = [];
    for (const p of safe.projects) {
      const k = `${p.licenseId}\u0000${p.id}`;
      const js = JSON.stringify(p);
      next.projects.set(k, js);
      if (prev.projects.get(k) !== js) changedProjects.push(p);
    }
    const deletedProjects: Array<{ licenseId: string; id: string }> = [];
    for (const k of prev.projects.keys()) {
      if (!next.projects.has(k)) {
        const [licenseId, id] = k.split('\u0000');
        deletedProjects.push({ licenseId, id });
      }
    }

    const changedJobs: Array<{ job: GatewayJob; prevStatus: string | null }> = [];
    for (const j of safe.jobs) {
      const k = `${j.licenseId}\u0000${j.id}`;
      const js = JSON.stringify(j);
      next.jobs.set(k, js);
      const before = prev.jobs.get(k);
      if (before !== js) {
        let prevStatus: string | null = null;
        if (before) {
          try {
            prevStatus = (JSON.parse(before) as GatewayJob).status;
          } catch {
            prevStatus = null;
          }
        }
        changedJobs.push({ job: j, prevStatus });
      }
    }

    const newIdem: IdempotencyRecord[] = [];
    for (const i of safe.idempotency) {
      const k = `${i.licenseId}\u0000${i.key}`;
      const js = JSON.stringify(i);
      next.idempotency.set(k, js);
      if (prev.idempotency.get(k) !== js) newIdem.push(i);
    }

    const newLedger: CreditLedgerEntry[] = [];
    for (const e of safe.creditLedger) {
      const k = `${e.licenseId}\u0000${e.id}`;
      next.ledger.set(k, JSON.stringify(e));
      if (!prev.ledger.has(k)) newLedger.push(e);
    }

    const changedAssets: PersistedMediaAsset[] = [];
    for (const a of safe.assets) {
      const k = `${a.licenseId}\u0000${a.id}`;
      const js = JSON.stringify(a);
      next.assets.set(k, js);
      if (prev.assets.get(k) !== js) changedAssets.push(a);
    }

    const changedLicenses: Array<[string, PersistedLicenseState]> = [];
    for (const [id, l] of Object.entries(safe.licenses)) {
      const js = JSON.stringify(l);
      next.licenses.set(id, js);
      if (prev.licenses.get(id) !== js) changedLicenses.push([id, l]);
    }

    const anything =
      changedProjects.length || deletedProjects.length || changedJobs.length || newIdem.length ||
      newLedger.length || changedAssets.length || changedLicenses.length;
    if (!anything) {
      this.snapshot = next;
      return;
    }

    const slugs = new Set<string>();
    for (const x of changedProjects) slugs.add(x.licenseId);
    for (const x of deletedProjects) slugs.add(x.licenseId);
    for (const x of changedJobs) slugs.add(x.job.licenseId);
    for (const x of newIdem) slugs.add(x.licenseId);
    for (const x of newLedger) slugs.add(x.licenseId);
    for (const x of changedAssets) slugs.add(x.licenseId);
    for (const [id] of changedLicenses) slugs.add(id);
    const ws = new Map<string, string>();
    for (const slug of slugs) ws.set(slug, (await this.registry.resolve(slug)).id);

    await withTransaction(this.pool, async (c) => {
      for (const p of changedProjects) {
        const existed = prev.projects.has(`${p.licenseId}\u0000${p.id}`);
        await c.query(
          `INSERT INTO studio_projects (workspace_id, id, title, data, created_at, updated_at)
           VALUES ($1,$2,$3,$4::jsonb,$5,$6)
           ON CONFLICT (workspace_id, id) DO UPDATE SET title=EXCLUDED.title, data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`,
          [ws.get(p.licenseId), p.id, p.title, JSON.stringify(p), toDate(p.createdAt), toDate(p.updatedAt)]
        );
        await appendEventTx(c, {
          workspaceId: ws.get(p.licenseId)!,
          type: existed ? 'project.updated' : 'project.created',
          subjectType: 'project',
          subjectId: p.id,
          payload: { title: p.title, sceneCount: p.sceneCount, totalDurationSec: p.totalDurationSec, aspectRatio: p.aspectRatio },
        });
      }
      for (const d of deletedProjects) {
        const del = await c.query('DELETE FROM studio_projects WHERE workspace_id=$1 AND id=$2', [ws.get(d.licenseId), d.id]);
        if ((del.rowCount ?? 0) > 0) {
          await appendEventTx(c, {
            workspaceId: ws.get(d.licenseId)!,
            type: 'project.deleted',
            subjectType: 'project',
            subjectId: d.id,
          });
        }
      }
      for (const { job: j, prevStatus } of changedJobs) {
        await c.query(
          `INSERT INTO gateway_jobs (workspace_id, id, engine, kind, provider, status, progress, data, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
           ON CONFLICT (workspace_id, id) DO UPDATE SET status=EXCLUDED.status, progress=EXCLUDED.progress,
             data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`,
          [
            ws.get(j.licenseId), j.id, j.engine, j.kind, j.provider, j.status, j.progress || 0,
            JSON.stringify(j), toDate(j.createdAt), toDate(j.updatedAt),
          ]
        );
        // Un job nuevo emite job.created y, si ya avanzo dentro de la ventana de escritura diferida,
        // tambien su estado actual (asi la linea de tiempo no pierde "completed" o "failed").
        const transitions: Array<[string, string | null]> = [];
        if (prevStatus === null) {
          transitions.push(['job.created', null]);
          if (j.status !== 'queued') transitions.push([`job.${j.status}`, 'queued']);
        } else if (prevStatus !== j.status) {
          transitions.push([`job.${j.status}`, prevStatus]);
        }
        for (const [type, from] of transitions) {
          await appendEventTx(c, {
            workspaceId: ws.get(j.licenseId)!,
            type,
            subjectType: 'job',
            subjectId: j.id,
            payload: {
              engine: j.engine, kind: j.kind, provider: j.provider, status: j.status,
              previousStatus: from, progress: j.progress, creditCost: j.creditCost, error: j.error,
            },
          });
        }
      }
      for (const i of newIdem) {
        await c.query(
          `INSERT INTO idempotency_keys (workspace_id, key, job_id, created_at) VALUES ($1,$2,$3,$4)
           ON CONFLICT (workspace_id, key) DO UPDATE SET job_id=EXCLUDED.job_id`,
          [ws.get(i.licenseId), i.key, i.jobId, toDate(i.createdAt)]
        );
      }
      for (const e of newLedger) {
        const ins = await c.query(
          `INSERT INTO credit_ledger (workspace_id, id, engine, delta, reason, job_id, project_id, estimated_cost_usd, ts)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (workspace_id, id) DO NOTHING`,
          [
            ws.get(e.licenseId), e.id, e.engine, e.delta, e.reason, e.jobId ?? null, e.projectId ?? null,
            e.estimatedCostUsd ?? null, toDate(e.timestamp),
          ]
        );
        if ((ins.rowCount ?? 0) > 0) {
          await appendEventTx(c, {
            workspaceId: ws.get(e.licenseId)!,
            type: e.delta < 0 ? 'credits.charged' : 'credits.refunded',
            subjectType: e.jobId ? 'job' : 'ledger',
            subjectId: e.jobId || e.id,
            payload: { engine: e.engine, delta: e.delta, reason: e.reason, projectId: e.projectId },
          });
        }
      }
      for (const a of changedAssets) {
        await c.query(
          `INSERT INTO media_assets (workspace_id, id, kind, data, created_at) VALUES ($1,$2,$3,$4::jsonb,$5)
           ON CONFLICT (workspace_id, id) DO UPDATE SET kind=EXCLUDED.kind, data=EXCLUDED.data`,
          [ws.get(a.licenseId), a.id, a.kind, JSON.stringify(a), toDate(a.createdAt)]
        );
      }
      for (const [licenseId, l] of changedLicenses) {
        await c.query(
          `INSERT INTO license_state (workspace_id, data, updated_at) VALUES ($1,$2::jsonb, now())
           ON CONFLICT (workspace_id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()`,
          [ws.get(licenseId), JSON.stringify(l)]
        );
      }
    });

    this.snapshot = next;
    this.flushes++;
    this.lastFlushAt = new Date().toISOString();
  }
}
