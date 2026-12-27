import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { redactSecrets } from '../core/security.js';
import { getAgentLlm } from '../engines/agents/agent-runtime.js';
import { buildSmartStockQuery } from '../engines/media/query-smart.js';
import type { MediaAssetType } from '../engines/media/router.js';
import {
  MAX_BATCH_CLIPS,
  MAX_REMIX_SCENES,
  REFRAME_PRESETS,
  analyzeUploadedVideoScenes,
  extractBatchClips,
  extractSourceClip,
  listRemixManifests,
  loadRemixManifest,
  matchScriptToSourceScenes,
  transcribeSourceVideo,
  type ClipExtractOptions,
  type ExtractedRemixClip,
  type ReframePreset,
  type RemixSceneItem,
} from '../engines/media/source-remix.js';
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

const UPLOAD_MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
};

const DEFAULT_NON_VIDEO_LIMIT_BYTES = 25 * 1024 * 1024;

function getMaxVideoUploadBytes(): number {
  const raw = Number(process.env.VF_MAX_UPLOAD_MB || 150);
  const mb = Number.isFinite(raw) ? Math.max(25, Math.min(500, raw)) : 150;
  return Math.round(mb * 1024 * 1024);
}

function findOwnedVideoAsset(
  stateStore: RouteDeps['ctx']['stateStore'],
  licenseId: string,
  assetId: string,
): { filePath: string; assetId: string } | null {
  if (!/^[A-Za-z0-9._-]{3,120}$/.test(assetId)) return null;
  const asset = stateStore.getAsset(assetId);
  if (!asset || asset.licenseId !== licenseId || asset.kind !== 'video') {
    return null;
  }
  const target = resolveSafeFile(LOCAL_UPLOAD_DIR, assetId);
  if (!fs.existsSync(target)) return null;
  return { filePath: target, assetId };
}

function parseClipOptions(body: Record<string, unknown>, defaults: ClipExtractOptions = {}): ClipExtractOptions {
  const reframeRaw = typeof body.reframe === 'string' ? body.reframe : defaults.reframe || 'original';
  const reframe: ReframePreset = REFRAME_PRESETS.includes(reframeRaw as ReframePreset)
    ? (reframeRaw as ReframePreset)
    : 'original';
  const speedRaw = body.speed !== undefined ? Number(body.speed) : (defaults.speed ?? 1);
  const speed = Number.isFinite(speedRaw) ? Math.max(0.75, Math.min(1.5, speedRaw)) : 1;
  return {
    reframe,
    normalizeAudio: body.normalizeAudio !== undefined ? Boolean(body.normalizeAudio) : Boolean(defaults.normalizeAudio),
    speed,
    snapToSilence: body.snapToSilence !== undefined ? Boolean(body.snapToSilence) : Boolean(defaults.snapToSilence),
    includeAudio: body.includeAudio !== undefined ? body.includeAudio !== false : (defaults.includeAudio !== false),
  };
}

function parseByteRange(rangeHeader: string, totalSize: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || totalSize <= 0) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
    return null;
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

export function registerMediaRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const { config, auth, stateStore, mediaEngine, aiEngine, toolRunner } = ctx;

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
      const isVideo = mimeType.startsWith('video/');
      const maxBytes = isVideo ? getMaxVideoUploadBytes() : DEFAULT_NON_VIDEO_LIMIT_BYTES;
      if (buffer.byteLength > maxBytes) {
        const limitMb = Math.round(maxBytes / (1024 * 1024));
        return reply.code(413).send({
          ok: false,
          error: `El archivo supera el límite de ${limitMb} MB para ${isVideo ? 'vídeo' : 'este tipo de recurso'}.`,
        });
      }
      const assetId = `up_${crypto.randomBytes(8).toString('hex')}.${ext}`;
      const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, assetId);
      fs.writeFileSync(dest, buffer);

      const kind = isVideo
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

  // IMPORTANTE: registrar /v1/media/uploads/remixes ANTES de /v1/media/uploads/:assetId
  app.get('/v1/media/uploads/remixes', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;
    const sessions = listRemixManifests(rec.licenseId);
    return { ok: true, sessions };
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
      const registered = stateStore.getAsset(assetId);
      if (registered && registered.licenseId !== rec.licenseId) {
        return reply.code(404).send({ ok: false, error: 'Recurso no encontrado.' });
      }
      const ext = assetId.split('.').pop()?.toLowerCase() || '';
      const contentType = UPLOAD_MIME_BY_EXT[ext] || 'application/octet-stream';
      const stat = fs.statSync(target);
      const totalSize = stat.size;
      reply.header('Accept-Ranges', 'bytes');

      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
      if (rangeHeader) {
        const range = parseByteRange(rangeHeader, totalSize);
        if (!range) {
          reply.header('Content-Range', `bytes */${totalSize}`);
          return reply.code(416).type('application/json').send({ ok: false, error: 'Rango solicitado no válido.' });
        }
        const chunkLength = range.end - range.start + 1;
        reply.code(206);
        reply.header('Content-Type', contentType);
        reply.header('Content-Range', `bytes ${range.start}-${range.end}/${totalSize}`);
        reply.header('Content-Length', String(chunkLength));
        return reply.send(fs.createReadStream(target, { start: range.start, end: range.end }));
      }

      reply.header('Content-Type', contentType);
      reply.header('Content-Length', String(totalSize));
      return reply.send(fs.createReadStream(target));
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
  });

  // Video Remix Pro: recuperar manifiesto persistido (storyboard + clips + transcripción)
  app.get('/v1/media/uploads/:assetId/remix', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;
    const { assetId } = req.params as { assetId: string };
    let owned: { filePath: string; assetId: string } | null = null;
    try {
      owned = findOwnedVideoAsset(stateStore, rec.licenseId, assetId);
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
    if (!owned) {
      return reply.code(404).send({ ok: false, error: 'Vídeo no encontrado para esta licencia.' });
    }
    const manifest = loadRemixManifest(owned.assetId, rec.licenseId);
    return {
      ok: true,
      session: manifest || {
        version: 2,
        sourceAssetId: owned.assetId,
        licenseId: rec.licenseId,
        analysis: null,
        clips: [],
        transcript: null,
        updatedAt: new Date().toISOString(),
      },
    };
  });

  // Video Remix: análisis de escenas + silencios + highlight scoring + fotogramas clave + visión opcional
  app.post('/v1/media/uploads/:assetId/analyze-scenes', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;
    const { assetId } = req.params as { assetId: string };
    let owned: { filePath: string; assetId: string } | null = null;
    try {
      owned = findOwnedVideoAsset(stateStore, rec.licenseId, assetId);
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
    if (!owned) {
      return reply.code(404).send({ ok: false, error: 'Vídeo no encontrado para esta licencia.' });
    }
    const body = (req.body || {}) as {
      threshold?: number;
      maxScenes?: number;
      useAi?: boolean;
      objective?: string;
    };
    const threshold = typeof body.threshold === 'number' && Number.isFinite(body.threshold)
      ? Math.max(0.08, Math.min(0.85, body.threshold))
      : undefined;
    const maxScenes = typeof body.maxScenes === 'number' && Number.isFinite(body.maxScenes)
      ? Math.max(1, Math.min(MAX_REMIX_SCENES, Math.round(body.maxScenes)))
      : undefined;
    const useAi = body.useAi !== false;
    const objective = typeof body.objective === 'string' ? body.objective.trim().slice(0, 400) : undefined;

    try {
      const llm = useAi ? getAgentLlm(deps) : null;
      const analysis = await analyzeUploadedVideoScenes({
        sourceAssetId: owned.assetId,
        licenseId: rec.licenseId,
        filePath: owned.filePath,
        stateStore,
        ffmpegBin: config.ffmpegBin,
        threshold,
        maxScenes,
        useAi,
        llm,
        objective,
      });
      return { ok: true, analysis };
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'No se pudo analizar el vídeo.'),
      });
    }
  });

  // Video Remix Pro: transcripción real reutilizando aiEngine.transcribe o whisper_space
  app.post('/v1/media/uploads/:assetId/transcribe', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;
    const { assetId } = req.params as { assetId: string };
    let owned: { filePath: string; assetId: string } | null = null;
    try {
      owned = findOwnedVideoAsset(stateStore, rec.licenseId, assetId);
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
    if (!owned) {
      return reply.code(404).send({ ok: false, error: 'Vídeo no encontrado para esta licencia.' });
    }
    try {
      const transcript = await transcribeSourceVideo({
        sourceAssetId: owned.assetId,
        licenseId: rec.licenseId,
        filePath: owned.filePath,
        ffmpegBin: config.ffmpegBin,
        aiTranscribe: aiEngine
          ? (inp) => aiEngine.transcribe(inp)
          : undefined,
        whisperFallback: toolRunner
          ? async (mediaUrl, licId) => {
              const out = (await toolRunner.run('whisper_space', { media: mediaUrl, task: 'transcribe' }, licId)) as {
                text?: string;
              };
              return { text: String(out?.text || '') };
            }
          : undefined,
      });
      return { ok: true, transcript };
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'No se pudo transcribir el vídeo.'),
      });
    }
  });

  // Video Remix Pro: recorte MP4 con reencuadre inteligente (9:16/1:1/16:9), loudnorm -14 LUFS, velocidad y ajuste a silencio
  app.post('/v1/media/uploads/:assetId/extract-clip', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;
    const { assetId } = req.params as { assetId: string };
    let owned: { filePath: string; assetId: string } | null = null;
    try {
      owned = findOwnedVideoAsset(stateStore, rec.licenseId, assetId);
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
    if (!owned) {
      return reply.code(404).send({ ok: false, error: 'Vídeo no encontrado para esta licencia.' });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const startSec = Number(body.startSec);
    const endSec = Number(body.endSec);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) {
      return reply.code(400).send({ ok: false, error: 'startSec y endSec deben ser números válidos.' });
    }
    const opts = parseClipOptions(body);
    try {
      const clip = await extractSourceClip({
        sourceAssetId: owned.assetId,
        licenseId: rec.licenseId,
        sourcePath: owned.filePath,
        startSec,
        endSec,
        label: typeof body.label === 'string' ? body.label.trim().slice(0, 120) : undefined,
        includeAudio: opts.includeAudio,
        reframe: opts.reframe,
        normalizeAudio: opts.normalizeAudio,
        speed: opts.speed,
        snapToSilence: opts.snapToSilence,
        stateStore,
        ffmpegBin: config.ffmpegBin,
      });
      return { ok: true, clip };
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'No se pudo extraer el fragmento.'),
      });
    }
  });

  // Video Remix Pro: extracción por lotes de múltiples escenas con las mismas opciones Pro
  app.post('/v1/media/uploads/:assetId/extract-batch', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;
    const { assetId } = req.params as { assetId: string };
    let owned: { filePath: string; assetId: string } | null = null;
    try {
      owned = findOwnedVideoAsset(stateStore, rec.licenseId, assetId);
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
    if (!owned) {
      return reply.code(404).send({ ok: false, error: 'Vídeo no encontrado para esta licencia.' });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const rawRanges = Array.isArray(body.ranges) ? body.ranges : [];
    const ranges = rawRanges
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
      .map((r) => ({
        startSec: Number(r.startSec),
        endSec: Number(r.endSec),
        label: typeof r.label === 'string' ? r.label.trim().slice(0, 120) : undefined,
      }))
      .filter((r) => Number.isFinite(r.startSec) && Number.isFinite(r.endSec) && r.endSec > r.startSec + 0.25)
      .slice(0, MAX_BATCH_CLIPS);

    if (ranges.length === 0) {
      return reply.code(400).send({ ok: false, error: 'Envía al menos un rango válido en "ranges".' });
    }

    const opts = parseClipOptions(body);
    try {
      const clips = await extractBatchClips({
        sourceAssetId: owned.assetId,
        licenseId: rec.licenseId,
        sourcePath: owned.filePath,
        ranges,
        options: opts,
        stateStore,
        ffmpegBin: config.ffmpegBin,
      });
      return { ok: true, clips };
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'No se pudo completar la extracción por lotes.'),
      });
    }
  });

  // Video Remix Pro: preset creativo "Top momentos virales" en un clic
  app.post('/v1/media/uploads/:assetId/auto-highlight', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;
    const { assetId } = req.params as { assetId: string };
    let owned: { filePath: string; assetId: string } | null = null;
    try {
      owned = findOwnedVideoAsset(stateStore, rec.licenseId, assetId);
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
    if (!owned) {
      return reply.code(404).send({ ok: false, error: 'Vídeo no encontrado para esta licencia.' });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const countRaw = Number(body.count ?? 3);
    const count = Number.isFinite(countRaw) ? Math.max(1, Math.min(6, Math.round(countRaw))) : 3;
    const opts = parseClipOptions(body, {
      reframe: '9:16_blur',
      normalizeAudio: true,
      snapToSilence: true,
      speed: 1,
      includeAudio: true,
    });

    try {
      let manifest = loadRemixManifest(owned.assetId, rec.licenseId);
      let analysis = manifest?.analysis || null;
      if (!analysis || analysis.scenes.length === 0) {
        analysis = await analyzeUploadedVideoScenes({
          sourceAssetId: owned.assetId,
          licenseId: rec.licenseId,
          filePath: owned.filePath,
          stateStore,
          ffmpegBin: config.ffmpegBin,
          useAi: false,
        });
      }

      // Seleccionar las mejores escenas por highlightScore y reordenarlas cronológicamente (gancho primero)
      const ranked = [...analysis.scenes]
        .sort((a, b) => b.highlightScore - a.highlightScore)
        .slice(0, count);
      const hook = ranked[0];
      const rest = ranked.slice(1).sort((a, b) => a.startSec - b.startSec);
      const selected = hook ? [hook, ...rest] : [];

      const clips = await extractBatchClips({
        sourceAssetId: owned.assetId,
        licenseId: rec.licenseId,
        sourcePath: owned.filePath,
        ranges: selected.map((s, idx) => ({
          startSec: s.startSec,
          endSec: s.endSec,
          label: idx === 0 ? `Gancho viral (${s.highlightScore}/100)` : `Momento #${idx + 1} (${s.highlightScore}/100)`,
        })),
        options: opts,
        stateStore,
        ffmpegBin: config.ffmpegBin,
      });

      const sceneOverrides = clips.map((c) => ({ kind: 'video' as const, url: c.url }));
      return {
        ok: true,
        analysis,
        clips,
        sceneOverrides,
      };
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'No se pudieron generar los highlights virales.'),
      });
    }
  });

  // Video Remix: vincular frases de guion con escenas/fragmentos reales y generar sceneOverrides
  app.post('/v1/media/uploads/:assetId/match-script', async (req, reply) => {
    const rec = requireLicense(req, reply, 'media', 0);
    if (!rec) return;
    const { assetId } = req.params as { assetId: string };
    let owned: { filePath: string; assetId: string } | null = null;
    try {
      owned = findOwnedVideoAsset(stateStore, rec.licenseId, assetId);
    } catch {
      return reply.code(400).send({ ok: false, error: 'Identificador de recurso inválido.' });
    }
    if (!owned) {
      return reply.code(404).send({ ok: false, error: 'Vídeo no encontrado para esta licencia.' });
    }
    const body = (req.body || {}) as {
      sceneTexts?: unknown;
      scenes?: RemixSceneItem[];
      clips?: ExtractedRemixClip[];
      objective?: string;
    };
    const sceneTexts = Array.isArray(body.sceneTexts)
      ? body.sceneTexts.map((t) => (typeof t === 'string' ? t.trim().slice(0, 400) : '')).filter(Boolean).slice(0, 15)
      : [];
    if (sceneTexts.length === 0) {
      return reply.code(400).send({ ok: false, error: 'Envía al menos una frase en "sceneTexts".' });
    }
    const scenes = Array.isArray(body.scenes) ? body.scenes.slice(0, MAX_REMIX_SCENES) : [];
    const rawClips = Array.isArray(body.clips) ? body.clips.slice(0, 24) : [];
    const clips = rawClips.filter((c) => {
      if (!c || typeof c !== 'object' || typeof c.id !== 'string') return false;
      const stored = stateStore.getAsset(c.id);
      return Boolean(stored && stored.licenseId === rec.licenseId && stored.kind === 'video');
    });
    const objective = typeof body.objective === 'string' ? body.objective.trim().slice(0, 400) : undefined;
    try {
      const llm = getAgentLlm(deps);
      const match = await matchScriptToSourceScenes({
        licenseId: rec.licenseId,
        sceneTexts,
        scenes,
        clips,
        objective,
        llm,
      });
      return { ok: true, ...match };
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'No se pudo vincular el guion con las escenas.'),
      });
    }
  });
}
