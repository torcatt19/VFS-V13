import type { AiProviderId } from '../core/config.js';
import type { FastifyInstance } from 'fastify';
import { redactSecrets } from '../core/security.js';
import type { AiCompleteRequest } from '../engines/ai/router.js';
import type { ViralSkeleton } from '../engines/ingest/engine.js';
import { buildSmartStockQuery } from '../engines/media/query-smart.js';
import { MAX_EXPORT_DURATION_SEC } from '../engines/render/export-validator.js';
import type { RouteDeps } from './types.js';

export function registerAiRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const { config, auth, aiEngine } = ctx;

  app.post('/v1/pipeline/concept', async (req, reply) => {
    const cost = config.engines.ai.creditCostComplete;
    const body = (req.body || {}) as {
      projectId?: string;
      topic?: string;
      category?: string;
      aspectRatio?: '9:16' | '16:9';
      aiInstruction?: string;
      styleAnchor?: string;
      targetDurationSec?: number;
      tone?: string;
      hookIntensity?: 'soft' | 'medium' | 'extreme';
      pacing?: 'slow' | 'balanced' | 'fast';
      preferredProvider?: AiProviderId | 'auto';
      viralSkeleton?: Partial<ViralSkeleton> | null;
      referenceTitle?: string;
      referenceTranscriptExcerpt?: string;
    };

    const rec = requireLicense(req, reply, 'ai', cost, 'pipeline_concept', {
      projectId: body.projectId,
      estimatedCostUsd: 0,
    });
    if (!rec) return;

    const topic = String(body.topic || body.referenceTitle || '').trim();
    if (topic.length < 3) {
      auth.refundCredits(rec, 'ai', cost, { reason: 'pipeline_concept_invalid_input', projectId: body.projectId });
      return reply.code(400).send({ ok: false, error: 'Proporciona "topic" o "referenceTitle" para crear el concepto.' });
    }

    const targetDur = Math.max(12, Math.min(MAX_EXPORT_DURATION_SEC, Number(body.targetDurationSec) || 55));
    const desiredScenes =
      targetDur >= 36
        ? Math.max(8, Math.min(15, Math.round(targetDur / 4.8)))
        : Math.max(4, Math.min(8, Math.round(targetDur / 3.8)));
    const skeleton = body.viralSkeleton || null;
    const toneLine = body.tone ? `Tono narrativo solicitado: ${body.tone}.` : '';
    const hookLine = body.hookIntensity
      ? `Intensidad del gancho inicial: ${
          body.hookIntensity === 'extreme'
            ? 'extrema (choque inmediato en los primeros 1.5s)'
            : body.hookIntensity === 'soft'
              ? 'suave y narrativa (curiosidad orgánica)'
              : 'directa y contundente'
        }.`
      : '';
    const pacingLine = body.pacing
      ? `Ritmo de cortes entre escenas: ${
          body.pacing === 'fast'
            ? 'muy dinámico (micro-escenas de 3.0s a 4.5s)'
            : body.pacing === 'slow'
              ? 'cinematográfico pausado (micro-escenas de 5.5s a 7.5s)'
              : 'equilibrado de retención (micro-escenas de 4.0s a 6.0s)'
        }.`
      : '';

    const prompt = [
      `Actúa como Director Creativo y Guionista Senior para YouTube/Shorts (${body.aspectRatio || '9:16'}).`,
      `Categoría: ${body.category || 'storytelling'}.`,
      `Tema / Concepto base: ${topic}`,
      toneLine,
      hookLine,
      pacingLine,
      body.aiInstruction ? `Instrucción creativa interna (JAMÁS imprimir en subtítulos): ${body.aiInstruction}` : '',
      body.styleAnchor ? `Ancla de estilo visual fijo: ${body.styleAnchor}` : '',
      skeleton
        ? [
            `ADN Viral extraído por Motor 1:`,
            `- Formato: ${skeleton.formatName || 'Narrativo de alto ritmo'}`,
            `- Patrón de gancho: ${skeleton.hookVerbalPattern || 'Conflicto inmediato sin saludo'}`,
            `- Ritmo de corte estimado: ${skeleton.estimatedCutPaceSec || 3.5}s`,
            `- Fórmula reutilizable: ${skeleton.reusableFormula || ''}`,
          ].join('\n')
        : '',
      body.referenceTranscriptExcerpt ? `Extracto de referencia: ${body.referenceTranscriptExcerpt.slice(0, 600)}` : '',
      `Duración objetivo total: ~${targetDur} segundos (nunca exceder 300s).`,
      `IMPORTANTE: Divide la historia en EXACTAMENTE ${desiredScenes} micro-escenas dinámicas de 4.0s a 6.0s cada una (gancho en escena 1, desarrollo con tensión creciente, datos/pruebas concretas y cierre fuerte).`,
      `En cada escena, "visualPrompt" debe ser una descripción B-roll concreta EN INGLÉS (3 a 6 palabras visuales reales, ej. "neon rain tokyo street night", nunca conceptos abstractos) para buscar clips distintos en cada corte.`,
      'PROHIBIDO usar frases genéricas de relleno ("3 claves reales", "nadie te muestra esto").',
      'Responde SOLO JSON válido con esta estructura exacta:',
      '{"conceptTitle":"...","hookAngle":"...","ctaScreenText":"...","scenes":[{"title":"...","narrativeGoal":"gancho|conflicto|prueba|giro|cierre","narration":"frase hablada concisa de 10-16 palabras","visualPrompt":"concrete 3-5 word english b-roll query","videoMotionPrompt":"movimiento de cámara breve","durationSec":4.8,"motion":"zoom_in|zoom_out|pan_right","transition":"fade|whip|zoom","sfxTag":"boom|whoosh|pop|riser"}]}',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const preferredProvider =
        body.preferredProvider && body.preferredProvider !== 'auto' ? body.preferredProvider : undefined;
      const aiRes = await aiEngine.complete({
        prompt,
        responseFormat: 'json',
        temperature: 0.72,
        maxTokens: 4096,
        preferredProvider,
      });

      const parsed = (aiRes.parsedJson || {}) as {
        conceptTitle?: string;
        hookAngle?: string;
        ctaScreenText?: string;
        scenes?: Array<{
          title?: string;
          narrativeGoal?: string;
          narration?: string;
          visualPrompt?: string;
          videoMotionPrompt?: string;
          durationSec?: number;
          motion?: string;
          transition?: string;
          sfxTag?: string;
        }>;
      };

      if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
        throw new Error('El motor M2 no devolvió escenas estructuradas para el concepto.');
      }

      const defaultGoals = ['Gancho inmediato', 'Conflicto o diagnóstico', 'Prueba visual o revelación', 'Cierre y llamada a la acción'];
      const validMotions = new Set(['zoom_in', 'zoom_out', 'pan_right', 'static']);
      const validTransitions = new Set(['cut', 'whip', 'zoom', 'fade']);
      const enrichedScenes = parsed.scenes.slice(0, 20).map((s, idx) => {
        const smart = buildSmartStockQuery(String(s.visualPrompt || topic));
        const rawMotion = String(s.motion || '').trim();
        const rawTrans = String(s.transition || '').trim();
        return {
          order: idx + 1,
          title: String(s.title || `Escena ${idx + 1}`).trim(),
          narrativeGoal: String(
            s.narrativeGoal || defaultGoals[Math.min(idx, defaultGoals.length - 1)]
          ).trim(),
          narration: String(s.narration || '').trim(),
          visualPrompt: String(s.visualPrompt || smart.translated || topic).trim(),
          smartStockQuery: smart.translated || String(s.visualPrompt || topic).trim(),
          videoMotionPrompt: String(s.videoMotionPrompt || s.visualPrompt || '').trim(),
          durationSec: Math.max(2, Math.min(15, Number(s.durationSec) || 4.8)),
          motion: validMotions.has(rawMotion)
            ? rawMotion
            : idx % 3 === 0
              ? 'zoom_in'
              : idx % 3 === 1
                ? 'pan_right'
                : 'zoom_out',
          transition: validTransitions.has(rawTrans)
            ? rawTrans
            : idx % 2 === 0
              ? 'fade'
              : 'whip',
          sfxTag: String(s.sfxTag || (idx === 0 ? 'boom' : idx % 3 === 0 ? 'pop' : 'whoosh')),
        };
      });

      return {
        ok: true,
        data: {
          provider: aiRes.provider,
          model: aiRes.model,
          conceptTitle: String(parsed.conceptTitle || topic),
          hookAngle: String(parsed.hookAngle || skeleton?.hookVerbalPattern || ''),
          ctaScreenText: String(parsed.ctaScreenText || 'Guarda este flujo para tu próximo video.'),
          scenes: enrichedScenes,
        },
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      };
    } catch (err) {
      auth.refundCredits(rec, 'ai', cost, { reason: 'pipeline_concept_failed', projectId: body.projectId });
      return reply.code(502).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error generando plan creativo.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  app.get('/v1/ai/providers', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    return { ok: true, providers: aiEngine.listProviders() };
  });

  app.post('/v1/ai/complete', async (req, reply) => {
    const cost = config.engines.ai.creditCostComplete;
    const rec = requireLicense(req, reply, 'ai', cost, 'ai_complete');
    if (!rec) return;

    const body = (req.body || {}) as Partial<AiCompleteRequest>;
    if (!body.prompt || typeof body.prompt !== 'string') {
      auth.refundCredits(rec, 'ai', cost, { reason: 'ai_complete_invalid_input' });
      return reply.code(400).send({ ok: false, error: 'Campo "prompt" obligatorio.' });
    }

    try {
      const data = await aiEngine.complete({
        prompt: body.prompt,
        systemPrompt: body.systemPrompt,
        images: Array.isArray(body.images) ? body.images.slice(0, 6) : [],
        responseFormat: body.responseFormat === 'text' ? 'text' : 'json',
        temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
        maxTokens: typeof body.maxTokens === 'number' ? body.maxTokens : undefined,
        preferredProvider: body.preferredProvider,
        model: body.model,
        tier: body.tier,
      });
      return { ok: true, data, creditsRemaining: auth.snapshot(rec).creditsRemaining };
    } catch (err) {
      auth.refundCredits(rec, 'ai', cost, { reason: 'ai_complete_failed' });
      return reply.code(502).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error en Motor IA.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  app.post('/v1/ai/transcribe', async (req, reply) => {
    const cost = config.engines.ai.creditCostTranscribe;
    const rec = requireLicense(req, reply, 'ai', cost, 'ai_transcribe');
    if (!rec) return;

    const body = (req.body || {}) as {
      audioBase64?: string;
      mediaUrl?: string;
      mimeType?: string;
      language?: string;
    };
    if (!body.audioBase64 && !body.mediaUrl) {
      auth.refundCredits(rec, 'ai', cost, { reason: 'ai_transcribe_invalid_input' });
      return reply.code(400).send({ ok: false, error: 'Proporciona audioBase64 o mediaUrl.' });
    }

    try {
      const data = await aiEngine.transcribe(body);
      return { ok: true, data, creditsRemaining: auth.snapshot(rec).creditsRemaining };
    } catch (err) {
      auth.refundCredits(rec, 'ai', cost, { reason: 'ai_transcribe_failed' });
      return reply.code(502).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error al transcribir audio.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });
}
