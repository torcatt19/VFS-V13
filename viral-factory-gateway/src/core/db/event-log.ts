import { redactSecrets } from '../security.js';
import type { DbPool, Queryable } from './pool.js';

export interface NewEvent {
  workspaceId: string;
  type: string;
  subjectType?: string;
  subjectId?: string;
  actor?: string;
  correlationId?: string;
  payload?: Record<string, unknown>;
}

export interface StoredEvent {
  id: number;
  workspaceId: string;
  ts: string;
  type: string;
  subjectType: string | null;
  subjectId: string | null;
  actor: string;
  correlationId: string | null;
  payload: Record<string, unknown>;
}

export interface ListEventsOptions {
  workspaceId: string;
  /** Cursor: devuelve eventos con id estrictamente mayor. */
  after?: number;
  limit?: number;
  type?: string;
  subjectType?: string;
  subjectId?: string;
}

const MAX_PAYLOAD_BYTES = 32 * 1024;

/** Redacta secretos en cualquier cadena del payload y limita su tamano. */
export function sanitizePayload(payload: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!payload) return {};
  let text = redactSecrets(JSON.stringify(payload));
  if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) {
    return { truncated: true, note: 'payload demasiado grande; omitido' };
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    text = JSON.stringify({ unparsable: true });
    return JSON.parse(text) as Record<string, unknown>;
  }
}

export function eventRowToStored(r: Record<string, unknown>): StoredEvent {
  return {
    id: Number(r.id),
    workspaceId: String(r.workspace_id),
    ts: (r.ts as Date).toISOString(),
    type: String(r.type),
    subjectType: (r.subject_type as string | null) ?? null,
    subjectId: (r.subject_id as string | null) ?? null,
    actor: String(r.actor),
    correlationId: (r.correlation_id as string | null) ?? null,
    payload: (r.payload as Record<string, unknown>) || {},
  };
}

const INSERT_SQL = `INSERT INTO event_log (workspace_id, type, subject_type, subject_id, actor, correlation_id, payload)
  VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *`;

/** Anade un evento usando la conexion o transaccion indicada (para escribirlo junto al cambio que lo origina). */
export async function appendEventTx(db: Queryable, ev: NewEvent): Promise<StoredEvent> {
  const r = await db.query(INSERT_SQL, [
    ev.workspaceId,
    ev.type,
    ev.subjectType ?? null,
    ev.subjectId ?? null,
    ev.actor || 'system',
    ev.correlationId ?? null,
    JSON.stringify(sanitizePayload(ev.payload)),
  ]);
  return eventRowToStored(r.rows[0]);
}

/** Registro de eventos de solo anadir. Base de la linea de tiempo, la auditoria y el Command Center. */
export class EventLog {
  constructor(private readonly pool: DbPool) {}

  append(ev: NewEvent): Promise<StoredEvent> {
    return appendEventTx(this.pool, ev);
  }

  async list(opts: ListEventsOptions): Promise<StoredEvent[]> {
    const limit = Math.max(1, Math.min(500, Math.trunc(opts.limit || 100)));
    const params: unknown[] = [opts.workspaceId, Math.max(0, Math.trunc(opts.after || 0))];
    let where = 'workspace_id = $1 AND id > $2';
    if (opts.type) {
      params.push(opts.type);
      where += ` AND type = $${params.length}`;
    }
    if (opts.subjectType) {
      params.push(opts.subjectType);
      where += ` AND subject_type = $${params.length}`;
    }
    if (opts.subjectId) {
      params.push(opts.subjectId);
      where += ` AND subject_id = $${params.length}`;
    }
    params.push(limit);
    const r = await this.pool.query(
      `SELECT * FROM event_log WHERE ${where} ORDER BY id ASC LIMIT $${params.length}`,
      params
    );
    return r.rows.map(eventRowToStored);
  }
}
