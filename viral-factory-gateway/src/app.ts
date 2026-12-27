import crypto from 'node:crypto';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadGatewayConfig, type EngineId, type GatewayConfig } from './core/config.js';
import { AuthManager, type CreditChargeMeta, type InternalLicenseRecord } from './core/auth.js';
import { KeyPoolManager } from './core/key-pool.js';
import { TtlCache } from './core/cache.js';
import { JobStore } from './core/job-store.js';
import { PersistentStateStore } from './core/state-store.js';
import { openDurable, redactDbUrl, type DurableServices } from './core/db/index.js';
import { isAllowedOrigin } from './core/security.js';
import { AiRouterEngine } from './engines/ai/router.js';
import { IngestEngine } from './engines/ingest/engine.js';
import { MediaSearchEngine } from './engines/media/router.js';
import { RenderEngine } from './engines/render/router.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerEngineRoutes } from './routes/engines.js';
import { registerEventRoutes } from './routes/events.js';
import { AuditLog } from './core/db/audit.js';
import { registerIngestRoutes } from './routes/ingest.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerRenderRoutes } from './routes/render.js';
import { registerGenerativeRoutes } from './routes/generative.js';
import { registerDirectorRoutes } from './routes/director.js';
import { registerToolRoutes } from './routes/tools.js';
import { registerRadarRoutes } from './routes/radar.js';
import { registerAgentRoutes } from './routes/agents.js';
import { ToolRunner } from './engines/tools/runner.js';
import type { GatewayContext, RouteDeps } from './routes/types.js';

export type { GatewayContext };

export interface BuildGatewayOptions {
  stateFilePath?: string | null;
  /**
   * Cadena de conexion de PostgreSQL. Si no se indica, se usa DATABASE_URL (salvo NODE_ENV=test).
   * `null` fuerza el modo JSON/memoria aunque exista DATABASE_URL.
   */
  databaseUrl?: string | null;
}

function readIdempotencyKey(req: FastifyRequest, bodyKey?: string): string | undefined {
  const hdr = req.headers['idempotency-key'];
  const raw = Array.isArray(hdr) ? hdr[0] : hdr || bodyKey;
  const clean = String(raw || '').trim();
  return clean.length >= 4 && clean.length <= 128 ? clean : undefined;
}

export async function buildGatewayApp(
  customConfig?: GatewayConfig,
  options?: BuildGatewayOptions
): Promise<{ app: FastifyInstance; ctx: GatewayContext }> {
  const config = customConfig || loadGatewayConfig();
  const resolvedStatePath =
    options?.stateFilePath !== undefined
      ? options.stateFilePath
      : config.nodeEnv === 'test'
        ? null
        : process.env.VF_STATE_FILE || path.resolve(process.cwd(), 'data', 'gateway-state.json');

  const databaseUrl =
    options?.databaseUrl !== undefined
      ? options.databaseUrl
      : config.nodeEnv === 'test'
        ? null
        : (process.env.DATABASE_URL || '').trim() || null;

  // Con DATABASE_URL: PostgreSQL (importa una sola vez el JSON previo, sin modificarlo).
  // Sin DATABASE_URL: modo JSON/memoria exactamente como antes.
  // Si DATABASE_URL esta definida pero la base no responde, se ABORTA: degradar a JSON en silencio
  // partiria los datos entre dos almacenes.
  let durable: DurableServices | undefined;
  if (databaseUrl) {
    try {
      durable = await openDurable({ connectionString: databaseUrl, importJsonPath: resolvedStatePath });
    } catch (err) {
      throw new Error(
        `${redactDbUrl((err as Error).message)} Revisa PostgreSQL o quita DATABASE_URL del .env para usar el modo JSON.`
      );
    }
  }
  const stateStore: PersistentStateStore = durable ? durable.stateStore : new PersistentStateStore(resolvedStatePath);
  const keyPool = new KeyPoolManager(config.providerKeys);
  const cache = new TtlCache<unknown>(800);
  const auth = new AuthManager(config, stateStore);
  const jobStore = new JobStore(stateStore, (interruptedJob) => {
    if (interruptedJob.creditCost && interruptedJob.creditCost > 0) {
      auth.refundCredits(interruptedJob.licenseId, 'render', interruptedJob.creditCost, {
        reason: 'ffmpeg_interrupted_on_restart',
        jobId: interruptedJob.id,
      });
    }
  });

  const aiEngine = new AiRouterEngine(config, keyPool);
  const ingestEngine = new IngestEngine(config, cache, aiEngine);
  const mediaEngine = new MediaSearchEngine(config, keyPool, cache);
  const renderEngine = new RenderEngine(
    config,
    keyPool,
    jobStore,
    stateStore,
    (failedJob, reason) => {
      if (failedJob.creditCost && failedJob.creditCost > 0) {
        auth.refundCredits(failedJob.licenseId, 'render', failedJob.creditCost, {
          reason,
          jobId: failedJob.id,
        });
      }
    },
    mediaEngine
  );

  const toolRunner = new ToolRunner({
    jobStore, stateStore, ffmpegBin: config.ffmpegBin, media: mediaEngine,
    render: renderEngine as unknown as ConstructorParameters<typeof ToolRunner>[0]['render'],
    getHfToken: () => keyPool.identity('huggingface'),
  });

  const ctx: GatewayContext = {
    config,
    stateStore,
    auth,
    keyPool,
    cache,
    jobStore,
    aiEngine,
    ingestEngine,
    mediaEngine,
    renderEngine,
    toolRunner,
    durable,
    audit: durable ? new AuditLog(durable.pool) : undefined,
  };

  const app = Fastify({
    logger: config.nodeEnv === 'test' ? false : { level: 'info' },
    bodyLimit: 28 * 1024 * 1024,
  });

  if (durable) {
    const store = durable.stateStore;
    const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

    // SEMANTICA DE LOS 503 `persistence_unavailable` (documentada en ARCHITECTURE.md y cubierta por test/db/persistence-503.test.ts):
    //   outcome "not_applied"   (hook 1) -> la operacion NO se ejecuto ni se aplico en memoria. Reintentar es seguro.
    //   outcome "indeterminate" (hook 2) -> la operacion SI se aplico en memoria pero PostgreSQL no la confirmo. Se reintenta
    //        en segundo plano: puede quedar guardada despues (o perderse si el proceso se detiene antes). El cliente NO recibio
    //        un "ok", asi que nunca cree que esta guardada; debe COMPROBAR el estado antes de repetirla. Repetirla sin mas es
    //        seguro solo si es idempotente (proyecto con `id` propio, `Idempotency-Key` en render). Un POST /v1/projects SIN `id`
    //        genera un id nuevo en cada intento y puede duplicar el proyecto.
    //   Ninguno de los dos devuelve nunca un exito que la base no respalde.

    // 1) Fail-closed: si PostgreSQL esta rechazando escrituras, no se aceptan NUEVAS operaciones que
    //    modifiquen datos (evita acumular en memoria cambios que el sistema no puede garantizar).
    app.addHook('onRequest', async (req, reply) => {
      if (SAFE_METHODS.has(req.method) || !store.isDegraded()) return;
      return reply.code(503).header('retry-after', '5').header('x-vf-outcome', 'not_applied').send({
        error: 'persistence_unavailable',
        outcome: 'not_applied',
        message:
          'La base de datos no esta aceptando escrituras. La operacion NO se ha realizado ni guardado. Reintenta en unos segundos.',
      });
    });

    // 2) Barrera de confirmacion: una operacion que modifica datos no responde "ok" hasta que PostgreSQL
    //    haya CONFIRMADO lo escrito. Si no se confirma, la respuesta se sustituye por 503: el cliente nunca
    //    recibe un exito que la base no respalda.
    // 3) Lecturas: si hay cambios aun sin confirmar, se avisa con la cabecera x-vf-persistence-pending.
    app.addHook('onSend', async (req, reply, payload) => {
      if (SAFE_METHODS.has(req.method)) {
        if (store.hasPendingWrites()) reply.header('x-vf-persistence-pending', '1');
        return payload;
      }
      // La respuesta del hook 1 (not_applied) tambien pasa por onSend: no se vuelve a confirmar ni se sobrescribe, porque
      // esa operacion no se aplico y su mensaje ("NO se ha realizado") es el veraz.
      if (reply.getHeader('x-vf-outcome') === 'not_applied') return payload;
      try {
        await store.confirm();
        return payload;
      } catch {
        reply.code(503);
        reply.header('content-type', 'application/json; charset=utf-8');
        reply.header('retry-after', '5');
        reply.header('x-vf-outcome', 'indeterminate');
        reply.removeHeader('content-length');
        return JSON.stringify({
          error: 'persistence_unavailable',
          outcome: 'indeterminate',
          message:
            'No se pudo confirmar el guardado en PostgreSQL. No des esta operacion por guardada: comprueba el estado antes de reintentar.',
        });
      }
    });

    // app.close() vacia lo pendiente y cierra el pool.
    app.addHook('onClose', async () => {
      await durable!.close();
    });
  }

  // Preserve exact raw JSON bytes for HMAC webhook signature verification
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const rawStr = typeof body === 'string' ? body : body.toString('utf8');
    (req as FastifyRequest & { rawBodyString?: string }).rawBodyString = rawStr;
    if (!rawStr.trim()) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(rawStr));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  const rawMaxUploadMb = Number(process.env.VF_MAX_UPLOAD_MB || 150);
  const maxUploadMb = Number.isFinite(rawMaxUploadMb) ? Math.max(25, Math.min(500, rawMaxUploadMb)) : 150;
  await app.register(multipart, {
    limits: {
      fileSize: Math.round(maxUploadMb * 1024 * 1024),
      files: 1,
    },
  });

  const isLocalGateway =
    config.nodeEnv !== 'production' ||
    !config.publicGatewayUrl ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(config.publicGatewayUrl) ||
    /^https?:\/\/[^/]*(tudominio\.com|example\.com)(:\d+)?$/i.test(config.publicGatewayUrl);

  await app.register(cors, {
    credentials: false,
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'x-admin-key', 'x-vf-signature'],
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    origin: (origin, cb) => {
      const ok = isAllowedOrigin(
        origin,
        config.allowedExtensionIds,
        config.allowedExtraOrigins,
        isLocalGateway
      );
      if (ok) {
        cb(null, true);
      } else {
        cb(new Error('Origen CORS no autorizado por Viral Factory Gateway.'), false);
      }
    },
  });

  await app.register(rateLimit, {
    max: config.rateLimitMaxPerMin,
    timeWindow: '1 minute',
    keyGenerator: (req) => {
      const authHeader = req.headers.authorization;
      if (authHeader) {
        return crypto.createHash('sha256').update(authHeader).digest('hex').slice(0, 16);
      }
      return req.ip;
    },
  });

  const requireLicense = (
    req: FastifyRequest,
    reply: FastifyReply,
    engine?: EngineId,
    creditCost = 0,
    chargeReason?: string,
    chargeMeta?: CreditChargeMeta
  ): InternalLicenseRecord | null => {
    const rec = auth.authenticateBearer(req.headers.authorization);
    if (!rec) {
      ctx.audit?.denied('license', req);
      reply.code(401).send({
        ok: false,
        error: 'Token de licencia inválido o ausente. Envíalo en Authorization: Bearer <token>.',
      });
      return null;
    }
    if (engine) {
      if (!config.engines[engine].enabled) {
        reply.code(503).send({
          ok: false,
          error: `El motor "${engine}" está temporalmente desactivado.`,
        });
        return null;
      }
      if (!auth.consumeCredits(rec, engine, creditCost, { ...chargeMeta, reason: chargeReason })) {
        reply.code(402).send({
          ok: false,
          error: 'Créditos insuficientes en tu licencia para esta operación.',
          usage: auth.snapshot(rec),
        });
        return null;
      }
    }
    return rec;
  };

  const requireAdmin = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const header = req.headers['x-admin-key'];
    const raw = Array.isArray(header) ? header[0] : header;
    if (!auth.authenticateAdmin(raw)) {
      ctx.audit?.denied('admin', req);
      reply.code(403).send({ ok: false, error: 'Acceso administrativo denegado.' });
      return false;
    }
    return true;
  };

  const deps: RouteDeps = {
    ctx,
    requireLicense,
    requireAdmin,
    readIdempotencyKey,
  };

  registerAccountRoutes(app, deps);
  registerIngestRoutes(app, deps);
  registerAiRoutes(app, deps);
  registerMediaRoutes(app, deps);
  registerRenderRoutes(app, deps);
  registerGenerativeRoutes(app, deps);
  registerDirectorRoutes(app, deps);
  registerEngineRoutes(app, deps);
  registerToolRoutes(app, deps);
  registerProjectRoutes(app, deps);
  registerEventRoutes(app, deps);
  registerRadarRoutes(app, deps);
  registerAgentRoutes(app, deps);
  const gwRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const characterRoutesUrl = pathToFileURL(path.join(gwRootDir, 'character-routes.mjs')).href;
  (new Function('u', 'return import(u)')(characterRoutesUrl) as Promise<{ registerCharacterRoutes?: (a: unknown, d?: string) => void }>)
    .then((m) => m.registerCharacterRoutes?.(app, gwRootDir))
    .catch(() => {});

  return { app, ctx };
}

