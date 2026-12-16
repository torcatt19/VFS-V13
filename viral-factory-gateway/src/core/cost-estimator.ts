// =============================================================================
// USD Unit-Economics Cost Estimator for Paid Providers (JSON2Video, ElevenLabs, Shotstack)
// Keeps free/local actions ($0.00) instant and surfaces clear USD estimates before spend.
// =============================================================================

export type BillableActionKind =
  | 'video_generation'
  | 'image_generation'
  | 'tts'
  | 'composition_export';

export interface CostEstimateInput {
  action: BillableActionKind;
  provider?: string;
  model?: string;
  durationSec?: number;
  textLength?: number;
  renderMode?: 'auto' | 'cloud' | 'ffmpeg_local';
}

export interface CostEstimateResult {
  action: BillableActionKind;
  provider: string;
  paid: boolean;
  requiresConfirmation: boolean;
  estimatedCostUsd: number;
  unitSummaryEs: string;
}

export function estimateActionCostUsd(input: CostEstimateInput): CostEstimateResult {
  const provider = String(input.provider || 'auto').toLowerCase();

  if (input.action === 'video_generation') {
    const model = String(input.model || '');
    const dur = Math.max(2, Math.min(30, Number(input.durationSec) || 5));
    const isLocalFfmpeg =
      provider === 'ffmpeg_local' || model.startsWith('ffmpeg_local/') || model.startsWith('ffmpeg/');
    if (isLocalFfmpeg) {
      return {
        action: 'video_generation',
        provider: 'ffmpeg_local',
        paid: false,
        requiresConfirmation: false,
        estimatedCostUsd: 0,
        unitSummaryEs: `Clip animado local FFmpeg (${dur}s) · $0.00 USD`,
      };
    }
    if (provider === 'remote_gpu' || model.startsWith('remote_gpu/')) {
      return {
        action: 'video_generation',
        provider: 'remote_gpu',
        paid: false,
        requiresConfirmation: false,
        estimatedCostUsd: 0,
        unitSummaryEs: `Clip en tu GPU remota (${dur}s) · el Gateway no cobra; el coste depende de tu servidor`,
      };
    }
    if (provider === 'comfyui' || model.startsWith('comfyui/') || provider === 'openai_compat' || model.startsWith('openai_compat/')) {
      const p = provider === 'openai_compat' || model.startsWith('openai_compat/') ? 'openai_compat' : 'comfyui';
      return {
        action: 'video_generation',
        provider: p,
        paid: false,
        requiresConfirmation: false,
        estimatedCostUsd: 0,
        unitSummaryEs:
          p === 'comfyui'
            ? `Clip en tu servidor ComfyUI (${dur}s) · el Gateway no cobra; el coste depende de tu GPU`
            : `Clip via pasarela compatible (${dur}s) · coste 0 USD segun la fuente (sin verificar)`,
      };
    }
    const catalogPaid = ['openrouter', 'fal', 'wavespeed', 'kling', 'runway', 'luma', 'google_veo', 'minimax', 'pixverse', 'vidu', 'krea'].find((p) => provider === p || model.startsWith(`${p}/`));
    if (catalogPaid) {
      // Precio real dependiente del modelo (0.03-0.60 USD/s en las fuentes): se informa un TECHO conservador.
      // MiniMax publica su tarifa (máx. 0,13 USD/s en H3 2K, 11-dic-2026): se usa ese techo.
      const cost = Number((dur * (catalogPaid === 'minimax' ? 0.13 : 0.6)).toFixed(2));
      return {
        action: 'video_generation',
        provider: catalogPaid,
        paid: true,
        requiresConfirmation: true,
        estimatedCostUsd: cost,
        unitSummaryEs: `Video (${dur}s) en ${catalogPaid} · techo estimado ~$${cost.toFixed(2)} USD (el precio real depende del modelo). Motor de pago: requiere activacion expresa`,
      };
    }
    const isHuggingFace = provider === 'huggingface' || model.startsWith('huggingface/');
    if (isHuggingFace) {
      return {
        action: 'video_generation',
        provider: 'huggingface',
        paid: false,
        requiresConfirmation: false,
        estimatedCostUsd: 0,
        unitSummaryEs: `Clip animado Hugging Face (${dur}s) · $0.00 USD`,
      };
    }
    const isReplicate = provider === 'replicate' || model.startsWith('replicate/');
    const isApiframe = provider === 'apiframe' || model.startsWith('apiframe/');
    const resolvedProvider = isReplicate ? 'replicate' : isApiframe ? 'apiframe' : 'json2video';
    const per5Sec = isApiframe ? 0.12 : isReplicate ? 0.08 : 0.05;
    const cost = Number(((dur / 5) * per5Sec).toFixed(3));
    const providerLabel = isReplicate ? 'Replicate IA' : isApiframe ? 'Apiframe IA' : 'JSON2Video';
    return {
      action: 'video_generation',
      provider: resolvedProvider,
      paid: true,
      requiresConfirmation: true,
      estimatedCostUsd: cost,
      unitSummaryEs: `Video (${dur}s) en ${providerLabel} · costo estimado ~$${cost.toFixed(2)} USD`,
    };
  }

  if (input.action === 'image_generation') {
    return {
      action: 'image_generation',
      provider: provider === 'auto' ? 'json2video' : provider,
      paid: false,
      requiresConfirmation: false,
      estimatedCostUsd: 0,
      unitSummaryEs: 'Generación de imagen vía Stock M3, Replicate Flux o Hugging Face',
    };
  }

  if (input.action === 'tts') {
    const chars = Math.max(1, Number(input.textLength) || 250);
    if (provider === 'edge_tts' || provider === 'local_windows') {
      return {
        action: 'tts',
        provider,
        paid: false,
        requiresConfirmation: false,
        estimatedCostUsd: 0,
        unitSummaryEs: provider === 'edge_tts'
          ? 'Voz Edge TTS Neural gratuita ($0.00 USD)'
          : 'Voz local Windows gratuita ($0.00 USD)',
      };
    }
    if (provider === 'elevenlabs') {
      const cost = Number(Math.max(0.005, (chars / 1000) * 0.22).toFixed(4));
      return {
        action: 'tts',
        provider: 'elevenlabs',
        paid: true,
        requiresConfirmation: true,
        estimatedCostUsd: cost,
        unitSummaryEs: `Voz ElevenLabs (${chars} caracteres) · costo estimado ~$${cost.toFixed(3)} USD`,
      };
    }
    if (provider === 'openai') {
      const cost = Number(Math.max(0.002, (chars / 1000) * 0.015).toFixed(4));
      return {
        action: 'tts',
        provider: 'openai',
        paid: true,
        requiresConfirmation: true,
        estimatedCostUsd: cost,
        unitSummaryEs: `Voz OpenAI TTS (${chars} caracteres) · ~$${cost.toFixed(3)} USD`,
      };
    }
    return {
      action: 'tts',
      provider: provider === 'auto' ? 'edge_tts' : provider,
      paid: false,
      requiresConfirmation: false,
      estimatedCostUsd: 0,
      unitSummaryEs: 'Síntesis de voz gratuita / cuota incluida ($0.00 USD)',
    };
  }

  // composition_export
  if (input.renderMode === 'cloud' || provider === 'shotstack') {
    const dur = Math.max(5, Math.min(300, Number(input.durationSec) || 30));
    // Shotstack HD render ~$0.04 per rendered minute
    const cost = Number(Math.max(0.02, (dur / 60) * 0.04).toFixed(3));
    return {
      action: 'composition_export',
      provider: 'shotstack',
      paid: true,
      requiresConfirmation: true,
      estimatedCostUsd: cost,
      unitSummaryEs: `Render Cloud Shotstack (${Math.round(dur)}s) · costo estimado ~$${cost.toFixed(2)} USD`,
    };
  }

  return {
    action: 'composition_export',
    provider: 'ffmpeg_local',
    paid: false,
    requiresConfirmation: false,
    estimatedCostUsd: 0,
    unitSummaryEs: 'Render local FFmpeg gratuito ($0.00 USD)',
  };
}
