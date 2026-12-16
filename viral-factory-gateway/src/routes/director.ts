// Vía fácil: el usuario da texto + para qué es + dónde lo publica; el director decide todo lo demás y reintenta con rutas
// más seguras si algo falla. Reutiliza POST /v1/render/produce-local (mismo trabajo, mismo estado, mismos créditos y reembolsos).
import { spawnSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { redactSecrets } from '../core/security.js';
import { buildBrief, MAX_ATTEMPTS, PLATFORMS, PURPOSES, routeNames, STRATEGIES, type DirectorInput } from '../engines/render/director.js';
import type { LadderCapabilities } from '../engines/render/scene-media.js';
import { CloudflareTextGenerator } from '../engines/render/text-gen-cloudflare.js';
import { planStoryboard, type Storyboard } from '../engines/render/storyboard.js';
import { auditScript, buildScriptPrompt, buildScriptRepairPrompt, cleanScript, templateScript, validateIdea } from '../engines/render/script-writer.js';
import { purposeById } from '../engines/render/director.js';
import { analyzePastedText, extractDurationSec, wordsForDuration } from '../engines/render/text-intent.js';
import type { RouteDeps } from './types.js';

interface Run { licenseId: string; input: DirectorInput; attempt: number; storyboard?: Storyboard }

export function registerDirectorRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const { jobStore, config } = ctx;
  let textGen: CloudflareTextGenerator | null | undefined;
  const getTextGen = (): CloudflareTextGenerator | null => (textGen === undefined ? (textGen = CloudflareTextGenerator.fromConfig(config.cloudflareAi) ?? null) : textGen);
  const runs = new Map<string, Run>();
  const remember = (jobId: string, run: Run) => {
    runs.set(jobId, run);
    if (runs.size > 300) runs.delete(runs.keys().next().value as string);
  };

  const parseInput = (raw: unknown): DirectorInput => {
    const b = (raw || {}) as Record<string, unknown>;
    return {
      text: String(b.text || ''),
      purpose: String(b.purpose || '') as DirectorInput['purpose'],
      platform: b.platform ? (String(b.platform) as DirectorInput['platform']) : undefined,
      cta: typeof b.cta === 'string' ? b.cta : undefined,
      handle: typeof b.handle === 'string' ? b.handle : undefined,
      voice: b.voice === 'femenina' || b.voice === 'masculina' ? b.voice : 'auto',
      subtitleStyle: ['hormozi', 'minimalist', 'gaming', 'cinema'].includes(String(b.subtitleStyle)) ? (b.subtitleStyle as DirectorInput['subtitleStyle']) : 'auto',
      variants: Array.isArray(b.variants) ? b.variants.slice(0, 15).map((n) => Math.max(0, Math.min(5, Math.floor(Number(n)) || 0))) : undefined,
      videoBudgetUsd: Number(b.videoBudgetUsd) > 0 ? Math.min(50, Number(b.videoBudgetUsd)) : undefined,
      visualStyle: b.visualStyle === 'stickman' ? 'stickman' : 'auto',
    };
  };

  async function readCaps(authorization: string | undefined): Promise<LadderCapabilities> {
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/render/produce-local/capabilities', headers: { authorization: authorization || '' } });
      const j = res.json() as { capabilities?: { aiVideo?: { available?: boolean }; aiImage?: { available?: boolean }; stock?: { available?: boolean }; stickman?: { available?: boolean } } };
      const c = j.capabilities;
      return { aiVideo: !!c?.aiVideo?.available, aiImage: !!c?.aiImage?.available, stock: c?.stock?.available !== false, stickman: !!c?.stickman?.available };
    } catch {
      return { aiVideo: false, aiImage: false, stock: false };
    }
  }

  app.get('/v1/director/presets', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    return { ok: true, purposes: PURPOSES.map(({ id, label, hint, defaultPlatform, example, cta }) => ({ id, label, hint, defaultPlatform, example, cta })), platforms: PLATFORMS, maxAttempts: MAX_ATTEMPTS };
  });

  app.post('/v1/director/brief', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    try {
      const screened = screenText(parseInput(req.body));
      if ('error' in screened) return reply.code(422).send({ ok: false, ...screened.error });
      const caps = await readCaps(req.headers.authorization);
      const brief = buildBrief(screened.input, caps, 1);
      return { ok: true, sceneTexts: brief.sceneTexts, scenes: brief.plan.scenes.length, totalDurationSec: brief.plan.totalDurationSec, aspectRatio: brief.aspectRatio, routes: brief.routes, agents: brief.agents, upgrades: brief.upgrades };
    } catch (err) {
      return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Texto inválido.' });
    }
  });

  /**
   * v14.2: lo pegado en «Tengo el texto» puede ser una ORDEN («Hazme un vídeo de 30 s sobre…»), no lo que se dice.
   * Instrucciones puras → 422 con la idea para escribir el guion (no se narra nada). Mezcla → se quitan las órdenes.
   */
  function screenText(input: DirectorInput): { input: DirectorInput; removed: string[] } | { error: { code: 'LOOKS_LIKE_INSTRUCTIONS'; error: string; idea?: string; targetDurationSec?: number; instructions: string[] } } {
    const intent = analyzePastedText(input.text);
    if (intent.kind === 'instructions') {
      return { error: { code: 'LOOKS_LIKE_INSTRUCTIONS', error: 'Lo que pegaste parecen instrucciones para hacer el vídeo, no el texto que se va a decir. No lo leeré en voz alta: usa «Solo tengo una idea» y escribo el guion por ti.', ...(intent.idea ? { idea: intent.idea } : {}), ...(intent.targetDurationSec ? { targetDurationSec: intent.targetDurationSec } : {}), instructions: intent.instructions.slice(0, 8) } };
    }
    if (intent.kind === 'mixed') return { input: { ...input, text: intent.narration }, removed: intent.instructions };
    return { input, removed: [] };
  }

  async function launch(req: Parameters<typeof requireLicense>[0], reply: Parameters<typeof requireLicense>[1], licenseId: string, input: DirectorInput, attempt: number, previousError?: string, previous?: Run) {
    const screened = screenText(input);
    if ('error' in screened) return reply.code(422).send({ ok: false, ...screened.error, attempt });
    input = screened.input;
    let brief;
    try {
      const caps = await readCaps(req.headers.authorization);
      const first = buildBrief(input, caps, attempt); // solo para conocer las frases de cada escena
      // El plan visual se calcula una vez por vídeo y se reutiliza en los reintentos (no gasta cupo de IA de texto otra vez).
      const storyboard = previous?.storyboard && previous.storyboard.shots.length >= first.sceneTexts.length
        ? previous.storyboard
        : await planStoryboard(getTextGen(), first.sceneTexts, String(input.purpose));
      brief = buildBrief(input, caps, attempt, storyboard);
    } catch (err) {
      return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Texto inválido.' });
    }
    const res = await app.inject({
      method: 'POST',
      url: '/v1/render/produce-local',
      headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json' },
      payload: { ...brief.body, ...(input.videoBudgetUsd && attempt === 1 ? { videoBudgetUsd: input.videoBudgetUsd } : {}), idempotencyKey: `dir_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}_a${attempt}` },
    });
    const out = res.json() as { ok?: boolean; job?: { id: string }; error?: string };
    if (res.statusCode >= 400 || !out.job?.id) {
      return reply.code(res.statusCode >= 400 ? res.statusCode : 502).send({ ok: false, error: out.error || 'No se pudo iniciar la producción.', attempt });
    }
    remember(out.job.id, { licenseId, input, attempt, storyboard: brief.storyboard });
    const cleaned = screened.removed.length ? [{ agent: 'guionista' as const, text: `Quité ${screened.removed.length} ${screened.removed.length === 1 ? 'frase que era una instrucción' : 'frases que eran instrucciones'} para el programa; no se leerán: «${screened.removed.join(' ').slice(0, 160)}».` }] : [];
    // El agente de calidad anuncia qué herramientas del registro usará (solo las disponibles en este PC).
    const smoothTool = ctx.toolRunner.pick('interpolate_video'), upTool = ctx.toolRunner.pick('upscale_image');
    const toolNote = smoothTool || upTool ? [{ agent: 'calidad' as const, text: `Herramientas listas: ${[smoothTool ? `suavizado de clips IA (${smoothTool.name})` : '', upTool ? `ampliación de imágenes IA (${upTool.name})` : ''].filter(Boolean).join(' y ')}. Solo las uso si el clip va a menos de 24 fps o la imagen es pequeña.` }] : [];
    const agents = [...cleaned, ...toolNote, ...(previousError ? [{ agent: 'productor' as const, text: `El intento ${attempt - 1} no salió bien (${previousError.slice(0, 140)}). Cambio a: ${brief.strategy.label}.` }, ...brief.agents] : brief.agents)];
    return { ok: true, jobId: out.job.id, attempt, maxAttempts: MAX_ATTEMPTS, storyboard: { source: brief.storyboard.source, model: brief.storyboard.model, style: brief.storyboard.style, subject: brief.storyboard.subject, note: brief.storyboard.note, shots: brief.storyboard.shots.map((x) => x.prompt) }, strategy: brief.strategy.label, sceneTexts: brief.sceneTexts, scenes: brief.plan.scenes.length, totalDurationSec: brief.plan.totalDurationSec, routes: brief.routes, agents, upgrades: brief.upgrades };
  }

  app.post('/v1/director/produce', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    return launch(req, reply, rec.licenseId, parseInput(req.body), 1);
  });

  /**
   * Reintento con una ruta más segura: solo si el trabajo falló o si el control de calidad lo marcó como defectuoso.
   * No depende de la memoria del Gateway: el Studio reenvía lo que pidió (`input`) y el intento (`attempt`); si el Gateway sí
   * recuerda la producción, manda su registro. Así el encadenado sobrevive a un reinicio del Gateway a mitad de producción.
   */
  app.post('/v1/director/retry', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as { jobId?: unknown; input?: unknown; attempt?: unknown };
    const jobId = String(body.jobId || '');
    const job = jobStore.get(jobId);
    if (!job) return reply.code(404).send({ ok: false, error: 'No encuentro esa producción (¿se borró el historial del Gateway?). Vuelve a crearla.' });
    if (job.licenseId !== rec.licenseId) return reply.code(404).send({ ok: false, error: 'No encuentro esa producción.' });
    const known = runs.get(jobId);
    if (known && known.licenseId !== rec.licenseId) return reply.code(404).send({ ok: false, error: 'No encuentro esa producción.' });
    const clientAttempt = Number.isFinite(Number(body.attempt)) ? Math.floor(Number(body.attempt)) : 0;
    const attempt = known?.attempt ?? clientAttempt;
    const input = known?.input ?? (body.input ? parseInput(body.input) : undefined);
    if (!input || attempt < 1) return reply.code(409).send({ ok: false, error: 'Faltan los datos para reintentar: vuelve a crear el vídeo.' });
    const qcFlags = ((job as { qc?: { flags?: unknown[] } }).qc?.flags ?? (job.result as { qc?: { flags?: unknown[] } } | undefined)?.qc?.flags ?? []) as unknown[];
    const defective = job.status === 'completed' && qcFlags.length > 0;
    if (job.status !== 'failed' && !defective) return reply.code(409).send({ ok: false, error: 'Ese vídeo no necesita reintento.' });
    if (attempt >= STRATEGIES.length) return reply.code(409).send({ ok: false, exhausted: true, error: 'Ya se agotaron las rutas de respaldo.' });
    const why = job.status === 'failed' ? redactSecrets(String(job.error || 'fallo sin detalle')) : 'el control de calidad detectó un clip vacío, negro o congelado';
    return launch(req, reply, rec.licenseId, input, attempt + 1, why, known);
  });

  /** «Qué puede hacer tu equipo hoy»: semáforos en lenguaje llano y qué hacer para activar lo que falta. No cobra ni llama a proveedores. */
  app.get('/v1/director/health', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    const caps = await readCaps(req.headers.authorization);
    let keyed = { pexels: false, pixabay: false };
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/render/produce-local/capabilities', headers: { authorization: req.headers.authorization || '' } });
      const k = (res.json() as { capabilities?: { stock?: { keyedSources?: { pexels?: boolean; pixabay?: boolean } } } }).capabilities?.stock?.keyedSources;
      keyed = { pexels: !!k?.pexels, pixabay: !!k?.pixabay };
    } catch { /* se queda en false */ }
    const ff = spawnSync(config.ffmpegBin, ['-version'], { timeout: 5000 });
    const ffOk = ff.status === 0;
    type Item = { id: string; label: string; status: 'ok' | 'warn' | 'off'; detail: string; howTo?: string };
    const items: Item[] = [
      ffOk
        ? { id: 'montaje', label: 'Montaje de vídeo (FFmpeg)', status: 'ok', detail: 'Listo: armar escenas, subtítulos y música.' }
        : { id: 'montaje', label: 'Montaje de vídeo (FFmpeg)', status: 'off', detail: 'No encuentro FFmpeg: sin él no se puede crear ningún vídeo.', howTo: 'Revisa FFMPEG_BIN en el .env del Gateway (ruta a ffmpeg.exe).' },
      caps.stock
        ? { id: 'archivo', label: 'Vídeos reales de archivo', status: keyed.pexels || keyed.pixabay ? 'ok' : 'warn', detail: keyed.pexels || keyed.pixabay ? 'Con claves gratuitas de Pexels/Pixabay.' : 'Sin claves: solo fuentes abiertas (necesitan Internet) y con menos variedad.', howTo: keyed.pexels || keyed.pixabay ? undefined : 'Crea claves gratuitas en Pexels y Pixabay y ponlas en el .env (PEXELS_API_KEY, PIXABAY_API_KEY).' }
        : { id: 'archivo', label: 'Vídeos reales de archivo', status: 'off', detail: 'No disponible ahora.', howTo: 'Revisa tu conexión a Internet.' },
      caps.aiImage
        ? { id: 'imagen_ia', label: 'Imágenes IA con movimiento', status: 'ok', detail: 'Cloudflare (cupo diario) o FLUX gratis de Hugging Face.' }
        : { id: 'imagen_ia', label: 'Imágenes IA con movimiento', status: 'off', detail: 'No conectado (o cupo del día agotado).', howTo: 'Crea una cuenta gratuita de Cloudflare y pon CLOUDFLARE_ACCOUNT_ID y CLOUDFLARE_API_TOKEN en el .env del Gateway.' },
      caps.aiVideo
        ? { id: 'video_ia', label: 'Vídeo generado por IA', status: 'ok', detail: 'GPU gratuita de Hugging Face (LTX-Video, Wan 2.2) u otro motor conectado. La cuota de GPU gratis es diaria: si se agota, uso imagen IA o archivo.' }
        : { id: 'video_ia', label: 'Vídeo generado por IA', status: 'off', detail: 'Ningún motor de vídeo IA disponible ahora.', howTo: 'Revisa la conexión a Internet (los Spaces gratuitos de Hugging Face la necesitan) o usa Kaggle desde «Modo avanzado».' },
      caps.stickman
        ? { id: 'stickman', label: 'Animación de palitos (Stickman Video Director)', status: 'ok', detail: 'Instalado en tu PC: explicaciones con un personaje de palitos, gratis y sin Internet.' }
        : { id: 'stickman', label: 'Animación de palitos (Stickman Video Director)', status: 'warn', detail: 'No instalado todavía.', howTo: 'Ejecuta «Instalar Stickman.bat» en la carpeta del proyecto y reinicia el Gateway.' },
      getTextGen()
        ? { id: 'guion_ia', label: 'Guion con IA a partir de una idea', status: 'ok', detail: 'Usa la IA de texto de Cloudflare (mismas credenciales).' }
        : { id: 'guion_ia', label: 'Guion con IA a partir de una idea', status: 'warn', detail: 'Sin IA de texto: «Solo tengo una idea» da un borrador de plantilla.', howTo: 'Las mismas credenciales de Cloudflare activan también esto.' },
      process.platform === 'win32'
        ? { id: 'voz', label: 'Voz', status: 'ok', detail: 'Voz neuronal de Edge (con Internet) y voz de Windows como respaldo.' }
        : { id: 'voz', label: 'Voz', status: 'warn', detail: 'Voz neuronal de Edge si hay Internet; en este sistema no hay voz local de respaldo.' },
    ];
    const routes = routeNames(caps);
    const best = routes[0];
    return {
      ok: true,
      items,
      routes,
      summary: ffOk ? (routes.length > 1 ? `Hoy tu equipo puede usar: ${routes.join(', ')}. Lo mejor disponible: ${best}.` : 'Hoy tu equipo solo puede hacer vídeos con tarjetas animadas de texto. Mira abajo cómo mejorarlo gratis.') : 'Falta el montaje de vídeo (FFmpeg): todavía no se puede crear nada.',
    };
  });

  /** «Solo tengo una idea»: guion con IA de texto gratuita (Cloudflare) o, si no hay/falla, una plantilla genérica etiquetada. No cobra créditos. */
  app.post('/v1/director/script', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    const b = (req.body || {}) as { idea?: unknown; purpose?: unknown; durationSec?: unknown };
    const v = validateIdea(b.idea);
    if (!v.ok) return reply.code(400).send({ ok: false, error: v.error });
    const purpose = purposeById(b.purpose);
    if (!purpose) return reply.code(400).send({ ok: false, error: 'Elige para qué es el vídeo.' });
    const askedSec = Number(b.durationSec) >= 5 && Number(b.durationSec) <= 600 ? Math.round(Number(b.durationSec)) : extractDurationSec(v.idea);
    const gen = getTextGen();
    let reason = gen ? '' : 'La IA de texto no está conectada (faltan CLOUDFLARE_ACCOUNT_ID y CLOUDFLARE_API_TOKEN en el .env del Gateway).';
    if (gen) {
      try {
        const { system, user } = buildScriptPrompt(v.idea, purpose.id, askedSec);
        const maxChars = askedSec ? Math.max(900, wordsForDuration(askedSec) * 7) : 900;
        let text = cleanScript(await gen.generate(system, user, { model: gen.planningModel, temperature: 0.7 }), Math.min(2400, maxChars));
        if (text) {
          let audit = auditScript(text, purpose.id);
          if (!audit.ok && gen.remaining() > 0) {
            const repair = buildScriptRepairPrompt(v.idea, purpose.id, text, audit.issues, askedSec);
            const fixed = cleanScript(await gen.generate(repair.system, repair.user, { model: gen.planningModel, temperature: 0.5 }), Math.min(2400, maxChars));
            if (fixed) {
              const fixedAudit = auditScript(fixed, purpose.id);
              if (fixedAudit.ok) {
                text = fixed;
                audit = fixedAudit;
              } else {
                audit = fixedAudit;
              }
            }
          }
          if (!audit.ok) {
            reason = `El guion generado no superó el control de calidad (${audit.issues.join('; ')}).`;
            text = null;
          }
        }
        if (text) return { ok: true, source: 'ia', text, ...(askedSec ? { durationSec: askedSec } : {}), note: `Escrito por una IA de texto gratuita a partir de tu idea${askedSec ? `, ajustado a unos ${askedSec} s` : ''}. Léelo y edítalo antes de crear el vídeo.`, remainingToday: gen.remaining() };
        if (!reason) reason = 'La IA devolvió algo que no se pudo usar como guion.';
      } catch (err) {
        reason = redactSecrets(err instanceof Error ? err.message : 'fallo de la IA de texto');
      }
    }
    return { ok: true, source: 'plantilla', text: templateScript(v.idea, purpose.id), note: `Borrador genérico de plantilla (${reason}). Edítalo con tus propias palabras: no es un guion final.` };
  });
}
