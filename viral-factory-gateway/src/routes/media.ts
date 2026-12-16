import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { redactSecrets } from '../core/security.js';
import { buildSmartStockQuery } from '../engines/media/query-smart.js';
import type { MediaAssetType } from '../engines/media/router.js';
import { ensureTempDirs, LOCAL_UPLOAD_DIR, resolveSafeFile } from '../engines/render/ffmpeg-local.js';
import type { RouteDeps } from './types.js';

const ALLOWED_UPLOAD_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
};

export function registerMediaRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const { config, auth, stateStore, mediaEngine } = ctx;

  app.get('/v1/media/smart-query', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { q } = (req.query || {}) as { q?: string };
    const result = buildSmartStockQuery(q || '');
    return { ok: result.valid, ...result };
  });

  app.get('/v1/media/search', async (req, reply) => {
    const cost = config.engines.media.creditCostSearch;
    const rec = requireLicense(req, reply, 'media', cost, 'media_search');
    if (!rec) return;

    const q = (req.query || {}) as {
      q?: string;
      type?: MediaAssetType | 'all' | 'image';
      aspect?: '9:16' | '16:9' | '1:1' | '4:5';
      sources?: string;
      limit?: string;
      smart?: string;
    };
    if (!q.q || !q.q.trim()) {
      auth.refundCredits(rec, 'media', cost, { reason: 'media_search_invalid_input' });
      return reply.code(400).send({ ok: false, error: 'Parámetro query "q" es obligatorio.' });
    }

    try {
      const normalizedType: MediaAssetType | 'all' = q.type === 'image' ? 'photo' : q.type || 'all';
      const sources = q.sources
        ? q.sources
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean)
        : undefined;
      const data = await mediaEngine.search({
        query: q.q,
        type: normalizedType,
        aspect: q.aspect || '9:16',
        sources,
        limit: q.limit ? Number.parseInt(q.limit, 10) : 20,
        smartTranslate: q.smart !== 'false',
      });
      return { ok: true, data };
    } catch (err) {
      auth.refundCredits(rec, 'media', cost, { reason: 'media_search_failed' });
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error buscando medios.'),
      });
    }
  });

  app.get('/v1/media/proxy', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;

    const { url } = (req.query || {}) as { url?: string };
    if (!url) {
      return reply.code(400).send({ ok: false, error: 'Parámetro query "url" obligatorio.' });
    }

    try {
      const { buffer, contentType } = await mediaEngine.fetchProxiedAsset(url);
      reply.header('Content-Type', contentType);
      reply.header('Cache-Control', 'private, max-age=600');
      return reply.send(buffer);
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error en proxy de medios.'),
      });
    }
  });

  app.post('/v1/media/upload', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;

    try {
      ensureTempDirs();
      let buffer: Buffer;
      let mimeType = '';
      let originalName = 'asset';

      if (req.isMultipart()) {
        const file = await req.file();
        if (!file) return reply.code(400).send({ ok: false, error: 'Archivo faltante en multipart.' });
        mimeType = String(file.mimetype || '').toLowerCase();
        originalName = file.filename || 'upload';
        buffer = await file.toBuffer();
      } else {
        const body = (req.body || {}) as { base64?: string; mimeType?: string; filename?: string };
        if (!body.base64 || !body.mimeType) {
          return reply.code(400).send({ ok: false, error: 'Envía multipart file o { base64, mimeType }.' });
        }
        mimeType = String(body.mimeType).toLowerCase();
        originalName = String(body.filename || 'upload');
        buffer = Buffer.from(body.base64, 'base64');
      }

      const ext = ALLOWED_UPLOAD_MIMES[mimeType];
      if (!ext) {
        return reply.code(400).send({
          ok: false,
          error: `Tipo de archivo no permitido (${mimeType}). Usa JPG, PNG, WEBP, GIF, MP4, WEBM, MP3 o WAV.`,
        });
      }
      if (buffer.byteLength > 25 * 1024 * 1024) {
        return reply.code(413).send({ ok: false, error: 'El archivo supera el límite de 25 MB.' });
      }

      const assetId = `up_${crypto.randomBytes(8).toString('hex')}.${ext}`;
      const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, assetId);
      fs.writeFileSync(dest, buffer);

      const kind = mimeType.startsWith('video/')
        ? 'video'
        : mimeType.startsWith('audio/')
          ? 'audio'
          : mimeType === 'image/gif'
            ? 'gif'
            : 'image';

      const url = `/v1/media/uploads/${assetId}`;
      stateStore.saveAsset({
        id: assetId,
        licenseId: rec.licenseId,
        kind: kind === 'gif' ? 'image' : kind,
        provider: 'local_upload',
        url,
        localPath: dest,
        createdAt: new Date().toISOString(),
      });

      return {
        ok: true,
        asset: {
          id: assetId,
          kind,
          mimeType,
          originalName: originalName.slice(0, 120),
          sizeBytes: buffer.byteLength,
          url,
        },
      };
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error subiendo archivo.'),
      });
    }
  });

  app.get('/v1/media/uploads/:assetId', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { assetId } = req.params as { assetId: string };
    try {
      const target = resolveSafeFile(LOCAL_UPLOAD_DIR, assetId);
      if (!fs.existsSync(target)) {
        return reply.code(404).send({ ok: false, error: 'Recurso no encontrado.' });
      }
      const ext = assetId.split('.').pop()?.toLowerCase() || '';
      const mimeMap: Record<string, string> = {
        jpg: 'image/jpeg',
        png: 'image/png',
        webp: 'image/webp',
        gif: 'image/gif',
        mp4: 'video/mp4',
        webm: 'video/webm',
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
      };
      reply.header('Content-Type', mimeMap[ext] || 'application/octet-stream');
      return reply.send(fs.createReadStream(target));
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
  });
}
