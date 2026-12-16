import { TOOL_MANIFESTS } from '../engines/tools/registry.js';
import type { FastifyInstance } from 'fastify';
import { persistEnginesConfig, type AiProviderId, type EngineId } from '../core/config.js';
import type { KeyPoolManager } from '../core/key-pool.js';
import { validateConfiguredProvidersLive } from '../core/provider-validator.js';
import { MAX_EXPORT_DURATION_SEC } from '../engines/render/export-validator.js';
import { buildInventory } from '../engines/inventory.js';
import type { RouteDeps } from './types.js';

function buildPoolsSummary(keyPool: KeyPoolManager): Record<
  string,
  { totalKeys: number; availableKeys: number; circuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN' }
> {
  const out: Record<
    string,
    { totalKeys: number; availableKeys: number; circuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN' }
  > = {};
  for (const s of keyPool.getStatus()) {
    out[s.provider] = {
      totalKeys: s.totalKeys,
      availableKeys: s.availableKeys,
      circuitState: s.circuitState,
    };
  }
  return out;
}

async function buildDatabaseHealth(durable: NonNullable<RouteDeps['ctx']['durable']>) {
  const h = await durable.health();
  // Salud publica: sin mensajes de error ni cadenas de conexion.
  return {
    ok: h.ok,
    latencyMs: h.latencyMs,
    pendingWrites: h.store.pendingWrites,
    writeFailures: h.store.failures,
    queue: h.queue,
  };
}

export function registerAccountRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense, requireAdmin } = deps;
  const { config, stateStore, auth, keyPool, cache, ingestEngine, aiEngine, mediaEngine, renderEngine } = ctx;

  app.get('/v1/health', async () => {
    const engines = {
      ingest: ingestEngine.getHealth(),
      ai: aiEngine.getHealth(),
      media: mediaEngine.getHealth(),
      render: renderEngine.getHealth(),
    };
    const allDisabled = Object.values(engines).every((e) => e.status === 'disabled');
    return {
      ok: !allDisabled,
      service: 'viral-factory-studio-gateway',
      version: '2.1.0',
      contractVersion: '2.1.0',
      persistenceEnabled: stateStore.isPersistent(),
      persistenceMode: stateStore.persistenceMode(),
      ...(ctx.durable ? { database: await buildDatabaseHealth(ctx.durable) } : {}),
      maxExportDurationSec: Math.min(MAX_EXPORT_DURATION_SEC, config.engines.render.maxExportDurationSec),
      timestamp: new Date().toISOString(),
      engines,
      poolsSummary: buildPoolsSummary(keyPool),
      cache: cache.stats(),
    };
  });

  // Inventario único (PC + APIs + web sin clave) que muestran igual el Studio, la extensión y el userscript.
  // Solo nombres, recuentos de claves y estados; ninguna llamada a proveedores externos.
  app.get('/v1/inventory', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const inv = await buildInventory({
      config,
      keyPool,
      render: renderEngine,
      ffmpegReady: Boolean(renderEngine.getHealth().providers?.ffmpegLocal),
      persistenceMode: stateStore.persistenceMode(),
      tools: TOOL_MANIFESTS.map((t) => { const st = ctx.toolRunner.status(t); return { id: t.id, name: t.name, available: st.available, reason: st.reason, cost: t.cost, where: (t.runtime.kind === 'hf_space' ? 'web' : t.runtime.kind === 'internal' ? 'api' : 'pc') as 'pc' | 'api' | 'web', capabilities: t.capabilities, license: t.license }; }),
    });
    return { ok: true, generatedAt: new Date().toISOString(), ...inv };
  });

  app.post('/v1/health/providers', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as { providers?: string[]; resetCooldowns?: boolean };
    if (body.resetCooldowns) {
      for (const status of keyPool.getStatus()) {
        keyPool.resetProvider(status.provider);
      }
    }
    const results = await validateConfiguredProvidersLive(config, keyPool, body.providers);
    const configured = results.filter((r) => r.configured);
    const active = results.filter((r) => r.status === 'active');
    return {
      ok: true,
      checkedAt: new Date().toISOString(),
      summary: {
        total: results.length,
        configured: configured.length,
        active: active.length,
      },
      poolsSummary: buildPoolsSummary(keyPool),
      providers: results,
    };
  });

  app.get('/v1/account/usage', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    return {
      ok: true,
      account: auth.snapshot(rec),
      poolsSummary: buildPoolsSummary(keyPool),
      engines: {
        ingest: ingestEngine.getHealth(),
        ai: aiEngine.getHealth(),
        media: mediaEngine.getHealth(),
        render: renderEngine.getHealth(),
      },
    };
  });

  app.get('/v1/account/ledger', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { limit, projectId } = (req.query || {}) as { limit?: string; projectId?: string };
    const rawLedger = auth.getLedger(rec, limit ? Number.parseInt(limit, 10) : 50);
    const ledger = projectId ? rawLedger.filter((e) => e.projectId === projectId) : rawLedger;
    const totalEstimatedCostUsd = Number(
      ledger.reduce((sum, entry) => sum + (Number(entry.estimatedCostUsd) || 0), 0).toFixed(4)
    );
    return {
      ok: true,
      account: auth.snapshot(rec),
      totalEstimatedCostUsd,
      ledger,
    };
  });

  app.get('/v1/admin/engines', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    return {
      ok: true,
      engines: config.engines,
      pools: keyPool.getStatus(),
      cache: cache.stats(),
    };
  });

  app.patch('/v1/admin/engines/:engineId', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const { engineId } = req.params as { engineId: string };
    if (!['ingest', 'ai', 'media', 'render'].includes(engineId)) {
      return reply.code(400).send({ ok: false, error: 'Motor inválido. Usa ingest, ai, media o render.' });
    }
    const id = engineId as EngineId;
    const body = (req.body || {}) as {
      enabled?: boolean;
      priority?: AiProviderId[];
      persist?: boolean;
    };

    // Accion administrativa: primero se registra en el event log; si no se puede auditar, NO se aplica.
    if (ctx.audit) {
      try {
        await ctx.audit.admin({
          type: 'admin.engine.updated',
          subjectType: 'engine',
          subjectId: id,
          payload: {
            enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
            priority: id === 'ai' && Array.isArray(body.priority) ? body.priority.slice(0, 10) : undefined,
            persist: Boolean(body.persist),
          },
        });
      } catch {
        return reply.code(503).send({ ok: false, error: 'No se pudo registrar la accion administrativa; no se ha aplicado.' });
      }
    }

    if (typeof body.enabled === 'boolean') {
      config.engines[id].enabled = body.enabled;
    }
    if (id === 'ai' && Array.isArray(body.priority) && body.priority.length > 0) {
      config.engines.ai.priority = body.priority;
    }
    if (body.persist) {
      persistEnginesConfig(config);
    }

    return { ok: true, engine: id, config: config.engines[id] };
  });

  app.post('/v1/admin/keys/reset', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const body = (req.body || {}) as { provider?: string };
    if (ctx.audit) {
      try {
        await ctx.audit.admin({
          type: 'admin.keys.reset',
          subjectType: 'provider',
          subjectId: body.provider ? String(body.provider).slice(0, 60) : 'all',
        });
      } catch {
        return reply.code(503).send({ ok: false, error: 'No se pudo registrar la accion administrativa; no se ha aplicado.' });
      }
    }
    if (body.provider) {
      keyPool.resetProvider(body.provider);
    } else {
      for (const status of keyPool.getStatus()) {
        keyPool.resetProvider(status.provider);
      }
    }
    return { ok: true, pools: keyPool.getStatus(body.provider) };
  });
}
