import type { FastifyInstance } from 'fastify';
import { redactSecrets } from '../core/security.js';
import type { RouteDeps } from './types.js';

export function registerIngestRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const { config, auth, ingestEngine } = ctx;

  app.post('/v1/ingest/video', async (req, reply) => {
    const cost = config.engines.ingest.creditCostVideo;
    const rec = requireLicense(req, reply, 'ingest', cost, 'ingest_video');
    if (!rec) return;

    const body = (req.body || {}) as { url?: string; lang?: string; extractSkeleton?: boolean };
    if (!body.url || typeof body.url !== 'string') {
      auth.refundCredits(rec, 'ingest', cost, { reason: 'ingest_video_invalid_input' });
      return reply.code(400).send({ ok: false, error: 'Campo "url" obligatorio.' });
    }
    try {
      const data = await ingestEngine.ingestVideo({
        url: body.url,
        lang: body.lang,
        extractSkeleton: body.extractSkeleton,
      });
      return { ok: true, data, creditsRemaining: auth.snapshot(rec).creditsRemaining };
    } catch (err) {
      auth.refundCredits(rec, 'ingest', cost, { reason: 'ingest_video_failed' });
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error al ingerir video.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  app.post('/v1/ingest/channel', async (req, reply) => {
    const cost = config.engines.ingest.creditCostChannel;
    const rec = requireLicense(req, reply, 'ingest', cost, 'ingest_channel');
    if (!rec) return;

    const body = (req.body || {}) as { url?: string; limit?: number };
    if (!body.url || typeof body.url !== 'string') {
      auth.refundCredits(rec, 'ingest', cost, { reason: 'ingest_channel_invalid_input' });
      return reply.code(400).send({ ok: false, error: 'Campo "url" del canal es obligatorio.' });
    }
    try {
      const data = await ingestEngine.ingestChannel({
        url: body.url,
        limit: body.limit,
      });
      return { ok: true, data, creditsRemaining: auth.snapshot(rec).creditsRemaining };
    } catch (err) {
      auth.refundCredits(rec, 'ingest', cost, { reason: 'ingest_channel_failed' });
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error al analizar canal.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });
}
