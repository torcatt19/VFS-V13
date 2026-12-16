// Ruta de vídeo GENERATIVO gratis (Kaggle): preparar el paquete (prompts + cuaderno) e importar el .zip de clips generados.
// No cobra créditos (no usa ningún proveedor de pago). Ver engines/render/generative-pack.ts para lo que está y NO está probado.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { resolveFfprobeBin } from '../core/config.js';
import { redactSecrets } from '../core/security.js';
import { ensureTempDirs, LOCAL_UPLOAD_DIR, resolveSafeFile } from '../engines/render/ffmpeg-local.js';
import { buildGenerativeScenes, buildKaggleNotebook, finishClip, probeDurationSec, readClipsFromZip } from '../engines/render/generative-pack.js';
import { planLocalProduction, type LocalMood } from '../engines/render/local-production.js';
import type { RouteDeps } from './types.js';

export function registerGenerativeRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const { config, stateStore } = ctx;

  const planFor = (body: { script?: string; visualMood?: LocalMood | 'auto' }) => planLocalProduction(String(body.script || ''), { mood: body.visualMood });
  const aspectOf = (a: unknown): '9:16' | '16:9' | null => (a === '16:9' ? '16:9' : !a || a === '9:16' ? '9:16' : null);

  app.post('/v1/render/generative/pack', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as { script?: string; visualMood?: LocalMood | 'auto'; aspectRatio?: string; prompts?: unknown };
    const aspect = aspectOf(body.aspectRatio);
    if (!aspect) return reply.code(400).send({ ok: false, error: 'Formato no soportado: usa 9:16 o 16:9.' });
    let plan;
    try { plan = planFor(body); } catch (err) { return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Guion inválido.' }); }
    const overrides = Array.isArray(body.prompts) ? body.prompts.map((p) => (typeof p === 'string' ? p : null)) : [];
    const scenes = buildGenerativeScenes(plan.scenes, aspect, overrides);
    return {
      ok: true,
      scenes: scenes.map(({ index, file, text, visual, needsReview, durationSec, num_frames }) => ({ index, file, text, visual, needsReview, durationSec, frames: num_frames })),
      notebook: buildKaggleNotebook(scenes),
      note: 'Cuaderno sin ejecutar nunca en una GPU. Los prompts salen de un diccionario de temas: revisa los marcados.',
    };
  });

  app.post('/v1/render/generative/import', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as { zipBase64?: string; script?: string; visualMood?: LocalMood | 'auto'; aspectRatio?: string };
    const aspect = aspectOf(body.aspectRatio);
    if (!aspect) return reply.code(400).send({ ok: false, error: 'Formato no soportado: usa 9:16 o 16:9.' });
    let plan;
    try { plan = planFor(body); } catch (err) { return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Guion inválido.' }); }
    if (typeof body.zipBase64 !== 'string' || body.zipBase64.length < 100) return reply.code(400).send({ ok: false, error: 'Falta el .zip de clips (campo zipBase64).' });
    let read;
    try { read = readClipsFromZip(Buffer.from(body.zipBase64, 'base64')); } catch (err) { return reply.code(400).send({ ok: false, error: `No pude leer el .zip: ${err instanceof Error ? err.message : 'error'}` }); }
    if (!read.clips.length) return reply.code(400).send({ ok: false, error: 'El .zip no contiene archivos clip_NN.mp4 válidos.', ignored: read.ignored });

    const size = aspect === '9:16' ? { width: 720, height: 1280 } : { width: 1280, height: 720 };
    const ffprobe = resolveFfprobeBin(config.ffmpegBin);
    ensureTempDirs();
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_gen_'));
    const clips: Array<{ scene: number; url: string; seconds: number; sizeBytes: number }> = [];
    const ignored = [...read.ignored];
    try {
      for (const c of read.clips) {
        if (c.scene < 1 || c.scene > plan.scenes.length) { ignored.push(`${c.name} (el guion tiene ${plan.scenes.length} escenas)`); continue; }
        const raw = path.join(work, c.name);
        fs.writeFileSync(raw, c.data);
        try {
          const inputSec = probeDurationSec(ffprobe, raw, config.ffmpegBin);
          const id = `gen_${crypto.randomBytes(8).toString('hex')}.mp4`;
          const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, id);
          await finishClip(config.ffmpegBin, { inputPath: raw, outputPath: dest, ...size, targetSec: plan.scenes[c.scene - 1].durationSec, inputSec });
          const seconds = probeDurationSec(ffprobe, dest, config.ffmpegBin);
          stateStore.saveAsset({ id, licenseId: rec.licenseId, kind: 'video', provider: 'kaggle_clip', url: `/v1/media/uploads/${id}`, localPath: dest, durationSec: seconds, aspectRatio: aspect, createdAt: new Date().toISOString() });
          clips.push({ scene: c.scene, url: `/v1/media/uploads/${id}`, seconds: Math.round(seconds * 10) / 10, sizeBytes: fs.statSync(dest).size });
        } catch (err) {
          ignored.push(`${c.name} (${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 120)})`);
        }
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
    const have = new Set(clips.map((c) => c.scene));
    const missing = plan.scenes.map((_, i) => i + 1).filter((n) => !have.has(n));
    return { ok: true, clips, missing, ignored, note: 'Clips acabados (30 fps, resolución de salida, nitidez y ping-pong si eran más cortos que la escena).' };
  });
}
