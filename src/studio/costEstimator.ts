import type { RenderMode } from './types.ts';

export type PaidActionType =
  | 'video_generation'
  | 'image_generation'
  | 'tts'
  | 'composition_export';

export interface ClientCostEstimate {
  action: PaidActionType;
  provider: string;
  model?: string;
  estimatedUsd: number;
  estimatedCredits: number;
  isPaid: boolean;
  label: string;
  detail: string;
}

export function formatUsd(amount: number): string {
  if (amount <= 0) return '$0.00 USD';
  if (amount < 0.01) return `~$${amount.toFixed(4)} USD`;
  return `~$${amount.toFixed(2)} USD`;
}

export function estimateClientActionCost(params: {
  action: PaidActionType;
  provider?: string;
  model?: string;
  durationSec?: number;
  textChars?: number;
  renderMode?: RenderMode;
  cloudReady?: boolean;
  ttsPaidActive?: boolean;
}): ClientCostEstimate {
  const durationSec = Math.max(1, Math.min(300, Number(params.durationSec) || 5));

  if (params.action === 'video_generation') {
    const model = params.model || 'json2video/v2/text-to-video';
    const reqProvider = String(params.provider || '').toLowerCase();
    const modelLower = model.toLowerCase();
    const isLocalFfmpeg =
      reqProvider === 'ffmpeg_local' || modelLower.startsWith('ffmpeg_local/') || modelLower.startsWith('ffmpeg/');
    if (isLocalFfmpeg) {
      return {
        action: 'video_generation',
        provider: 'ffmpeg_local',
        model,
        estimatedUsd: 0,
        estimatedCredits: 0,
        isPaid: false,
        label: 'Generar clip MP4 local (FFmpeg 9.1)',
        detail: `Render local animado en tu PC (${durationSec}s) · $0.00 USD.`,
      };
    }
    const isHuggingFace = reqProvider === 'huggingface' || modelLower.startsWith('huggingface/');
    if (isHuggingFace) {
      return {
        action: 'video_generation',
        provider: 'huggingface',
        model,
        estimatedUsd: 0,
        estimatedCredits: 0,
        isPaid: false,
        label: 'Generar clip animado (Hugging Face + FFmpeg)',
        detail: `Síntesis gratuita en Hugging Face + animación local (${durationSec}s) · $0.00 USD.`,
      };
    }
    // Agregadores del catálogo y adaptadores directos: mismo TECHO conservador que el Gateway (cost-estimator.ts).
    const ceilingProvider = ['openrouter', 'fal', 'wavespeed', 'kling', 'runway', 'luma', 'google_veo', 'minimax', 'pixverse', 'vidu', 'krea'].find(
      (p) => reqProvider === p || modelLower.startsWith(`${p}/`)
    );
    if (ceilingProvider) {
      const estimatedUsd = Number((durationSec * (ceilingProvider === 'minimax' ? 0.13 : 0.6)).toFixed(2));
      return {
        action: 'video_generation',
        provider: ceilingProvider,
        model,
        estimatedUsd,
        estimatedCredits: 10,
        isPaid: true,
        label: `Generar vídeo con ${ceilingProvider} (de pago)`,
        detail: `Techo estimado ~$${estimatedUsd.toFixed(2)} USD para ${durationSec}s; el precio real depende del modelo.`,
      };
    }
    const isReplicate = reqProvider === 'replicate' || modelLower.startsWith('replicate/');
    const isApiframe = reqProvider === 'apiframe' || modelLower.startsWith('apiframe/');
    const per5s = isApiframe ? 0.12 : isReplicate ? 0.08 : 0.05;
    const multiplier = Math.max(1, durationSec / 5);
    const estimatedUsd = Number((per5s * multiplier).toFixed(4));
    const providerLabel =
      reqProvider === 'auto'
        ? 'Auto (JSON2Video / Apiframe / Replicate / FFmpeg)'
        : isApiframe
          ? 'Apiframe IA'
          : isReplicate
            ? 'Replicate IA'
            : 'JSON2Video';
    return {
      action: 'video_generation',
      provider: providerLabel,
      model,
      estimatedUsd,
      estimatedCredits: 10,
      isPaid: true,
      label: `Generar video MP4 (${providerLabel})`,
      detail: `Modelo ${model.split('/').slice(-2).join('/')} · ${durationSec}s en ${providerLabel}.`,
    };
  }

  if (params.action === 'image_generation') {
    return {
      action: 'image_generation',
      provider: 'M3 Smart Stock',
      estimatedUsd: 0,
      estimatedCredits: 0,
      isPaid: false,
      label: 'Auto-visual HD en M3 (Pexels / Pixabay / Unsplash)',
      detail: 'Búsqueda visual gratuita en Pexels, Pixabay, Coverr, Unsplash, Wikimedia y NASA ($0.00 USD).',
    };
  }

  if (params.action === 'tts') {
    const provider = (params.provider || 'auto').toLowerCase();
    const chars = Math.max(1, Number(params.textChars) || 400);
    if (provider === 'elevenlabs') {
      const estimatedUsd = Number(((chars / 1000) * 0.18).toFixed(4));
      return {
        action: 'tts',
        provider: 'ElevenLabs',
        estimatedUsd,
        estimatedCredits: 3,
        isPaid: true,
        label: 'Sintetizar narración con ElevenLabs',
        detail: `${chars} caracteres de guion en ElevenLabs TTS.`,
      };
    }
    if (provider === 'openai') {
      const estimatedUsd = Number(((chars / 1000) * 0.015).toFixed(4));
      return {
        action: 'tts',
        provider: 'OpenAI TTS',
        estimatedUsd,
        estimatedCredits: 3,
        isPaid: true,
        label: 'Sintetizar narración con OpenAI TTS',
        detail: `${chars} caracteres de guion en OpenAI TTS.`,
      };
    }
    if (provider === 'edge_tts') {
      return {
        action: 'tts',
        provider: 'Edge TTS Neural',
        estimatedUsd: 0,
        estimatedCredits: 0,
        isPaid: false,
        label: 'Sintetizar voz Edge TTS Neural ($0)',
        detail: `${chars} caracteres usando voz neuronal gratuita Edge TTS ($0.00 USD).`,
      };
    }
    if (provider === 'local_windows') {
      return {
        action: 'tts',
        provider: 'Voz Local Windows',
        estimatedUsd: 0,
        estimatedCredits: 0,
        isPaid: false,
        label: 'Sintetizar voz local gratuita en Windows',
        detail: `${chars} caracteres usando voz local del sistema ($0.00 USD).`,
      };
    }
    if (provider === 'gemini') {
      return {
        action: 'tts',
        provider: 'Gemini TTS',
        estimatedUsd: 0,
        estimatedCredits: 3,
        isPaid: false,
        label: 'Sintetizar narración con Gemini TTS',
        detail: `${chars} caracteres usando nivel gratuito / cuota Gemini.`,
      };
    }
    if (params.ttsPaidActive) {
      const estimatedUsd = Number(((chars / 1000) * 0.05).toFixed(4));
      return {
        action: 'tts',
        provider: 'Auto TTS (Edge / Windows / Gemini / OpenAI)',
        estimatedUsd,
        estimatedCredits: 3,
        isPaid: true,
        label: 'Sintetizar voz real del guion (M4 TTS)',
        detail: `${chars} caracteres. El Gateway prioriza el proveedor TTS configurado en tu .env.`,
      };
    }
    return {
      action: 'tts',
      provider: 'Auto TTS (Edge Neural / Windows $0)',
      estimatedUsd: 0,
      estimatedCredits: 0,
      isPaid: false,
      label: 'Sintetizar voz real del guion (M4 TTS)',
      detail: `${chars} caracteres vía Edge TTS Neural o voz local Windows ($0.00 USD).`,
    };
  }

  // composition_export
  const useCloud =
    params.renderMode === 'cloud' ||
    (params.renderMode === 'auto' && Boolean(params.cloudReady));

  if (!useCloud) {
    return {
      action: 'composition_export',
      provider: 'FFmpeg Local',
      estimatedUsd: 0,
      estimatedCredits: 0,
      isPaid: false,
      label: 'Exportación MP4 local gratuita (FFmpeg)',
      detail: 'Se renderiza en tu propia PC sin costo en dólares ni créditos cloud.',
    };
  }

  const minutes = Math.max(0.25, durationSec / 60);
  const estimatedUsd = Number((minutes * 0.2).toFixed(4));
  return {
    action: 'composition_export',
    provider: 'Shotstack / Cloudinary Cloud',
    estimatedUsd,
    estimatedCredits: 5,
    isPaid: true,
    label: 'Exportación MP4 en la Nube',
    detail: `Duración total ${Math.round(durationSec)}s en motor Cloud (Shotstack/Cloudinary).`,
  };
}
