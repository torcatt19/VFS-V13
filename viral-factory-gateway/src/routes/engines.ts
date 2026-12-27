// Rutas del catalogo modular de motores de video (/v1/engines). Todas requieren licencia.
// Ninguna ruta de consulta consume creditos ni llama a un proveedor de pago; solo /compare crea trabajos de
// generacion (con cobro de creditos del Gateway por motor, reembolsado si el envio falla) y solo con motores YA registrados.
import type { FastifyInstance } from 'fastify';
import { estimateActionCostUsd } from '../core/cost-estimator.js';
import { redactSecrets } from '../core/security.js';
import type { VideoGenerationInput } from '../engines/render/video-gen-adapter.js';
import { HfSpaceVideoAdapter } from '../engines/video-catalog/adapters/hf-space.js';
import { STICKMAN_MAX_SEC, STICKMAN_MODEL, StickmanVideoAdapter, stickmanSpecFor } from '../engines/video-catalog/adapters/stickman.js';
import { ComfyUiVideoAdapter } from '../engines/video-catalog/adapters/comfyui.js';
import { OpenRouterVideoAdapter } from '../engines/video-catalog/adapters/openrouter.js';
import { ComparisonStore } from '../engines/video-catalog/compare.js';
import { modelForRoute, recommendEngines, type DirectorRequest } from '../engines/video-catalog/director.js';
import { EngineRegistry, PAID_PROVIDERS } from '../engines/video-catalog/registry.js';
import { SOURCES } from '../engines/video-catalog/catalog-data.js';
import { buildProviderMatrix } from '../engines/video-catalog/providers-matrix.js';
import type { RouteDeps } from './types.js';
import { checkHealth, clearAddress, parseConnectionCode, readAddress, saveAddress } from '../engines/render/remote-gpu-address.js';

const MAX_COMPARE_ENGINES = 4;

export function registerEngineRoutes(app: FastifyInstance, deps: RouteDeps): EngineRegistry {
  const { ctx, requireLicense, readIdempotencyKey } = deps;
  const { config, auth, jobStore, renderEngine, keyPool } = ctx;
  const registry = new EngineRegistry({ config, keyPool, render: renderEngine });
  const comparisons = new ComparisonStore();

  app.get('/v1/engines', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const q = (req.query || {}) as { state?: string; group?: string; specialty?: string; kind?: string; free?: string };
    const statuses = new Map(registry.statuses().map((s) => [s.id, s]));
    let list = registry.catalog.map((e) => ({ ...e, status: statuses.get(e.id)! }));
    if (q.state) list = list.filter((e) => e.status.state === q.state);
    if (q.group) list = list.filter((e) => e.status.group === q.group);
    if (q.specialty) list = list.filter((e) => (e.specialties as string[]).includes(q.specialty!));
    if (q.kind) list = list.filter((e) => (e.kinds as string[]).includes(q.kind!));
    if (q.free === '1') list = list.filter((e) => e.availability.some((a) => a !== 'commercial'));
    return { ok: true, total: list.length, engines: list, sources: SOURCES };
  });

  // Matriz multiproveedor: qué está investigado, implementado, configurado y validado (nunca expone claves).
  app.get('/v1/engines/providers', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const providers = buildProviderMatrix(config, (id) => keyPool.hasKeys(id as never));
    return { ok: true, budget: { allowPaid: config.videoEngines.allowPaid, costCheckForced: true, costCheckRequestedOff: config.videoPolicy.costCheckRequestedOff, fallbackFreeOnly: true }, providers };
  });

  app.get('/v1/engines/summary', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    return { ok: true, summary: registry.summary() };
  });

  app.get('/v1/engines/openrouter/models', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const adapter = renderEngine.getVideoAdapter('openrouter');
    if (!(adapter instanceof OpenRouterVideoAdapter)) {
      return reply.code(409).send({ ok: false, error: 'OpenRouter no esta activado (requiere VF_VIDEO_ENGINES, VF_ALLOW_PAID_VIDEO_ENGINES=1 y la clave).' });
    }
    try {
      const models = await adapter.discoverModels();
      return { ok: true, models };
    } catch (err) {
      return reply.code(502).send({ ok: false, error: redactSecrets(err instanceof Error ? err.message : 'Error consultando OpenRouter.') });
    }
  });

  app.get('/v1/engines/:id', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { id } = req.params as { id: string };
    const entry = registry.catalog.find((e) => e.id === id);
    if (!entry) return reply.code(404).send({ ok: false, error: 'Motor no encontrado en el catalogo.' });
    return { ok: true, engine: entry, status: registry.statusOf(entry) };
  });

  // Stickman Video Director como herramienta del Gateway: la usan el Director, el Studio, la extensión y cualquier agente
  // que hable con el Gateway (misma licencia, mismos trabajos /v1/render/jobs/:id, mismo almacén de recursos).
  /** GPU remota (Kaggle/Colab): estado y código de conexión. Comprueba que responde; nunca genera ni gasta cupo. */
  app.get('/v1/engines/remote-gpu', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    const a = readAddress();
    const url = a?.url || config.remoteGpuUrl;
    const registered = renderEngine.listVideoModels().some((m) => m.provider === 'remote_gpu');
    if (!url) return { ok: true, connected: false, registered, source: 'ninguna', note: 'Arranca el cuaderno de Kaggle y pega aquí su código de conexión.' };
    const health = await checkHealth(url, a ? a.token : config.remoteGpuToken || undefined);
    return { ok: true, connected: health.ok, registered, source: a ? 'codigo' : 'env', host: new URL(url).host, savedAt: a?.savedAt, health };
  });
  app.post('/v1/engines/remote-gpu', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    const body = (req.body || {}) as { code?: unknown };
    let parsed: ReturnType<typeof parseConnectionCode>;
    try { parsed = parseConnectionCode(String(body.code ?? '')); } catch (err) { return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Código no válido.' }); }
    const health = await checkHealth(parsed.url, parsed.token);
    if (!health.ok) return reply.code(409).send({ ok: false, error: `La GPU de Kaggle ${health.error}. Comprueba que el cuaderno sigue en marcha y copia de nuevo su código.`, health });
    const saved = saveAddress(parsed);
    const registered = renderEngine.listVideoModels().some((m) => m.provider === 'remote_gpu');
    return { ok: true, connected: true, registered, host: new URL(saved.url).host, health, ...(registered ? {} : { note: 'Guardado. Para que VFS la use, REMOTE_GPU_URL debe tener cualquier valor en el .env y el Gateway reiniciarse una vez.' }) };
  });
  app.delete('/v1/engines/remote-gpu', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    clearAddress();
    return { ok: true, connected: false };
  });

  app.get('/v1/engines/stickman', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    const a = renderEngine.getVideoAdapter('stickman') as StickmanVideoAdapter | undefined;
    const st = a?.status();
    return {
      ok: true, available: Boolean(st?.ok), reason: st?.ok ? undefined : st?.reason || 'adaptador no registrado', model: STICKMAN_MODEL,
      capabilities: { style: 'B1 dibujo a línea', aspects: ['9:16', '16:9'], durationSec: { min: 2, max: STICKMAN_MAX_SEC }, audio: false, captions: false, cost: 'gratis (CPU de tu PC)', license: 'MIT' },
      usage: 'POST /v1/engines/stickman/render {text, aspectRatio, durationSec} → trabajo; consulta GET /v1/render/jobs/:id',
    };
  });

  app.post('/v1/engines/stickman/render', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const b = (req.body || {}) as { text?: unknown; aspectRatio?: unknown; durationSec?: unknown; idempotencyKey?: string; preview?: unknown };
    const text = String(b.text || '').replace(/\s+/g, ' ').trim();
    if (text.length < 3 || text.length > 400) return reply.code(400).send({ ok: false, error: 'Envía "text" (la frase de la escena, 3–400 caracteres).' });
    const aspectRatio = b.aspectRatio === '16:9' ? '16:9' : '9:16';
    const durationSec = Math.max(2, Math.min(STICKMAN_MAX_SEC, Number(b.durationSec) || 4));
    if (b.preview === true) return { ok: true, spec: stickmanSpecFor(text, aspectRatio, durationSec) };
    if (!renderEngine.isVideoProviderReady('stickman')) return reply.code(503).send({ ok: false, error: 'Stickman no está instalado: ejecuta «Instalar Stickman.bat» y reinicia el Gateway.' });
    try {
      const { job } = await renderEngine.createVideoGenerationJob(
        rec.licenseId,
        { provider: 'stickman', model: STICKMAN_MODEL, prompt: text, voiceoverText: text, aspectRatio, durationSec, duration: durationSec },
        { idempotencyKey: readIdempotencyKey(req, b.idempotencyKey), creditCost: 0, strictProvider: true }
      );
      return reply.code(202).send({ ok: true, job, spec: stickmanSpecFor(text, aspectRatio, durationSec) });
    } catch (err) {
      return reply.code(502).send({ ok: false, error: redactSecrets(err instanceof Error ? err.message : 'Error en Stickman.') });
    }
  });

  // Chequeo de disponibilidad: NUNCA genera ni consume creditos. Solo GET de lectura y solo en motores ya activados.
  app.post('/v1/engines/:id/check', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { id } = req.params as { id: string };
    const entry = registry.catalog.find((e) => e.id === id);
    if (!entry) return reply.code(404).send({ ok: false, error: 'Motor no encontrado en el catalogo.' });
    const results: Array<{ provider: string; supported: boolean; ok: boolean; detail: string }> = [];
    for (const { r, s } of registry.routeOptions(entry)) {
      if (s.state === 'ready_to_connect') {
        results.push({ provider: r.via, supported: true, ok: false, detail: `No se consulta: falta ${s.missing.join('; ') || 'registrar el adaptador'}.` });
        continue;
      }
      const adapter = renderEngine.getVideoAdapter(r.via);
      let rr: { ok: boolean; detail: string; supported: boolean };
      try {
        if (adapter instanceof ComfyUiVideoAdapter) rr = { ...(await adapter.probe()), supported: true };
        else if (adapter instanceof HfSpaceVideoAdapter) rr = { ...(await adapter.probe()), supported: true };
        else if (adapter instanceof StickmanVideoAdapter) { const st = adapter.status(); rr = { ok: st.ok, supported: true, detail: st.ok ? `Instalado en ${st.dir}` : `No disponible: ${st.reason}` }; }
        else if (adapter instanceof OpenRouterVideoAdapter && PAID_PROVIDERS.has('openrouter')) {
          const models = await adapter.discoverModels();
          rr = { ok: true, supported: true, detail: `OpenRouter responde: ${models.length} modelos de video listados` };
        } else rr = { ok: false, supported: false, detail: 'Este proveedor no ofrece una sonda sin coste documentada; solo se verifica al generar.' };
      } catch (err) {
        rr = { ok: false, supported: true, detail: redactSecrets(err instanceof Error ? err.message : 'Error de comunicacion.') };
      }
      if (rr.supported) registry.recordProbe(r.via, rr);
      results.push({ provider: r.via, supported: rr.supported, ok: rr.ok, detail: rr.detail });
    }
    return { ok: true, engineId: id, checks: results, status: registry.statusOf(entry) };
  });

  app.post('/v1/engines/recommend', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as Partial<DirectorRequest>;
    if (!body.kind || !Array.isArray(body.styles)) return reply.code(400).send({ ok: false, error: 'Se requieren "kind" (t2v|i2v|v2v|r2v|talking|multishot) y "styles" (lista).' });
    return { ok: true, recommendations: recommendEngines(registry, config, body as DirectorRequest) };
  });

  // Misma escena en varios motores. NUNCA hay sustitucion silenciosa: cada trabajo usa el motor pedido o falla.
  app.post('/v1/engines/compare', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as Partial<VideoGenerationInput> & { engineIds?: string[]; idempotencyKey?: string; projectId?: string };
    const ids = Array.from(new Set(body.engineIds || []));
    if (!body.prompt || String(body.prompt).trim().length < 4) return reply.code(400).send({ ok: false, error: 'El campo "prompt" es obligatorio.' });
    if (ids.length < 2 || ids.length > MAX_COMPARE_ENGINES) return reply.code(400).send({ ok: false, error: `Indica entre 2 y ${MAX_COMPARE_ENGINES} motores en "engineIds".` });
    const baseKey = readIdempotencyKey(req, body.idempotencyKey);
    const plan: Array<{ engineId: string; provider: string; model?: string }> = [];
    for (const id of ids) {
      const entry = registry.catalog.find((e) => e.id === id);
      if (!entry) return reply.code(404).send({ ok: false, error: `Motor no encontrado en el catalogo: ${id}.` });
      const opt = registry.routeOptions(entry).find((o) => o.s.state === 'configured' || o.s.state === 'connected_no_video');
      if (!opt) return reply.code(409).send({ ok: false, error: `El motor ${id} no esta conectado.`, missing: registry.statusOf(entry).missing });
      const model = modelForRoute(entry, opt.r, config);
      if (!model) return reply.code(409).send({ ok: false, error: `El motor ${id} no tiene un id de modelo configurado.` });
      plan.push({ engineId: id, provider: opt.r.via, model });
    }
    const cost = config.engines.render.creditCostGenerate * 2;
    const entries: ReturnType<ComparisonStore['create']>['entries'] = [];
    for (const p of plan) {
      const estimate = estimateActionCostUsd({ action: 'video_generation', provider: p.provider, model: p.model, durationSec: Number(body.durationSec ?? body.duration) || 5 });
      if (!auth.consumeCredits(rec, 'render', cost, { reason: 'render_video_compare', projectId: body.projectId, estimatedCostUsd: estimate.estimatedCostUsd })) {
        entries.push({ engineId: p.engineId, provider: p.provider, model: p.model, error: 'Creditos insuficientes.' });
        continue;
      }
      try {
        const { job } = await renderEngine.createVideoGenerationJob(
          rec.licenseId,
          {
            provider: p.provider, model: p.model, prompt: String(body.prompt), negativePrompt: body.negativePrompt, styleAnchor: body.styleAnchor,
            imageUrl: body.imageUrl, aspectRatio: body.aspectRatio, resolution: body.resolution, durationSec: Number(body.durationSec ?? body.duration) || 5, fps: body.fps,
          },
          { idempotencyKey: baseKey ? `${baseKey}:${p.engineId}` : undefined, creditCost: cost, strictProvider: true }
        );
        entries.push({ engineId: p.engineId, provider: p.provider, model: p.model, jobId: job.id });
      } catch (err) {
        auth.refundCredits(rec, 'render', cost, { reason: 'render_video_compare_failed', projectId: body.projectId, estimatedCostUsd: estimate.estimatedCostUsd });
        entries.push({ engineId: p.engineId, provider: p.provider, model: p.model, error: redactSecrets(err instanceof Error ? err.message : 'Error creando el trabajo.') });
      }
    }
    const cmp = comparisons.create(rec.licenseId, { prompt: String(body.prompt), aspectRatio: body.aspectRatio, durationSec: Number(body.durationSec ?? body.duration) || 5 }, entries);
    return reply.code(202).send({ ok: true, comparisonId: cmp.id, entries: cmp.entries, creditsRemaining: auth.snapshot(rec).creditsRemaining });
  });

  app.get('/v1/engines/compare/:cid', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { cid } = req.params as { cid: string };
    const cmp = comparisons.get(cid);
    if (!cmp || cmp.licenseId !== rec.licenseId) return reply.code(404).send({ ok: false, error: 'Comparacion no encontrada.' });
    const rows = [];
    for (const e of cmp.entries) {
      if (!e.jobId) { rows.push({ ...e, status: 'failed' as const }); continue; }
      const job = jobStore.get(e.jobId);
      const fresh = job ? await renderEngine.refreshJob(job) : undefined;
      const qc = (fresh?.result as { qc?: unknown } | undefined)?.qc;
      rows.push({ ...e, status: fresh?.status || 'failed', progress: fresh?.progress, outputUrl: fresh?.outputUrl, qc, error: fresh?.error || e.error });
    }
    return { ok: true, comparisonId: cmp.id, scene: cmp.scene, createdAt: cmp.createdAt, entries: rows, note: 'La calidad visual la juzga una persona: el QC automatico solo detecta clips ilegibles, negros o congelados.' };
  });

  return registry;
}
