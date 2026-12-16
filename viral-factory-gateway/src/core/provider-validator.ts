import type { GatewayConfig } from './config.js';
import type { KeyPoolManager } from './key-pool.js';
import { isFfmpegAvailable } from '../engines/render/ffmpeg-local.js';

export type ProviderCheckStatus =
  | 'active'
  | 'not_configured'
  | 'invalid_key'
  | 'quota_exceeded'
  | 'unreachable';

export interface LiveProviderCheckResult {
  id: string;
  label: string;
  engine: 'ingest' | 'ai' | 'media' | 'render';
  kind?: 'api_key' | 'local_runtime';
  configured: boolean;
  status: ProviderCheckStatus;
  latencyMs: number;
  messageEs: string;
  totalKeys?: number;
  availableKeys?: number;
}

async function probeHttp(
  url: string,
  init: RequestInit = {},
  timeoutMs = 7000
): Promise<{ status: ProviderCheckStatus; latencyMs: number; messageEs: string }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - t0;
    if (res.ok) {
      return { status: 'active', latencyMs, messageEs: 'Activo y respondiendo' };
    }
    if (res.status === 401 || res.status === 403) {
      return { status: 'invalid_key', latencyMs, messageEs: 'Llave inválida o sin permiso' };
    }
    if (res.status === 402 || res.status === 429) {
      return { status: 'quota_exceeded', latencyMs, messageEs: 'Sin cuota o saldo agotado' };
    }
    if (res.status === 404 || res.status === 405) {
      // Some endpoints validate auth before returning 404/405 for minimal probes
      return { status: 'active', latencyMs, messageEs: 'Llave aceptada' };
    }
    return { status: 'unreachable', latencyMs, messageEs: `Error temporal (HTTP ${res.status})` };
  } catch {
    return {
      status: 'unreachable',
      latencyMs: Date.now() - t0,
      messageEs: 'Sin respuesta o tiempo agotado',
    };
  }
}

/**
 * Validates all configured .env provider keys using $0 / minimal metadata endpoints.
 * Never returns raw keys or sensitive headers in responses.
 */
export async function validateConfiguredProvidersLive(
  config: GatewayConfig,
  keyPool: KeyPoolManager,
  onlyProviders?: string[]
): Promise<LiveProviderCheckResult[]> {
  const filterSet = Array.isArray(onlyProviders) && onlyProviders.length > 0
    ? new Set(onlyProviders.map((p) => p.toLowerCase()))
    : null;

  const shouldCheck = (id: string) => !filterSet || filterSet.has(id);

  const checks: Array<Promise<LiveProviderCheckResult>> = [];

  const addProbe = (
    id: string,
    label: string,
    engine: LiveProviderCheckResult['engine'],
    key: string | undefined,
    runner: (k: string) => Promise<{ status: ProviderCheckStatus; latencyMs: number; messageEs: string }>
  ) => {
    if (!shouldCheck(id)) return;
    const poolInfo = keyPool.getStatus(id)[0];
    const totalKeys = poolInfo?.totalKeys ?? (key ? 1 : 0);
    const availableKeys = poolInfo?.availableKeys ?? (key ? 1 : 0);

    if (!key) {
      checks.push(
        Promise.resolve({
          id,
          label,
          engine,
          kind: 'api_key',
          configured: false,
          status: 'not_configured',
          latencyMs: 0,
          messageEs: 'No configurado en .env',
          totalKeys: 0,
          availableKeys: 0,
        })
      );
      return;
    }
    checks.push(
      runner(key).then((r) => ({
        id,
        label,
        engine,
        kind: 'api_key',
        configured: true,
        totalKeys,
        availableKeys,
        ...r,
      }))
    );
  };

  // M1 Ingesta
  addProbe('youtube', 'YouTube Data API', 'ingest', config.youtubeDataApiKey || undefined, (k) =>
    probeHttp(
      `https://www.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(k)}`
    )
  );

  // M2 Cerebro IA ($0 GET /models probes)
  const firstKey = (p: string) => keyPool.acquire(p)?.key;

  addProbe('groq', 'Groq', 'ai', firstKey('groq'), (k) =>
    probeHttp('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${k}` } })
  );
  addProbe('sambanova', 'SambaNova', 'ai', firstKey('sambanova'), (k) =>
    probeHttp('https://api.sambanova.ai/v1/models', { headers: { Authorization: `Bearer ${k}` } })
  );
  addProbe('nvidia', 'NVIDIA NIM', 'ai', firstKey('nvidia'), (k) =>
    probeHttp('https://integrate.api.nvidia.com/v1/models', { headers: { Authorization: `Bearer ${k}` } })
  );
  addProbe('huggingface', 'Hugging Face (IA + Visual)', 'ai', firstKey('huggingface'), (k) =>
    probeHttp('https://huggingface.co/api/whoami-v2', { headers: { Authorization: `Bearer ${k}` } })
  );
  addProbe('openrouter', 'OpenRouter', 'ai', firstKey('openrouter'), (k) =>
    probeHttp('https://openrouter.ai/api/v1/auth/key', { headers: { Authorization: `Bearer ${k}` } })
  );
  addProbe('gemini', 'Google Gemini', 'ai', firstKey('gemini'), (k) =>
    probeHttp('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      headers: { 'x-goog-api-key': k },
    })
  );
  addProbe('cerebras', 'Cerebras', 'ai', firstKey('cerebras'), (k) =>
    probeHttp('https://api.cerebras.ai/v1/models', { headers: { Authorization: `Bearer ${k}` } })
  );
  addProbe('mistral', 'Mistral', 'ai', firstKey('mistral'), (k) =>
    probeHttp('https://api.mistral.ai/v1/models', { headers: { Authorization: `Bearer ${k}` } })
  );
  addProbe('deepseek', 'DeepSeek', 'ai', firstKey('deepseek'), (k) =>
    probeHttp('https://api.deepseek.com/v1/models', { headers: { Authorization: `Bearer ${k}` } })
  );
  addProbe('openai', 'OpenAI', 'ai', firstKey('openai'), (k) =>
    probeHttp('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${k}` } })
  );

  // M3 Medios Stock (Pexels, Pixabay, Unsplash, Coverr, Freesound, GIPHY)
  addProbe('pexels', 'Pexels (Video & Photo Stock)', 'media', firstKey('pexels'), (k) =>
    probeHttp('https://api.pexels.com/v1/curated?per_page=1', {
      headers: { Authorization: k },
    })
  );
  addProbe('pixabay', 'Pixabay', 'media', firstKey('pixabay'), (k) =>
    probeHttp(`https://pixabay.com/api/?key=${encodeURIComponent(k)}&q=sky&per_page=3`)
  );
  addProbe('unsplash', 'Unsplash', 'media', firstKey('unsplash'), (k) =>
    probeHttp('https://api.unsplash.com/photos?per_page=1', {
      headers: { Authorization: `Client-ID ${k}` },
    })
  );
  addProbe('coverr', 'Coverr', 'media', firstKey('coverr'), (k) =>
    probeHttp('https://api.coverr.co/videos?page_size=1', {
      headers: { Authorization: `Bearer ${k}` },
    })
  );
  addProbe('freesound', 'Freesound', 'media', firstKey('freesound'), (k) =>
    probeHttp('https://freesound.org/apiv2/search/text/?query=whoosh&page_size=1', {
      headers: { Authorization: `Token ${k}` },
    })
  );
  addProbe('giphy', 'GIPHY', 'media', firstKey('giphy'), (k) =>
    probeHttp(`https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(k)}&limit=1`)
  );

  // M4 Voz, Video y Render
  addProbe('json2video', 'JSON2Video (Render Video v2)', 'render', firstKey('json2video'), async (k) => {
    const t0 = Date.now();
    try {
      const res = await fetch('https://api.json2video.com/v2/movies?project=0000000000', {
        headers: { 'x-api-key': k },
        signal: AbortSignal.timeout(7000),
      });
      const latencyMs = Date.now() - t0;
      if (res.status === 401 || res.status === 403) {
        return { status: 'invalid_key', latencyMs, messageEs: 'Llave JSON2Video inválida' };
      }
      if (res.status === 402 || res.status === 429) {
        return { status: 'quota_exceeded', latencyMs, messageEs: 'Sin cuota en JSON2Video' };
      }
      return { status: 'active', latencyMs, messageEs: 'Llave JSON2Video válida y activa' };
    } catch {
      return { status: 'unreachable', latencyMs: Date.now() - t0, messageEs: 'Sin respuesta de JSON2Video' };
    }
  });

  addProbe('apiframe', 'Apiframe (Kling / Luma / Runway)', 'render', firstKey('apiframe'), async (k) => {
    const t0 = Date.now();
    try {
      const res = await fetch('https://api.apiframe.ai/v2/jobs/00000000-0000-0000-0000-000000000000', {
        headers: { 'X-API-Key': k },
        signal: AbortSignal.timeout(7000),
      });
      const latencyMs = Date.now() - t0;
      if (res.status === 401 || res.status === 403) {
        return { status: 'invalid_key', latencyMs, messageEs: 'Llave Apiframe inválida' };
      }
      if (res.status === 402 || res.status === 429) {
        return { status: 'quota_exceeded', latencyMs, messageEs: 'Sin cuota en Apiframe' };
      }
      return { status: 'active', latencyMs, messageEs: 'Llave Apiframe válida y activa' };
    } catch {
      return { status: 'unreachable', latencyMs: Date.now() - t0, messageEs: 'Sin respuesta de Apiframe' };
    }
  });

  addProbe('replicate', 'Replicate (IA Video / Flux)', 'render', firstKey('replicate'), (k) =>
    probeHttp('https://api.replicate.com/v1/account', {
      headers: { Authorization: `Bearer ${k}` },
    })
  );

  if (shouldCheck('edge_tts')) {
    checks.push(
      (async () => {
        const t0 = Date.now();
        try {
          await fetch('https://speech.platform.bing.com/', {
            method: 'HEAD',
            signal: AbortSignal.timeout(4500),
          });
          return {
            id: 'edge_tts',
            label: 'Edge TTS Neural ($0)',
            engine: 'render',
            kind: 'local_runtime',
            configured: true,
            status: 'active' as ProviderCheckStatus,
            latencyMs: Date.now() - t0,
            messageEs: 'Microsoft Edge TTS neural listo ($0)',
            totalKeys: 1,
            availableKeys: 1,
          };
        } catch {
          return {
            id: 'edge_tts',
            label: 'Edge TTS Neural ($0)',
            engine: 'render',
            kind: 'local_runtime',
            configured: true,
            status: 'unreachable' as ProviderCheckStatus,
            latencyMs: Date.now() - t0,
            messageEs: 'Sin conexión hacia speech.platform.bing.com (usará respaldo Windows)',
            totalKeys: 0,
            availableKeys: 0,
          };
        }
      })()
    );
  }

  addProbe('elevenlabs', 'ElevenLabs TTS', 'render', firstKey('elevenlabs'), (k) =>
    probeHttp('https://api.elevenlabs.io/v1/user/subscription', {
      headers: { 'xi-api-key': k },
    })
  );

  addProbe('shotstack', 'Shotstack Cloud', 'render', firstKey('shotstack'), async (k) => {
    const t0 = Date.now();
    try {
      const stage = encodeURIComponent(config.shotstackStage || 'v1');
      const res = await fetch(`https://api.shotstack.io/${stage}/render/00000000-0000-0000-0000-000000000000`, {
        headers: { 'x-api-key': k },
        signal: AbortSignal.timeout(7000),
      });
      const latencyMs = Date.now() - t0;
      if (res.status === 401 || res.status === 403) {
        return { status: 'invalid_key', latencyMs, messageEs: 'Llave Shotstack inválida' };
      }
      if (res.status === 402 || res.status === 429) {
        return { status: 'quota_exceeded', latencyMs, messageEs: 'Sin cuota en Shotstack' };
      }
      return { status: 'active', latencyMs, messageEs: 'Activo' };
    } catch {
      return { status: 'unreachable', latencyMs: Date.now() - t0, messageEs: 'Sin respuesta de Shotstack' };
    }
  });

  if (shouldCheck('cloudinary')) {
    const hasCloud = Boolean(
      config.cloudinary.cloudName && config.cloudinary.apiKey && config.cloudinary.apiSecret
    );
    if (!hasCloud) {
      checks.push(
        Promise.resolve({
          id: 'cloudinary',
          label: 'Cloudinary',
          engine: 'render',
          configured: false,
          status: 'not_configured',
          latencyMs: 0,
          messageEs: 'No configurado en .env',
          totalKeys: 0,
          availableKeys: 0,
        })
      );
    } else {
      const basicAuth = Buffer.from(`${config.cloudinary.apiKey}:${config.cloudinary.apiSecret}`).toString('base64');
      checks.push(
        probeHttp(`https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudinary.cloudName)}/ping`, {
          headers: { Authorization: `Basic ${basicAuth}` },
        }).then((r) => ({
          id: 'cloudinary',
          label: 'Cloudinary',
          engine: 'render',
          configured: true,
          totalKeys: 1,
          availableKeys: 1,
          ...r,
        }))
      );
    }
  }

  if (shouldCheck('local_windows') && process.platform === 'win32') {
    checks.push(
      Promise.resolve({
        id: 'local_windows',
        label: 'Voz Local Windows ($0)',
        engine: 'render',
        kind: 'local_runtime',
        configured: true,
        status: 'active',
        latencyMs: 1,
        messageEs: 'SAPI TTS listo sin API key ($0)',
        totalKeys: 1,
        availableKeys: 1,
      })
    );
  }

  if (shouldCheck('ffmpeg_local')) {
    checks.push(
      (async () => {
        const t0 = Date.now();
        const ok = await isFfmpegAvailable(config.ffmpegBin);
        return {
          id: 'ffmpeg_local',
          label: 'FFmpeg Local ($0)',
          engine: 'render',
          kind: 'local_runtime',
          configured: true,
          status: ok ? 'active' : 'unreachable',
          latencyMs: Date.now() - t0,
          messageEs: ok
            ? `FFmpeg local listo (${config.ffmpegBin})`
            : `FFmpeg no encontrado (${config.ffmpegBin}). Ajusta FFMPEG_BIN en .env`,
          totalKeys: ok ? 1 : 0,
          availableKeys: ok ? 1 : 0,
        };
      })()
    );
  }

  return Promise.all(checks);
}
