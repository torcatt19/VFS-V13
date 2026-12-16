import crypto from 'node:crypto';
import { appendEventTx } from './event-log.js';
import { EVENT_TYPES, SYSTEM_WORKSPACE_SLUG } from './event-types.js';
import type { DbPool } from './pool.js';
import { ensureWorkspace } from './workspaces.js';

export interface AdminAuditInput {
  type: string;
  subjectType?: string;
  subjectId?: string;
  /** Datos de la accion (nunca claves ni tokens; ademas se redactan al guardar). */
  payload?: Record<string, unknown>;
}

/**
 * Auditoria de acciones administrativas y de seguridad, en el workspace de sistema `sys:system`.
 *  - `admin()`  : se AWAITA antes de aplicar la accion; si no se puede registrar, la accion NO se aplica (503).
 *  - `denied()` : mejor esfuerzo y con limite de frecuencia (no bloquea ni amplifica un ataque).
 */
export class AuditLog {
  private systemWs: string | null = null;
  private readonly lastDenied = new Map<string, number>();
  private suppressed = 0;

  constructor(
    private readonly pool: DbPool,
    private readonly throttleMs = 10_000,
    private readonly onError?: (err: Error) => void
  ) {}

  private async ws(): Promise<string> {
    if (!this.systemWs) this.systemWs = (await ensureWorkspace(this.pool, SYSTEM_WORKSPACE_SLUG, 'Sistema')).id;
    return this.systemWs;
  }

  async admin(input: AdminAuditInput): Promise<void> {
    await appendEventTx(this.pool, {
      workspaceId: await this.ws(),
      type: input.type,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      actor: 'admin',
      payload: input.payload,
    });
  }

  /** `kind`: licencia | admin. Solo se guarda un resumen: ruta, metodo y huella corta de la IP. Nunca el token. */
  denied(kind: 'license' | 'admin', req: { method: string; url: string; ip?: string }): void {
    const now = Date.now();
    const last = this.lastDenied.get(kind) || 0;
    if (now - last < this.throttleMs) {
      this.suppressed++;
      return;
    }
    this.lastDenied.set(kind, now);
    const suppressedSincePrev = this.suppressed;
    this.suppressed = 0;
    const path = String(req.url || '').split('?')[0].slice(0, 120); // sin query string (puede llevar datos)
    const ipHash = crypto.createHash('sha256').update(String(req.ip || '')).digest('hex').slice(0, 12);
    void (async () => {
      try {
        await appendEventTx(this.pool, {
          workspaceId: await this.ws(),
          type: EVENT_TYPES.securityDenied,
          subjectType: 'auth',
          subjectId: kind,
          actor: 'anonymous',
          payload: { method: req.method, path, ipHash, suppressedSincePrevious: suppressedSincePrev },
        });
      } catch (err) {
        this.onError?.(err as Error);
      }
    })();
  }
}
