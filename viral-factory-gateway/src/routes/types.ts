import type { FastifyReply, FastifyRequest } from 'fastify';
import type { EngineId, GatewayConfig } from '../core/config.js';
import type { AuthManager, CreditChargeMeta, InternalLicenseRecord } from '../core/auth.js';
import type { KeyPoolManager } from '../core/key-pool.js';
import type { TtlCache } from '../core/cache.js';
import type { JobStore } from '../core/job-store.js';
import type { PersistentStateStore } from '../core/state-store.js';
import type { AiRouterEngine } from '../engines/ai/router.js';
import type { IngestEngine } from '../engines/ingest/engine.js';
import type { MediaSearchEngine } from '../engines/media/router.js';
import type { RenderEngine } from '../engines/render/router.js';
import type { ToolRunner } from '../engines/tools/runner.js';
import type { DurableServices } from '../core/db/index.js';
import type { AuditLog } from '../core/db/audit.js';

export interface GatewayContext {
  config: GatewayConfig;
  stateStore: PersistentStateStore;
  auth: AuthManager;
  keyPool: KeyPoolManager;
  cache: TtlCache<unknown>;
  jobStore: JobStore;
  aiEngine: AiRouterEngine;
  ingestEngine: IngestEngine;
  mediaEngine: MediaSearchEngine;
  renderEngine: RenderEngine;
  /** Herramientas y skills (registro + ejecución controlada). */
  toolRunner: ToolRunner;
  /** Presente solo si hay DATABASE_URL: PostgreSQL, event log y cola durable. */
  durable?: DurableServices;
  /** Auditoria admin/seguridad (solo con PostgreSQL). */
  audit?: AuditLog;
}

export interface RouteDeps {
  ctx: GatewayContext;
  requireLicense: (
    req: FastifyRequest,
    reply: FastifyReply,
    engine?: EngineId,
    creditCost?: number,
    chargeReason?: string,
    chargeMeta?: CreditChargeMeta
  ) => InternalLicenseRecord | null;
  requireAdmin: (req: FastifyRequest, reply: FastifyReply) => boolean;
  readIdempotencyKey: (req: FastifyRequest, bodyKey?: string) => string | undefined;
}
