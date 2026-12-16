import { redactSecrets } from '../security.js';
import type { DbClient, DbPool } from './pool.js';
import { withTransaction } from './pool.js';
import { appendEventTx } from './event-log.js';

export type QueueJobStatus = 'queued' | 'running' | 'succeeded' | 'dead' | 'cancelled';

export interface QueueJob {
  id: string;
  workspaceId: string;
  queue: string;
  type: string;
  payload: Record<string, unknown>;
  status: QueueJobStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  lockedBy: string | null;
  lockedUntil: string | null;
  idempotencyKey: string | null;
  result: unknown;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface EnqueueOptions {
  workspaceId: string;
  type: string;
  payload?: Record<string, unknown>;
  queue?: string;
  priority?: number;
  maxAttempts?: number;
  delayMs?: number;
  idempotencyKey?: string;
  actor?: string;
  correlationId?: string;
}

export interface ClaimOptions {
  workerId: string;
  queue?: string;
  types?: string[];
  limit?: number;
  leaseMs?: number;
}

export type FailOutcome = 'retry' | 'dead' | 'lost';

export interface WorkQueueOptions {
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

/** Error que no debe reintentarse: el trabajo pasa directamente a `dead`. */
export class NonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableError';
  }
}

function iso(v: unknown): string | null {
  return v instanceof Date ? v.toISOString() : null;
}

export function rowToQueueJob(r: Record<string, unknown>): QueueJob {
  return {
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    queue: String(r.queue),
    type: String(r.type),
    payload: (r.payload as Record<string, unknown>) || {},
    status: r.status as QueueJobStatus,
    priority: Number(r.priority),
    attempts: Number(r.attempts),
    maxAttempts: Number(r.max_attempts),
    runAt: iso(r.run_at) as string,
    lockedBy: (r.locked_by as string | null) ?? null,
    lockedUntil: iso(r.locked_until),
    idempotencyKey: (r.idempotency_key as string | null) ?? null,
    result: r.result ?? null,
    lastError: (r.last_error as string | null) ?? null,
    createdAt: iso(r.created_at) as string,
    updatedAt: iso(r.updated_at) as string,
    finishedAt: iso(r.finished_at),
  };
}

function evt(job: QueueJob, type: string, extra: Record<string, unknown> = {}) {
  return {
    workspaceId: job.workspaceId,
    type,
    subjectType: 'queue_job',
    subjectId: job.id,
    payload: { queue: job.queue, jobType: job.type, attempts: job.attempts, ...extra },
  };
}

/**
 * Cola durable sobre PostgreSQL. Cada transicion de estado y su evento se escriben en la misma transaccion.
 * Garantia: entrega "al menos una vez". Los manejadores deben ser idempotentes.
 */
export class WorkQueue {
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;

  constructor(
    private readonly pool: DbPool,
    opts: WorkQueueOptions = {}
  ) {
    this.baseBackoffMs = opts.baseBackoffMs ?? 2000;
    this.maxBackoffMs = opts.maxBackoffMs ?? 15 * 60 * 1000;
  }

  async enqueue(o: EnqueueOptions): Promise<{ job: QueueJob; created: boolean }> {
    const type = String(o.type || '').trim();
    if (!type) throw new Error('El trabajo necesita un tipo.');
    const key = o.idempotencyKey?.trim() || null;
    return withTransaction(this.pool, async (c) => {
      const ins = await c.query(
        `INSERT INTO work_queue (workspace_id, queue, type, payload, priority, max_attempts, run_at, idempotency_key)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6, now() + ($7::double precision * interval '1 millisecond'), $8)
         ON CONFLICT (workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING *`,
        [
          o.workspaceId,
          o.queue || 'default',
          type,
          JSON.stringify(o.payload || {}),
          Math.trunc(o.priority ?? 0),
          Math.max(1, Math.trunc(o.maxAttempts ?? 5)),
          Math.max(0, o.delayMs ?? 0),
          key,
        ]
      );
      if (ins.rows.length > 0) {
        const job = rowToQueueJob(ins.rows[0]);
        await appendEventTx(c, {
          ...evt(job, 'queue.enqueued'),
          actor: o.actor,
          correlationId: o.correlationId,
        });
        return { job, created: true };
      }
      const ex = await c.query('SELECT * FROM work_queue WHERE workspace_id = $1 AND idempotency_key = $2', [
        o.workspaceId,
        key,
      ]);
      return { job: rowToQueueJob(ex.rows[0]), created: false };
    });
  }

  async claim(o: ClaimOptions): Promise<QueueJob[]> {
    const limit = Math.max(1, Math.min(100, Math.trunc(o.limit ?? 1)));
    const leaseMs = Math.max(1000, Math.trunc(o.leaseMs ?? 60_000));
    return withTransaction(this.pool, async (c) => {
      const params: unknown[] = [o.queue || 'default', limit, o.workerId, leaseMs];
      let typeFilter = '';
      if (o.types && o.types.length > 0) {
        params.push(o.types);
        typeFilter = `AND type = ANY($${params.length}::text[])`;
      }
      const r = await c.query(
        `WITH next AS (
           SELECT id FROM work_queue
            WHERE queue = $1 AND status = 'queued' AND run_at <= now() ${typeFilter}
            ORDER BY priority DESC, run_at ASC, created_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT $2)
         UPDATE work_queue q
            SET status = 'running', attempts = q.attempts + 1, locked_by = $3,
                locked_until = now() + ($4::double precision * interval '1 millisecond'),
                updated_at = now()
           FROM next WHERE q.id = next.id
         RETURNING q.*`,
        params
      );
      const jobs = r.rows.map(rowToQueueJob);
      for (const j of jobs) await appendEventTx(c, evt(j, 'queue.claimed', { workerId: o.workerId }));
      return jobs;
    });
  }

  /** Extiende el lease. Devuelve false si el worker ya no es el propietario (trabajo recuperado por otro). */
  async heartbeat(jobId: string, workerId: string, attempt: number, leaseMs = 60_000): Promise<boolean> {
    const r = await this.pool.query(
      `UPDATE work_queue SET locked_until = now() + ($4::double precision * interval '1 millisecond'), updated_at = now()
        WHERE id = $1 AND status = 'running' AND locked_by = $2 AND attempts = $3`,
      [jobId, workerId, attempt, Math.max(1000, leaseMs)]
    );
    return (r.rowCount ?? 0) > 0;
  }

  async complete(jobId: string, workerId: string, attempt: number, result?: unknown): Promise<boolean> {
    return withTransaction(this.pool, async (c) => {
      const r = await c.query(
        `UPDATE work_queue SET status='succeeded', result=$4::jsonb, locked_by=NULL, locked_until=NULL,
                last_error=NULL, finished_at=now(), updated_at=now()
          WHERE id=$1 AND status='running' AND locked_by=$2 AND attempts=$3
          RETURNING *`,
        [jobId, workerId, attempt, JSON.stringify(result ?? null)]
      );
      if (r.rows.length === 0) return false;
      await appendEventTx(c, evt(rowToQueueJob(r.rows[0]), 'queue.completed'));
      return true;
    });
  }

  private backoffFor(attempts: number): number {
    return Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** Math.max(0, attempts - 1));
  }

  async fail(
    jobId: string,
    workerId: string,
    attempt: number,
    error: unknown,
    opts: { retryable?: boolean } = {}
  ): Promise<FailOutcome> {
    const message = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 2000);
    const retryable = opts.retryable !== false;
    return withTransaction(this.pool, async (c) => {
      const cur = await c.query(
        `SELECT * FROM work_queue WHERE id=$1 AND status='running' AND locked_by=$2 AND attempts=$3 FOR UPDATE`,
        [jobId, workerId, attempt]
      );
      if (cur.rows.length === 0) return 'lost' as const;
      const row = rowToQueueJob(cur.rows[0]);
      if (!retryable || row.attempts >= row.maxAttempts) {
        const d = await c.query(
          `UPDATE work_queue SET status='dead', last_error=$2, locked_by=NULL, locked_until=NULL,
                  finished_at=now(), updated_at=now() WHERE id=$1 RETURNING *`,
          [jobId, message]
        );
        await appendEventTx(c, evt(rowToQueueJob(d.rows[0]), 'queue.dead', { error: message }));
        return 'dead' as const;
      }
      const delay = this.backoffFor(row.attempts);
      const u = await c.query(
        `UPDATE work_queue SET status='queued', last_error=$2, locked_by=NULL, locked_until=NULL,
                run_at = now() + ($3::double precision * interval '1 millisecond'), updated_at=now()
          WHERE id=$1 RETURNING *`,
        [jobId, message, delay]
      );
      await appendEventTx(c, evt(rowToQueueJob(u.rows[0]), 'queue.retry_scheduled', { error: message, delayMs: delay }));
      return 'retry' as const;
    });
  }

  private async recoverWhere(c: DbClient, condition: string, params: unknown[], reason: string): Promise<QueueJob[]> {
    const r = await c.query(
      `UPDATE work_queue
          SET status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
              last_error = $${params.length + 1},
              locked_by = NULL, locked_until = NULL, run_at = now(), updated_at = now(),
              finished_at = CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END
        WHERE status = 'running' AND ${condition}
        RETURNING *`,
      [...params, reason]
    );
    const jobs = r.rows.map(rowToQueueJob);
    for (const j of jobs) {
      await appendEventTx(c, evt(j, j.status === 'dead' ? 'queue.dead' : 'queue.recovered', { reason }));
    }
    return jobs;
  }

  /** Devuelve a la cola los trabajos `running` cuyo lease vencio (worker caido o proceso reiniciado). */
  async recoverExpired(): Promise<QueueJob[]> {
    return withTransaction(this.pool, (c) => this.recoverWhere(c, 'locked_until < now()', [], 'lease_expired'));
  }

  /**
   * Solo para despliegues de UN proceso: al arrancar, todo `running` es huerfano por definicion.
   * No usar si hay varios procesos consumiendo la misma cola.
   */
  async recoverAllRunning(): Promise<QueueJob[]> {
    return withTransaction(this.pool, (c) => this.recoverWhere(c, 'TRUE', [], 'process_restarted'));
  }

  async cancel(workspaceId: string, jobId: string): Promise<boolean> {
    return withTransaction(this.pool, async (c) => {
      const r = await c.query(
        `UPDATE work_queue SET status='cancelled', finished_at=now(), updated_at=now()
          WHERE id=$1 AND workspace_id=$2 AND status='queued' RETURNING *`,
        [jobId, workspaceId]
      );
      if (r.rows.length === 0) return false;
      await appendEventTx(c, evt(rowToQueueJob(r.rows[0]), 'queue.cancelled'));
      return true;
    });
  }

  async get(workspaceId: string, jobId: string): Promise<QueueJob | null> {
    const r = await this.pool.query('SELECT * FROM work_queue WHERE id=$1 AND workspace_id=$2', [jobId, workspaceId]);
    return r.rows[0] ? rowToQueueJob(r.rows[0]) : null;
  }

  async stats(workspaceId?: string): Promise<Record<string, number>> {
    const r = workspaceId
      ? await this.pool.query('SELECT status, count(*)::int AS n FROM work_queue WHERE workspace_id=$1 GROUP BY status', [workspaceId])
      : await this.pool.query('SELECT status, count(*)::int AS n FROM work_queue GROUP BY status');
    const out: Record<string, number> = { queued: 0, running: 0, succeeded: 0, dead: 0, cancelled: 0 };
    for (const row of r.rows) out[row.status as string] = row.n as number;
    return out;
  }
}
