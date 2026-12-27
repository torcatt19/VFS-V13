import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadGatewayConfig, resolveFfprobeBin } from './core/config.js';
import {
  assertAllowedIngestUrl,
  assertAllowedMediaProxyUrl,
  assertSafeBinaryPath,
  isAllowedOrigin,
  isPrivateOrLoopbackHost,
  redactSecrets,
} from './core/security.js';
import { KeyPoolManager } from './core/key-pool.js';
import { AiRouterEngine, extractJsonFromModelOutput } from './engines/ai/router.js';
import {
  classifySocialUrl,
  computeChannelOutliers,
  detectPeakClips,
  parseYouTubeTimedTextXml,
} from './engines/ingest/engine.js';
import { buildSmartStockQuery } from './engines/media/query-smart.js';
import {
  MAX_EXPORT_DURATION_SEC,
  sanitizeWatermarkHandle,
  validateExportProject,
} from './engines/render/export-validator.js';
import {
  buildLocalFfmpegArgs,
  buildViralAssSubtitles,
  synthesizeAmbientMusicWav,
  synthesizeSfxWav,
} from './engines/render/ffmpeg-local.js';
import { appendVisualStyleAnchor, buildRemotionCompatibleComposition, resolveDualRenderTarget } from './engines/render/router.js';
import { probeMediaWithMediabunny } from './engines/render/mediabunny-probe.js';
import { buildJson2VideoMoviePayload, JSON2VIDEO_MODELS } from './engines/render/video-gen-adapter.js';
import { estimateActionCostUsd } from './core/cost-estimator.js';
import { validateConfiguredProvidersLive } from './core/provider-validator.js';
import {
  buildSilentWavBuffer,
  computeWavDurationSec,
  concatUniformPcmWavs,
  escapeXmlForSsml,
  estimateWordTimings,
  mapRateToWindowsSapi,
  parseEdgeWordBoundaryMetadata,
  wrapPcm16ToWavIfNeeded,
} from './engines/render/tts-engine.js';
import { buildGatewayApp } from './app.js';

function makeTestConfig() {
  return loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: 'vf_test_token_123:pro:100',
    ADMIN_API_KEY: 'super_admin_secret_456',
    WEBHOOK_SECRET: 'hook_secret_789',
    GROQ_API_KEYS: 'gsk_TestKeyOne11111111,gsk_TestKeyTwo22222222',
    PEXELS_API_KEYS: 'pexels_test_key_123456',
    PIXABAY_API_KEYS: 'pixabay_test_key_123456',
    UNSPLASH_ACCESS_KEYS: 'unsplash_test_key_123456',
    GIPHY_API_KEY: 'giphy_test_key_123456',
    JSON2VIDEO_API_KEYS: 'j2v_test_key_123456,j2v_test_key_654321',
    REPLICATE_API_KEYS: 'r8_test_key_123456',
    // Las pruebas con motores de pago SIMULADOS activan el interruptor global y envían costApproval por petición.
    VF_ALLOW_PAID_VIDEO_ENGINES: '1',
  });
}

test('Security: blocks private IPs, localhost, and non-allowlisted proxy hosts; allows Pexels/Pixabay/Unsplash/GIPHY/Replicate', () => {
  assert.equal(isPrivateOrLoopbackHost('127.0.0.1'), true);
  assert.equal(isPrivateOrLoopbackHost('169.254.169.254'), true);
  assert.equal(isPrivateOrLoopbackHost('10.0.0.5'), true);
  assert.equal(isPrivateOrLoopbackHost('cdn.pixabay.com'), false);

  assert.throws(() => assertAllowedMediaProxyUrl('http://169.254.169.254/latest/meta-data/'));
  assert.throws(() => assertAllowedMediaProxyUrl('https://evil.example.com/file.mp4'));
  assert.doesNotThrow(() => assertAllowedMediaProxyUrl('https://images.pexels.com/photos/1/test.jpg'));
  assert.doesNotThrow(() => assertAllowedMediaProxyUrl('https://replicate.delivery/pbxt/test.mp4'));
  assert.doesNotThrow(() => assertAllowedMediaProxyUrl('https://cdn.pixabay.com/video/test.mp4'));
  assert.doesNotThrow(() => assertAllowedMediaProxyUrl('https://media.giphy.com/media/abc/giphy.gif'));

  assert.throws(() => assertAllowedIngestUrl('http://localhost:8080/video'));
  assert.doesNotThrow(() => assertAllowedIngestUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
});

test('Security: CORS allows configured Chrome extension ID, local loopback ports, and rejects unknown origins', () => {
  assert.equal(
    isAllowedOrigin('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], [], false),
    true
  );
  assert.equal(
    isAllowedOrigin('chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], [], true),
    false
  );
  assert.equal(
    isAllowedOrigin('chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', ['your_chrome_extension_id_here'], [], true),
    true
  );
  assert.equal(
    isAllowedOrigin('http://127.0.0.1:5173', ['your_chrome_extension_id_here'], ['http://localhost:3000'], false),
    true
  );
  assert.equal(
    isAllowedOrigin('https://attacker.com', ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], [], false),
    false
  );
  assert.equal(
    isAllowedOrigin('https://attacker.com', ['your_chrome_extension_id_here'], ['http://localhost:3000'], true),
    false
  );

  // Local non-test config defaults to vf_dev_local_token when LICENSE_TOKENS is omitted
  const devCfg = loadGatewayConfig({ NODE_ENV: 'development', PORT: '8787' });
  assert.equal(devCfg.licenses.length, 1);
  assert.equal(devCfg.licenses[0].token, 'vf_dev_local_token');
});

test('KeyPoolManager: round-robin rotation and cooldown failover', () => {
  const pool = new KeyPoolManager({ groq: ['key_one_1234', 'key_two_5678'] });
  const a = pool.acquire('groq');
  const b = pool.acquire('groq');
  assert.equal(a?.key, 'key_one_1234');
  assert.equal(b?.key, 'key_two_5678');

  pool.recordFailure('groq', 0, 429);
  const c = pool.acquire('groq');
  assert.equal(c?.key, 'key_two_5678');

  pool.resetProvider('groq');
  assert.equal(pool.getStatus('groq')[0].availableKeys, 2);
});

test('Motor 1: classifies URLs and parses long video captions without cutting duration', () => {
  const ytShort = classifySocialUrl('https://www.youtube.com/shorts/abc123XYZ00');
  assert.equal(ytShort.platform, 'youtube');
  assert.equal(ytShort.kind, 'video');

  const ytChan = classifySocialUrl('https://www.youtube.com/@MrBeast');
  assert.equal(ytChan.kind, 'channel');

  const xml = `
    <transcript>
      <text start="0.0" dur="3.5">¿Sabías los errores ocultos de iluminación nocturna?</text>
      <text start="620.0" dur="5.0">En el minuto diez vemos el resultado completo del experimento.</text>
    </transcript>
  `;
  const segs = parseYouTubeTimedTextXml(xml);
  assert.equal(segs.length, 2);
  assert.equal(segs[1].start, 620);

  // M1 handles 1-hour video peaks without truncating
  const peaks = detectPeakClips(segs, 3600, 3);
  assert.ok(peaks.length >= 1);

  const { medianViews, videos } = computeChannelOutliers([
    { videoId: '1', title: 'Normal A', url: 'https://youtu.be/1', thumbnailUrl: '', views: 1000, durationSec: 20 },
    { videoId: '2', title: 'Normal B', url: 'https://youtu.be/2', thumbnailUrl: '', views: 1200, durationSec: 20 },
    { videoId: '3', title: 'Viral Outlier', url: 'https://youtu.be/3', thumbnailUrl: '', views: 15000, durationSec: 20 },
  ]);
  assert.equal(medianViews, 1200);
  assert.equal(videos[0].isOutlier, true);
});

test('Motor 2: extracts clean JSON from fenced or thinking-wrapped model output', () => {
  const parsed = extractJsonFromModelOutput('<think>razonando...</think>\n```json\n{"titulo":"Hook Pro","ok":true,}\n```');
  assert.deepEqual(parsed, { titulo: 'Hook Pro', ok: true });
});

test('Motor 3 Smart Query: translates Spanish concepts to 2-3 English visual words and blocks ambiguous noise', () => {
  const res1 = buildSmartStockQuery('ciudad nocturna en tokio con luces de neón');
  assert.equal(res1.valid, true);
  assert.equal(res1.translated, 'city night tokyo');
  assert.ok(res1.tokens.length <= 3);

  const res2 = buildSmartStockQuery('tokio noche neon');
  assert.equal(res2.valid, true);
  assert.equal(res2.translated, 'tokyo night neon');

  const blocked = buildSmartStockQuery('video viral intro claves reales');
  assert.equal(blocked.valid, false);
});

test('Motor 4 Validators: enforces 300s cap, blocks filler templates, blocks API keys in watermark, and appends style anchor', () => {
  assert.equal(MAX_EXPORT_DURATION_SEC, 300);

  // Watermark rejects API keys and accepts @usuario
  assert.equal(sanitizeWatermarkHandle('sk_live_1234567890abcdef', true).valid, false);
  assert.equal(sanitizeWatermarkHandle('gsk_abc1234567890123456', true).valid, false);
  assert.equal(sanitizeWatermarkHandle('creador_pro', true).sanitized, '@creador_pro');
  assert.equal(sanitizeWatermarkHandle('sk_ignored_when_off', false).sanitized, '');

  // Rejects > 300s export
  const tooLong = validateExportProject({
    title: 'Long export',
    aspectRatio: '16:9',
    subtitleStyle: 'hormozi',
    scriptSource: 'm2_ai',
    scenes: Array.from({ length: 12 }, (_, i) => ({
      id: `s${i}`,
      order: i + 1,
      narration: 'Escena documental real sobre arquitectura moderna.',
      durationSec: 30,
      mediaUrl: 'https://cdn.pixabay.com/video/sample.mp4',
      mediaKind: 'video' as const,
    })),
  });
  assert.equal(tooLong.valid, false);
  assert.ok(tooLong.errors.some((e) => /300s|5 minutos/i.test(e)));

  // Rejects banned filler text
  const filler = validateExportProject({
    title: 'Filler',
    aspectRatio: '9:16',
    subtitleStyle: 'minimalist',
    scriptSource: 'm2_ai',
    scenes: [
      {
        id: 's1',
        order: 1,
        narration: '3 claves reales para crecer hoy',
        durationSec: 3,
        mediaUrl: 'https://cdn.pixabay.com/video/sample.mp4',
        mediaKind: 'video',
      },
    ],
  });
  assert.equal(filler.valid, false);

  // Rejects AI instruction leaked into screenText
  const leaked = validateExportProject({
    title: 'Leaked',
    aspectRatio: '9:16',
    subtitleStyle: 'cinema',
    scriptSource: 'm2_ai',
    aiPrompt: 'Crea un guion de misterio oscuro con cortes rápidos cada 2 segundos',
    scenes: [
      {
        id: 's1',
        order: 1,
        narration: 'En 1994 desapareció un edificio entero.',
        screenText: 'Crea un guion de misterio oscuro con cortes rápidos cada 2 segundos',
        durationSec: 3,
        mediaUrl: 'https://cdn.pixabay.com/video/sample.mp4',
        mediaKind: 'video',
      },
    ],
  });
  assert.equal(leaked.valid, false);

  // Dual render target resolution
  assert.equal(resolveDualRenderTarget('auto', true, false), 'shotstack');
  assert.equal(resolveDualRenderTarget('auto', false, false), 'ffmpeg_local');
  assert.equal(resolveDualRenderTarget('ffmpeg_local', true, true), 'ffmpeg_local');
  assert.equal(resolveDualRenderTarget('cloud', false, false), 'ffmpeg_local', 'nube sin llaves → exporta gratis en local, sin error');
  assert.equal(resolveDualRenderTarget('cloud', true, false), 'shotstack');

  // Visual style anchor
  const anchored = appendVisualStyleAnchor('rainy rooftop skyline', 'Anime oscuro 90s');
  assert.ok(anchored.includes('Anime oscuro 90s'));
});

test('Fastify Gateway HTTP integration: health, Pexels + Replicate + EdgeTTS enabled, export 300s enforcement, upload, and webhook', async () => {
  const { app } = await buildGatewayApp(makeTestConfig());

  try {
    const healthRes = await app.inject({ method: 'GET', url: '/v1/health' });
    assert.equal(healthRes.statusCode, 200);
    const health = healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.maxExportDurationSec, 300);
    assert.equal(health.engines.media.providers.pexels, true);
    assert.equal(health.engines.media.providers.giphy, true);
    assert.equal(health.engines.render.providers.json2video, true);
    assert.equal(health.engines.render.providers.replicate, true);
    assert.equal(health.engines.render.providers.edgeTts, true);
    assert.equal(health.engines.render.capabilities.videoGeneration, true);
    assert.equal(health.engines.render.capabilities.mediabunnyProbe, true);
    assert.equal(health.engines.render.capabilities.remotionSchema, true);

    // Smart query endpoint
    const smartRes = await app.inject({
      method: 'GET',
      url: '/v1/media/smart-query?q=ciudad%20nocturna%20tokio%20neon',
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.equal(smartRes.statusCode, 200);
    assert.equal(smartRes.json().translated, 'city night tokyo');

    // Export route rejects >300s payload with 400
    const badExport = await app.inject({
      method: 'POST',
      url: '/v1/render/export',
      headers: { authorization: 'Bearer vf_test_token_123' },
      payload: {
        title: 'Excedido',
        aspectRatio: '9:16',
        subtitleStyle: 'hormozi',
        scriptSource: 'm2_ai',
        watermarkEnabled: true,
        watermarkHandle: 'sk_leaked_token_123456',
        scenes: [
          {
            id: 's1',
            order: 1,
            narration: 'Escena 1 real',
            durationSec: 40,
            mediaUrl: 'https://cdn.pixabay.com/video/a.mp4',
            mediaKind: 'video',
          },
        ],
      },
    });
    assert.equal(badExport.statusCode, 400);
    assert.match(badExport.json().error, /Marca de agua bloqueada/i);

    // Local image upload + retrieval
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    ).toString('base64');
    const upRes = await app.inject({
      method: 'POST',
      url: '/v1/media/upload',
      headers: { authorization: 'Bearer vf_test_token_123' },
      payload: { base64: tinyPng, mimeType: 'image/png', filename: 'scene1.png' },
    });
    assert.equal(upRes.statusCode, 200);
    const assetUrl = upRes.json().asset.url;
    assert.match(assetUrl, /^\/v1\/media\/uploads\/up_/);

    const getUp = await app.inject({
      method: 'GET',
      url: assetUrl,
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.equal(getUp.statusCode, 200);
    assert.equal(getUp.headers['content-type'], 'image/png');

    // Webhook HMAC check still passes
    const hookPayload = JSON.stringify({ request_id: 'req_1', status: 'completed' });
    const sig = crypto.createHmac('sha256', 'hook_secret_789').update(hookPayload).digest('hex');
    const okHook = await app.inject({
      method: 'POST',
      url: '/v1/render/webhooks/fal',
      headers: {
        'content-type': 'application/json',
        'x-vf-signature': `sha256=${sig}`,
      },
      payload: hookPayload,
    });
    assert.equal(okHook.statusCode, 200);
  } finally {
    await app.close();
  }
});

test('KeyPoolManager: HTTP error classification never poisons keys on 400/422 and respects 429 Retry-After', () => {
  const pool = new KeyPoolManager({ json2video: ['j2v_key_alpha_1111', 'j2v_key_beta_2222'] });

  // 400 / 422 client validation errors must NEVER cool down the API key or trip circuit breaker
  const c400 = pool.recordFailure('json2video', 0, 400);
  const c422 = pool.recordFailure('json2video', 0, 422);
  assert.equal(c400, 'client_input');
  assert.equal(c422, 'client_input');
  assert.equal(pool.getStatus('json2video')[0].availableKeys, 2);
  assert.equal(pool.getStatus('json2video')[0].circuitState, 'CLOSED');

  // 429 respects explicit Retry-After
  const before429 = Date.now();
  const c429 = pool.recordFailure('json2video', 0, 429, 12);
  assert.equal(c429, 'rate_limit');
  assert.equal(pool.getStatus('json2video')[0].availableKeys, 1);
  assert.ok(pool.getStatus('json2video')[0].slots[0].cooldownUntil >= before429 + 11_000);

  // 401 auth failure cools down for 5 minutes
  const before401 = Date.now();
  const c401 = pool.recordFailure('json2video', 1, 401);
  assert.equal(c401, 'auth_or_billing');
  assert.ok(pool.getStatus('json2video')[0].slots[1].cooldownUntil >= before401 + 290_000);
});

test('Json2VideoAdapter + Credits + Idempotency + Cancel + Persistence across Gateway restart', async () => {
  const tmpState = path.join(os.tmpdir(), `vf-state-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);

  const originalFetch = globalThis.fetch;
  let pollCount = 0;
  let j2vSubmitCalls = 0;
  const seenApiKeys: string[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();

    // Verify exact JSON2Video v2 movie submission contract
    if (url === 'https://api.json2video.com/v2/movies' && method === 'POST') {
      j2vSubmitCalls += 1;
      const headers = (init?.headers || {}) as Record<string, string>;
      const apiKey = headers['x-api-key'] || '';
      assert.match(apiKey, /^j2v_test_key_/);
      seenApiKeys.push(apiKey);
      const sentBody = JSON.parse(String(init?.body || '{}')) as {
        resolution?: string;
        scenes?: Array<{ duration?: number; elements?: Array<Record<string, unknown>> }>;
      };
      assert.ok(sentBody.resolution);
      assert.ok(Array.isArray(sentBody.scenes) && sentBody.scenes.length === 1);
      assert.ok(Array.isArray(sentBody.scenes[0].elements) && sentBody.scenes[0].elements.length >= 1);

      const projectId = `j2v_proj_${j2vSubmitCalls}`;
      return new Response(
        JSON.stringify({
          success: true,
          project: projectId,
          timestamp: '2026-12-04T00:00:00.000Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.startsWith('https://api.json2video.com/v2/movies?project=j2v_proj_1') && method === 'GET') {
      const headers = (init?.headers || {}) as Record<string, string>;
      assert.match(headers['x-api-key'] || '', /^j2v_test_key_/);
      pollCount += 1;
      if (pollCount === 1) {
        return new Response(
          JSON.stringify({
            success: true,
            movie: {
              project: 'j2v_proj_1',
              status: 'rendering',
              message: 'Rendering scene 1/1 in JSON2Video',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          movie: {
            project: 'j2v_proj_1',
            status: 'done',
            message: 'Movie rendered successfully',
            url: 'https://assets.json2video.com/clients/demo/clip_real_output.mp4',
            size: 2450120,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: `Unexpected URL in test mock: ${url}` }), { status: 500 });
  }) as typeof fetch;

  const { app: app1 } = await buildGatewayApp(makeTestConfig(), { stateFilePath: tmpState });
  let createdJobId = '';

  try {
    // 1. Models endpoint lists active JSON2Video presets
    const modelsRes = await app1.inject({
      method: 'GET',
      url: '/v1/render/video/models',
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.equal(modelsRes.statusCode, 200);
    assert.ok(modelsRes.json().models.some((m: { provider: string }) => m.provider === 'json2video'));

    // 2. Image-to-video missing imageUrl/src returns 400 and refunds credits (100 -> 100)
    const badI2v = await app1.inject({
      method: 'POST',
      url: '/v1/render/video',
      headers: { authorization: 'Bearer vf_test_token_123' },
      payload: {
        costApproval: { provider: 'json2video', maxUsd: 5 },
        model: 'json2video/v2/image-to-video',
        prompt: 'Slow cinematic zoom on rainy street',
        aspectRatio: '9:16',
        durationSec: 5,
      },
    });
    assert.equal(badI2v.statusCode, 400);
    const usageAfterBad = await app1.inject({
      method: 'GET',
      url: '/v1/account/usage',
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.equal(usageAfterBad.json().account.creditsRemaining, 100);

    // 3. JSON2Video Job + Idempotency-Key deduplication (charged ONLY ONCE: 100 -> 90)
    const idemKey = 'idem_j2v_clip_001';
    const v1 = await app1.inject({
      method: 'POST',
      url: '/v1/render/video',
      headers: { authorization: 'Bearer vf_test_token_123', 'idempotency-key': idemKey },
      payload: {
        costApproval: { provider: 'json2video', maxUsd: 5 },
        prompt: 'Rainy neon alley in Tokyo with slow dolly forward',
        styleAnchor: '35mm anamorphic cinema still',
        aspectRatio: '9:16',
        duration: 6,
      },
    });
    assert.equal(v1.statusCode, 202);
    createdJobId = v1.json().job.id;
    assert.equal(v1.json().job.kind, 'video_generation');
    assert.equal(v1.json().job.provider, 'json2video');
    assert.equal(v1.json().creditsRemaining, 90);

    // Duplicate call with same Idempotency-Key returns same job without double billing or second submit
    const v1Dup = await app1.inject({
      method: 'POST',
      url: '/v1/render/video',
      headers: { authorization: 'Bearer vf_test_token_123', 'idempotency-key': idemKey },
      payload: {
        prompt: 'Rainy neon alley in Tokyo with slow dolly forward',
        aspectRatio: '9:16',
        duration: 6,
      },
    });
    assert.equal(v1Dup.statusCode, 200);
    assert.equal(v1Dup.json().idempotent, true);
    assert.equal(v1Dup.json().job.id, createdJobId);
    assert.equal(j2vSubmitCalls, 1);

    // 4. Poll job: rendering -> done with video URL + persisted asset
    const p1 = await app1.inject({
      method: 'GET',
      url: `/v1/render/jobs/${createdJobId}`,
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.equal(p1.json().job.status, 'processing');
    assert.ok(p1.json().job.logs.some((l: string) => /Rendering scene/i.test(l)));

    const p2 = await app1.inject({
      method: 'GET',
      url: `/v1/render/jobs/${createdJobId}`,
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.equal(p2.json().job.status, 'completed');
    assert.equal(p2.json().job.outputUrl, 'https://assets.json2video.com/clients/demo/clip_real_output.mp4');

    // 5. Submit second video job & cancel it -> rotates key & refunds 10 credits (90 -> 80 -> 90)
    const v2 = await app1.inject({
      method: 'POST',
      url: '/v1/render/video',
      headers: { authorization: 'Bearer vf_test_token_123' },
      payload: {
        costApproval: { provider: 'json2video', maxUsd: 5 },
        prompt: 'Cancelable drone shot over mountains',
        resolution: 'full-hd',
        duration: 5,
      },
    });
    assert.equal(v2.statusCode, 202);
    assert.notEqual(seenApiKeys[0], seenApiKeys[1], 'Should rotate across comma-separated JSON2VIDEO_API_KEYS');
    const cancelJobId = v2.json().job.id;

    const cancelRes = await app1.inject({
      method: 'POST',
      url: `/v1/render/jobs/${cancelJobId}/cancel`,
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.equal(cancelRes.statusCode, 200);
    assert.equal(cancelRes.json().job.status, 'cancelled');
    assert.equal(cancelRes.json().creditsRemaining, 90);
  } finally {
    await app1.close();
  }

  // 6. Restart Gateway pointing to the SAME state file -> verify jobs, credits, assets & ledger survived!
  const { app: app2 } = await buildGatewayApp(makeTestConfig(), { stateFilePath: tmpState });
  try {
    const usage2 = await app2.inject({
      method: 'GET',
      url: '/v1/account/usage',
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.equal(usage2.json().account.creditsRemaining, 90);

    const jobs2 = await app2.inject({
      method: 'GET',
      url: '/v1/render/jobs',
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.ok(jobs2.json().jobs.some((j: { id: string }) => j.id === createdJobId));

    const assets2 = await app2.inject({
      method: 'GET',
      url: '/v1/render/assets',
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.ok(
      assets2.json().assets.some((a: { url: string }) => a.url === 'https://assets.json2video.com/clients/demo/clip_real_output.mp4')
    );

    const ledger2 = await app2.inject({
      method: 'GET',
      url: '/v1/account/ledger',
      headers: { authorization: 'Bearer vf_test_token_123' },
    });
    assert.ok(ledger2.json().ledger.some((e: { delta: number }) => e.delta > 0));
  } finally {
    await app2.close();
    globalThis.fetch = originalFetch;
    try {
      fs.unlinkSync(tmpState);
    } catch {
      // ignore cleanup
    }
  }
});

test('End-to-End Audiovisual Production Flow: M1 ViralSkeleton -> M2 Concept/Scenes -> Upload -> TTS -> Real FFmpeg MP4 Export', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs');
  const { execFileSync } = await import('node:child_process');

  // Verify ffmpeg is available locally for real binary MP4 export verification
  let hasFfmpeg = false;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    hasFfmpeg = true;
  } catch {
    hasFfmpeg = false;
  }

  const tmpState = path.join(os.tmpdir(), `vf-e2e-state-${Date.now()}.json`);
  const originalFetch = globalThis.fetch;

  // Generate a tiny real silent WAV audio file (1 second) so FFmpeg muxing uses genuine decodable audio!
  const sampleRate = 8000;
  const numSamples = sampleRate;
  const wavBuf = Buffer.alloc(44 + numSamples * 2);
  wavBuf.write('RIFF', 0);
  wavBuf.writeUInt32LE(36 + numSamples * 2, 4);
  wavBuf.write('WAVE', 8);
  wavBuf.write('fmt ', 12);
  wavBuf.writeUInt32LE(16, 16);
  wavBuf.writeUInt16LE(1, 20);
  wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(sampleRate, 24);
  wavBuf.writeUInt32LE(sampleRate * 2, 28);
  wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34);
  wavBuf.write('data', 36);
  wavBuf.writeUInt32LE(numSamples * 2, 40);

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // Mock M2 Groq completion for /v1/pipeline/concept
    if (url.includes('api.groq.com/openai/v1/chat/completions')) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  conceptTitle: 'Retención real en 3 segundos',
                  ctaScreenText: 'Guarda este sistema para tu próximo video.',
                  scenes: [
                    {
                      order: 1,
                      title: 'Gancho nocturno',
                      narration: 'El ochenta por ciento se va antes del segundo tres.',
                      visualPrompt: 'tokio noche lluvia neon',
                      smartStockQuery: 'tokyo night neon',
                      videoMotionPrompt: 'Slow dolly push through neon street',
                      durationSec: 2,
                      sfxTag: 'boom',
                    },
                    {
                      order: 2,
                      title: 'Solución real',
                      narration: 'Corta el plano al compás de la voz y usa subtítulos limpios.',
                      visualPrompt: 'estudio creador edicion',
                      smartStockQuery: 'creator desk studio',
                      videoMotionPrompt: 'Smooth pan across editing monitors',
                      durationSec: 2,
                      sfxTag: 'whoosh',
                    },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 180, completion_tokens: 120 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // Mock M4 Gemini TTS returning real decodable PCM L16 audio (wrapped cleanly to WAV)
    if (url.includes('generativelanguage.googleapis.com')) {
      const pcm24 = Buffer.alloc(24000 * 2 * 1.6, 0);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/L16;rate=24000',
                      data: pcm24.toString('base64'),
                    },
                  },
                ],
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      );
    }

    return new Response(JSON.stringify({ error: `Unexpected external call: ${url}` }), { status: 500 });
  }) as typeof fetch;

  const cfg = loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: 'vf_test_token_123:pro:200',
    ADMIN_API_KEY: 'super_admin_secret_456',
    WEBHOOK_SECRET: 'hook_secret_789',
    GROQ_API_KEYS: 'gsk_TestKeyOne11111111',
    GEMINI_API_KEYS: 'AIzaE2eGeminiTtsKey123456',
    JSON2VIDEO_API_KEYS: 'j2v_test_key_123456',
  });

  const { app } = await buildGatewayApp(cfg, { stateFilePath: tmpState });
  try {
    // Stage 1 -> Stage 2: M1 ViralSkeleton feeds M2 Creative Concept Pipeline
    const conceptRes = await app.inject({
      method: 'POST',
      url: '/v1/pipeline/concept',
      headers: { authorization: 'Bearer vf_test_token_123' },
      payload: {
        topic: 'Cómo mejorar la retención en Shorts',
        category: 'storytelling',
        aspectRatio: '9:16',
        viralSkeleton: {
          formatName: 'Retención 3-Segundos',
          hookVerbalPattern: 'Dato concreto de abandono + giro visual',
          estimatedCutPaceSec: 2.0,
          reusableFormula: 'Hook -> Causa -> Regla -> CTA',
        },
      },
    });
    assert.equal(conceptRes.statusCode, 200);
    const conceptData = conceptRes.json().data;
    assert.equal(conceptData.scenes.length, 2);
    assert.equal(conceptData.scenes[0].smartStockQuery, 'tokyo night rain');

    // Stage 3: Upload real valid PNG image asset for the scenes
    const tinyPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const upRes = await app.inject({
      method: 'POST',
      url: '/v1/media/upload',
      headers: { authorization: 'Bearer vf_test_token_123' },
      payload: { base64: tinyPng, mimeType: 'image/png', filename: 'scene_frame.png' },
    });
    assert.equal(upRes.statusCode, 200);
    const uploadedImageUrl = upRes.json().asset.url;

    // Stage 4: Synthesize real M4 TTS voiceover persisted to disk with word sync (Gemini TTS)
    const ttsRes = await app.inject({
      method: 'POST',
      url: '/v1/render/tts',
      headers: { authorization: 'Bearer vf_test_token_123' },
      payload: {
        provider: 'gemini',
        text: conceptData.scenes.map((s: { narration: string }) => s.narration).join(' '),
      },
    });
    assert.equal(ttsRes.statusCode, 200);
    const ttsData = ttsRes.json().data;
    assert.ok(ttsData.audioBase64.length > 20);
    assert.match(ttsData.audioUrl, /^\/v1\/media\/uploads\/tts_/);
    assert.ok(Array.isArray(ttsData.words) && ttsData.words.length >= 6);

    // Stage 5: Real FFmpeg local MP4 composition export
    if (hasFfmpeg) {
      const exportRes = await app.inject({
        method: 'POST',
        url: '/v1/render/export',
        headers: {
          authorization: 'Bearer vf_test_token_123',
          'idempotency-key': 'e2e_export_mp4_001',
        },
        payload: {
          title: conceptData.conceptTitle,
          aspectRatio: '9:16',
          subtitleStyle: 'hormozi',
          renderMode: 'ffmpeg_local',
          scriptSource: 'm2_ai',
          ctaText: conceptData.ctaScreenText,
          watermarkEnabled: true,
          watermarkHandle: '@viralfactory',
          voiceAudioUrl: ttsData.audioUrl,
          scenes: conceptData.scenes.map((s: { order: number; narration: string; durationSec: number }) => ({
            id: `sc-${s.order}`,
            order: s.order,
            narration: s.narration,
            durationSec: s.durationSec,
            mediaUrl: uploadedImageUrl,
            mediaKind: 'image',
            kenBurns: false,
          })),
        },
      });
      assert.ok(exportRes.statusCode === 200 || exportRes.statusCode === 202);
      const exportJobId = exportRes.json().job.id;

      // Poll until local FFmpeg finishes encoding the real MP4
      let finalJob: { status: string; outputUrl?: string; error?: string } = exportRes.json().job;
      // La exportación vertical mide y corrige la sonoridad en una segunda pasada: hasta 60 s.
      for (let i = 0; i < 240 && (finalJob.status === 'queued' || finalJob.status === 'processing'); i++) {
        await new Promise((r) => setTimeout(r, 250));
        const stRes = await app.inject({
          method: 'GET',
          url: `/v1/render/jobs/${exportJobId}`,
          headers: { authorization: 'Bearer vf_test_token_123' },
        });
        finalJob = stRes.json().job;
      }

      assert.equal(finalJob.status, 'completed', `FFmpeg export failed: ${finalJob.error || 'unknown'}`);
      assert.match(String(finalJob.outputUrl), /^\/v1\/render\/jobs\/.+\/download$/);

      // Download the real MP4 binary and inspect ISO BMFF header ('ftyp')
      const dlRes = await app.inject({
        method: 'GET',
        url: String(finalJob.outputUrl),
        headers: { authorization: 'Bearer vf_test_token_123' },
      });
      assert.equal(dlRes.statusCode, 200);
      assert.equal(dlRes.headers['content-type'], 'video/mp4');
      assert.ok(dlRes.rawPayload.byteLength > 1000, 'Exported MP4 must be a real non-empty video file');
      assert.ok(dlRes.rawPayload.includes(Buffer.from('ftyp')), 'Exported binary must contain MP4 ftyp box');
    }
  } finally {
    await app.close();
    globalThis.fetch = originalFetch;
    try {
      fs.unlinkSync(tmpState);
    } catch {
      // ignore cleanup
    }
  }
});

test('Complemento regressions: video-vs-image guard, Media HTTP error taxonomy (no fake 429), and restart credit refund', async () => {
  const tmpState = path.join(os.tmpdir(), `vf_comp_reg_${Date.now()}.json`);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('api.unsplash.com/search/photos')) {
      return new Response('Internal server error', { status: 500 });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const cfg = loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: 'vf_reg_token:pro:100',
    ADMIN_API_KEY: 'reg_admin',
    WEBHOOK_SECRET: 'reg_webhook',
    JSON2VIDEO_API_KEYS: 'j2v_reg_key_123456',
    UNSPLASH_ACCESS_KEYS: 'unsplash_reg_key_1',
  });

  const { app, ctx } = await buildGatewayApp(cfg, { stateFilePath: tmpState });
  try {
    // 1) Video-vs-image guard: requesting video on /v1/render/generate without video model MUST NOT silently run Flux image
    const guardRes = await app.inject({
      method: 'POST',
      url: '/v1/render/generate',
      headers: { authorization: 'Bearer vf_reg_token' },
      payload: {
        provider: 'fal',
        payload: { mediaType: 'video', prompt: 'Ocean waves' },
      },
    });
    assert.ok(guardRes.statusCode >= 400);
    assert.match(guardRes.json().error, /\/v1\/render\/video/i);
    // Credits must be refunded immediately on rejected input
    const acctAfterGuard = await app.inject({
      method: 'GET',
      url: '/v1/account/usage',
      headers: { authorization: 'Bearer vf_reg_token' },
    });
    assert.equal(acctAfterGuard.json().account.creditsRemaining, 100);

    // 2) Media engine HTTP 500 must NOT be misrecorded as 429 rate_limit
    await ctx.mediaEngine.search({
      query: 'neon night city',
      type: 'photo',
      sources: ['unsplash'],
      smartTranslate: false,
    });
    const unsplashStatus = ctx.keyPool.getStatus('unsplash')[0].slots[0];
    assert.equal(unsplashStatus.lastErrorCategory, 'upstream_server', 'HTTP 500 must classify as upstream_server, never rate_limit (429)');

    // 3) Simulate an interrupted ffmpeg_local job persisted to disk before crash, then restart Gateway -> must fail AND refund credits!
    const licRec = ctx.auth.authenticateBearer('Bearer vf_reg_token')!;
    ctx.auth.consumeCredits(licRec, 'render', 10, { reason: 'render_export_test', jobId: 'job_render_interrupted1' });
    const interruptedJob = ctx.jobStore.create({
      engine: 'render',
      kind: 'composition_export',
      provider: 'ffmpeg_local',
      licenseId: licRec.licenseId,
      creditCost: 10,
    });
    ctx.jobStore.update(interruptedJob.id, { status: 'processing', progress: 40 });
    assert.equal(ctx.auth.snapshot(licRec).creditsRemaining, 90);

    await app.close();

    // Restart Gateway on the same disk state file
    const { app: app2 } = await buildGatewayApp(cfg, { stateFilePath: tmpState });
    try {
      const recJobRes = await app2.inject({
        method: 'GET',
        url: `/v1/render/jobs/${interruptedJob.id}`,
        headers: { authorization: 'Bearer vf_reg_token' },
      });
      assert.equal(recJobRes.statusCode, 200);
      assert.equal(recJobRes.json().job.status, 'failed');
      assert.equal(recJobRes.json().job.creditsRefunded, true);

      const acctAfterRestart = await app2.inject({
        method: 'GET',
        url: '/v1/account/usage',
        headers: { authorization: 'Bearer vf_reg_token' },
      });
      assert.equal(acctAfterRestart.json().account.creditsRemaining, 100, 'Interrupted local FFmpeg job must auto-refund credits on restart');
    } finally {
      await app2.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
    try {
      fs.unlinkSync(tmpState);
    } catch {
      // ignore cleanup
    }
  }
});

test('Production polish: /v1/projects CRUD persistence, /v1/render/estimate USD, /v1/health/providers, SFX mixing & security guards', async () => {
  // 1) Binary path hardening + secret redaction
  assert.equal(assertSafeBinaryPath('ffmpeg'), 'ffmpeg');
  assert.throws(() => assertSafeBinaryPath('ffmpeg; rm -rf /'), /no permitidos|inválida/i);
  const redacted = redactSecrets('err key=gsk_abc12345678901234567890 Authorization: Bearer vf_secret_1234567890');
  assert.ok(!redacted.includes('gsk_abc12345678901234567890'));
  assert.ok(!redacted.includes('vf_secret_1234567890'));

  // 2) SFX WAV synthesis + FFmpeg adelay/amix filter graph
  const tmpSfx = path.join(os.tmpdir(), `vf_sfx_boom_${Date.now()}.wav`);
  try {
    synthesizeSfxWav('boom', tmpSfx);
    const boomWav = fs.readFileSync(tmpSfx);
    assert.equal(boomWav.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.ok(boomWav.byteLength > 1000);
  } finally {
    try {
      fs.unlinkSync(tmpSfx);
    } catch {
      // ignore
    }
  }
  const ffArgs = buildLocalFfmpegArgs({
    inputFiles: [
      { filePath: '/tmp/sc1.jpg', kind: 'image', durationSec: 3, kenBurns: true, motion: 'zoom_in', caption: 'Escena uno' },
      { filePath: '/tmp/sc2.jpg', kind: 'image', durationSec: 3, kenBurns: true, motion: 'pan_right', caption: 'Escena dos' },
    ],
    sfxEvents: [
      { filePath: '/tmp/sfx_boom.wav', startMs: 0 },
      { filePath: '/tmp/sfx_whoosh.wav', startMs: 3000 },
    ],
    musicVolume: 0.2,
    outputPath: '/tmp/out.mp4',
    aspectRatio: '9:16',
    subtitleStyle: 'hormozi',
    watermarkHandle: '@viralfactory',
  });
  const filterIdx = ffArgs.indexOf('-filter_complex');
  assert.ok(filterIdx >= 0);
  const filterGraph = ffArgs[filterIdx + 1];
  assert.match(filterGraph, /adelay=3000\|3000/);
  assert.match(filterGraph, /amix=inputs=2/);

  // 3) Gateway endpoints: /v1/projects CRUD + disk reload, /v1/render/estimate, /v1/health/providers
  const tmpState = path.join(os.tmpdir(), `vf_polish_${Date.now()}.json`);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('api.groq.com/openai/v1/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'llama-3' }] }), { status: 200 });
    }
    if (url.includes('api.unsplash.com/photos')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const cfg = loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: 'vf_polish_token:pro:500',
    ADMIN_API_KEY: 'polish_admin_secret',
    WEBHOOK_SECRET: 'polish_webhook_secret',
    GROQ_API_KEYS: 'gsk_PolishLiveKey12345678',
    UNSPLASH_ACCESS_KEYS: 'unsplash_polish_key_1234',
  });

  const { app } = await buildGatewayApp(cfg, { stateFilePath: tmpState });
  const auth = { authorization: 'Bearer vf_polish_token' };
  try {
    // Cost estimator: local FFmpeg = $0, fal.ai video > $0
    const freeEst = await app.inject({
      method: 'POST',
      url: '/v1/render/estimate',
      headers: auth,
      payload: { action: 'composition_export', renderMode: 'ffmpeg_local', durationSec: 45 },
    });
    assert.equal(freeEst.statusCode, 200);
    assert.equal(freeEst.json().estimate.estimatedCostUsd, 0);
    assert.equal(freeEst.json().estimate.paid, false);
    assert.equal(freeEst.json().estimate.requiresConfirmation, false);

    const paidEst = await app.inject({
      method: 'POST',
      url: '/v1/render/estimate',
      headers: auth,
      payload: { action: 'video_generation', model: 'fal-ai/kling-video/v1.6/standard/text-to-video', durationSec: 5 },
    });
    assert.equal(paidEst.statusCode, 200);
    assert.ok(paidEst.json().estimate.estimatedCostUsd > 0);
    assert.equal(paidEst.json().estimate.paid, true);
    assert.equal(paidEst.json().estimate.requiresConfirmation, true);

    // Live provider validation
    const liveRes = await app.inject({
      method: 'POST',
      url: '/v1/health/providers',
      headers: auth,
    });
    assert.equal(liveRes.statusCode, 200);
    assert.ok(liveRes.json().summary.configured >= 2);
    assert.ok(liveRes.json().summary.active >= 2);
    assert.ok(Array.isArray(liveRes.json().providers));

    // Projects CRUD + persistence across restart
    const saveRes = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: auth,
      payload: {
        id: 'prj_demo_001',
        title: 'Mi Proyecto Viral 01',
        aspectRatio: '9:16',
        payload: {
          id: 'prj_demo_001',
          title: 'Mi Proyecto Viral 01',
          scenes: [{ id: 'sc-1', durationSec: 4 }],
        },
      },
    });
    assert.equal(saveRes.statusCode, 200);
    assert.equal(saveRes.json().project.id, 'prj_demo_001');

    const listRes = await app.inject({ method: 'GET', url: '/v1/projects', headers: auth });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.json().projects.length, 1);

    await app.close();

    // Reload from disk and verify project persisted, then delete it
    const { app: app2 } = await buildGatewayApp(cfg, { stateFilePath: tmpState });
    try {
      const getRes = await app2.inject({ method: 'GET', url: '/v1/projects/prj_demo_001', headers: auth });
      assert.equal(getRes.statusCode, 200);
      assert.equal(getRes.json().project.title, 'Mi Proyecto Viral 01');

      const delRes = await app2.inject({ method: 'DELETE', url: '/v1/projects/prj_demo_001', headers: auth });
      assert.equal(delRes.statusCode, 200);
      assert.equal(delRes.json().deletedId, 'prj_demo_001');
    } finally {
      await app2.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
    try {
      fs.unlinkSync(tmpState);
    } catch {
      // ignore cleanup
    }
  }
});

test('Resilience fixes: singular env keys, AI 404 model fallback (openrouter/free), and PCM-to-WAV TTS wrapping', async () => {
  // 1) Singular API key env vars are merged cleanly & OpenRouter defaults to openrouter/free
  const singularCfg = loadGatewayConfig({
    NODE_ENV: 'test',
    GEMINI_API_KEY: 'AIzaTestSingularKey123456',
    GROQ_API_KEY: 'gsk_SingularKey123456',
    OPENROUTER_API_KEY: 'sk-or-v1-singular123',
    ELEVENLABS_API_KEY: 'el_singular_key_123',
    JSON2VIDEO_API_KEY: 'j2v_singular_key_123',
  });
  assert.deepEqual(singularCfg.providerKeys.gemini, ['AIzaTestSingularKey123456']);
  assert.deepEqual(singularCfg.providerKeys.groq, ['gsk_SingularKey123456']);
  assert.deepEqual(singularCfg.providerKeys.openrouter, ['sk-or-v1-singular123']);
  assert.deepEqual(singularCfg.providerKeys.elevenlabs, ['el_singular_key_123']);
  assert.deepEqual(singularCfg.providerKeys.json2video, ['j2v_singular_key_123']);
  assert.equal(singularCfg.defaultModels.openrouter, 'openrouter/free');

  // 2) AiRouterEngine recovers from HTTP 404 on a stale model slug by retrying fallback models
  const cfgWithRetiredSlug = loadGatewayConfig({
    NODE_ENV: 'test',
    OPENROUTER_API_KEYS: 'sk-or-v1-fallbacktest',
    OPENROUTER_DEFAULT_MODEL: 'some-retired-model:free',
  });
  const pool = new KeyPoolManager(cfgWithRetiredSlug.providerKeys);
  const ai = new AiRouterEngine(cfgWithRetiredSlug, pool);

  const originalFetch = globalThis.fetch;
  const triedModels: string[] = [];
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body || '{}')) as { model?: string };
    triedModels.push(parsed.model || '');
    if (parsed.model === 'some-retired-model:free') {
      return new Response(JSON.stringify({ error: { message: 'Model unavailable for free', code: 404 } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"ok":true,"titulo":"Recuperado"}' } }],
        usage: { prompt_tokens: 20, completion_tokens: 15 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const res = await ai.complete({
      prompt: 'Genera JSON de prueba',
      preferredProvider: 'openrouter',
      responseFormat: 'json',
    });
    assert.equal(res.provider, 'openrouter');
    assert.equal(res.model, 'openrouter/free');
    assert.deepEqual(triedModels, ['some-retired-model:free', 'openrouter/free']);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 3) Gemini raw L16 PCM wraps cleanly into a RIFF WAV with exact duration + proportional word timings
  const rawPcm = Buffer.alloc(24000 * 2 * 2); // 2 seconds at 24kHz 16-bit mono
  const wav = wrapPcm16ToWavIfNeeded(rawPcm, 'audio/L16;rate=24000');
  assert.equal(wav.mimeType, 'audio/wav');
  assert.equal(wav.buffer.subarray(0, 4).toString('ascii'), 'RIFF');
  const dur = computeWavDurationSec(wav.buffer);
  assert.equal(dur, 2);
  const words = estimateWordTimings('Uno dos tres cuatro', dur!);
  assert.equal(words.length, 4);
  assert.equal(words[0].start, 0);
  assert.ok(words[3].end <= 2);
});

test('Multi-provider video routing: Apiframe v2 submit/poll, JSON2Video->Apiframe failover, creative payload vars, M2 round-robin, and afk_ redaction', async () => {
  // 1) Redaction and watermark blocking for Apiframe keys (afk_...)
  const fakeApiframeKey = 'afk_test_secret_token_9876543210';
  assert.ok(!redactSecrets(`Error header ${fakeApiframeKey}`).includes(fakeApiframeKey));
  assert.equal(sanitizeWatermarkHandle(fakeApiframeKey, true).valid, false);

  // 2) JSON2Video creative variables mapping (fps, quality, transition, visualMood, cameraMotion, musicUrl, no text overlay)
  const builtPayload = buildJson2VideoMoviePayload(
    JSON2VIDEO_MODELS[1],
    {
      model: 'json2video/v2/image-to-video',
      prompt: 'Neon night city skyline',
      imageUrl: 'https://cdn.example.com/frame.jpg',
      aspectRatio: '9:16',
      durationSec: 6,
      quality: 'high',
      fps: 60,
      transition: 'fade',
      cameraMotion: 'dolly_forward',
      visualMood: 'neon_cyber',
      showTextOverlay: false,
      musicUrl: 'https://cdn.example.com/audio.mp3',
      musicVolume: 0.4,
    },
    'Neon night city skyline'
  ) as {
    fps?: number;
    quality?: string;
    elements?: Array<{ type?: string; src?: string; volume?: number }>;
    scenes?: Array<{
      'background-color'?: string;
      transition?: { style?: string };
      elements?: Array<{ type?: string; zoom?: number }>;
    }>;
  };
  assert.equal(builtPayload.fps, 60);
  assert.equal(builtPayload.quality, 'high');
  assert.equal(builtPayload.elements?.[0]?.type, 'audio');
  assert.equal(builtPayload.scenes?.[0]?.['background-color'], '#0b051d');
  assert.equal(builtPayload.scenes?.[0]?.transition?.style, 'fade');
  assert.equal(builtPayload.scenes?.[0]?.elements?.length, 1); // text overlay suppressed cleanly
  assert.equal(builtPayload.scenes?.[0]?.elements?.[0]?.zoom, 6);

  // 3) End-to-end Gateway HTTP test: JSON2Video 429 fails over to Apiframe v2, rotates APIFRAME_API_KEYS, and polls completion
  const cfg = loadGatewayConfig({
    NODE_ENV: 'test',
    LICENSE_TOKENS: 'vf_multi_token:pro:200',
    JSON2VIDEO_API_KEYS: 'j2v_rate_limited_1',
    APIFRAME_API_KEYS: 'afk_pool_alpha_1111,afk_pool_beta_2222',
    VF_ALLOW_PAID_VIDEO_ENGINES: '1',
    GROQ_API_KEYS: 'gsk_rr_test_1',
    SAMBANOVA_API_KEYS: 'sambanova_rr_test_1',
  });

  const seenApiframeKeys: string[] = [];
  const seenAiHosts: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();

    if (url.startsWith('https://api.json2video.com/v2/movies') && method === 'POST') {
      return new Response(JSON.stringify({ message: 'JSON2Video rate limit' }), { status: 429 });
    }

    if (url === 'https://api.apiframe.ai/v2/videos/generate' && method === 'POST') {
      const headers = (init?.headers || {}) as Record<string, string>;
      const key = headers['X-API-Key'] || '';
      seenApiframeKeys.push(key);
      if (key === 'afk_pool_alpha_1111') {
        return new Response(JSON.stringify({ error: 'Rate limit key 1' }), { status: 429 });
      }
      return new Response(
        JSON.stringify({ jobId: 'apf_job_real_001', status: 'QUEUED' }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url === 'https://api.apiframe.ai/v2/jobs/apf_job_real_001' && method === 'GET') {
      return new Response(
        JSON.stringify({
          jobId: 'apf_job_real_001',
          status: 'COMPLETED',
          progress: 100,
          result: { video_url: 'https://cdn.apiframe.ai/outputs/apf_job_real_001.mp4' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.includes('api.groq.com') || url.includes('api.sambanova.ai')) {
      seenAiHosts.push(new URL(url).hostname);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 8 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: `Unexpected URL: ${url}` }), { status: 500 });
  }) as typeof fetch;

  const { app, ctx } = await buildGatewayApp(cfg);
  try {
    // Health exposes apiframe + poolsSummary (without secrets)
    const healthRes = await app.inject({ method: 'GET', url: '/v1/health' });
    assert.equal(healthRes.statusCode, 200);
    const health = healthRes.json();
    assert.equal(health.engines.render.providers.apiframe, true);
    assert.equal(health.poolsSummary.apiframe.totalKeys, 2);
    assert.equal(health.poolsSummary.apiframe.availableKeys, 2);

    // M2 round-robin distributes consecutive calls across active AI providers (groq <-> sambanova)
    await ctx.aiEngine.complete({ prompt: 'Uno', responseFormat: 'json' });
    await ctx.aiEngine.complete({ prompt: 'Dos', responseFormat: 'json' });
    assert.equal(seenAiHosts.length, 2);
    assert.notEqual(seenAiHosts[0], seenAiHosts[1]);

    // Auto video generation fails over from 429 JSON2Video -> Apiframe, rotates afk_ key alpha->beta, succeeds!
    const submitRes = await app.inject({
      method: 'POST',
      url: '/v1/render/video',
      headers: { authorization: 'Bearer vf_multi_token' },
      payload: {
        // Control de gasto: solo Apiframe está aprobado; JSON2Video (de pago, sin aprobación) NO puede usarse ni como respaldo.
        costApproval: { provider: 'apiframe', maxUsd: 5 },
        provider: 'auto',
        prompt: 'Cyberpunk rain street dolly forward',
        aspectRatio: '9:16',
        durationSec: 5,
        cameraMotion: 'dolly_forward',
        visualMood: 'neon_cyber',
      },
    });
    assert.equal(submitRes.statusCode, 202);
    const createdJob = submitRes.json().job;
    assert.equal(createdJob.provider, 'apiframe');
    assert.deepEqual(seenApiframeKeys, ['afk_pool_alpha_1111', 'afk_pool_beta_2222']);

    // Poll Apiframe job to completion
    const pollRes = await app.inject({
      method: 'GET',
      url: `/v1/render/jobs/${createdJob.id}`,
      headers: { authorization: 'Bearer vf_multi_token' },
    });
    assert.equal(pollRes.statusCode, 200);
    assert.equal(pollRes.json().job.status, 'completed');
    assert.equal(pollRes.json().job.outputUrl, 'https://cdn.apiframe.ai/outputs/apf_job_real_001.mp4');
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});

test('Windows FFmpeg (3) path security, ffprobe sibling resolution, M2 OpenRouter non-paid fallback, ASS subtitles, ambient music, and multi-WAV concat', async () => {
  // 1) Windows paths with spaces and parentheses (e.g. "Nueva carpeta (3)") are allowed, while shell injection remains blocked
  const winFfmpeg = 'C:\\Users\\LIDER2\\Desktop\\Nueva carpeta (3)\\ffmpeg-9.1-essentials_build\\bin\\ffmpeg.exe';
  assert.equal(assertSafeBinaryPath(winFfmpeg), winFfmpeg);
  assert.equal(
    resolveFfprobeBin(winFfmpeg),
    'C:\\Users\\LIDER2\\Desktop\\Nueva carpeta (3)\\ffmpeg-9.1-essentials_build\\bin\\ffprobe.exe'
  );
  assert.throws(() => assertSafeBinaryPath(`${winFfmpeg};whoami`), /no permitidos|inválida/i);
  assert.throws(() => assertSafeBinaryPath('ffmpeg & calc.exe'), /no permitidos|inválida/i);

  // 2) Orden de voces por defecto: ElevenLabs (la voz elegida por el dueño, solo si hay clave) -> Edge -> Windows
  const defaultCfg = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: 'tok_1:pro:50' });
  assert.deepEqual(defaultCfg.engines.render.ttsPriority.slice(0, 3), ['elevenlabs', 'edge_tts', 'local_windows']);
  assert.ok(defaultCfg.engines.render.videoPriority.includes('replicate'));
  assert.ok(defaultCfg.engines.render.videoPriority.includes('ffmpeg_local'));
  assert.equal(defaultCfg.defaultModels.groq, 'llama-3.3-70b-versatile');

  // 3) M2 OpenRouter does NOT append paid meta-llama/llama-3.3-70b-instruct when tier is omitted, and summarizes all failed providers
  const orCfg = loadGatewayConfig({
    NODE_ENV: 'test',
    LICENSE_TOKENS: 'tok_or:pro:50',
    GROQ_API_KEYS: 'gsk_fail_key_1234',
    OPENROUTER_API_KEYS: 'sk-or-v1-fail_key_1234',
  });
  const requestedModels: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('openrouter.ai') && typeof init?.body === 'string') {
      const parsed = JSON.parse(init.body) as { model?: string };
      if (parsed.model) requestedModels.push(parsed.model);
      return new Response(JSON.stringify({ error: { message: 'Model not found' } }), { status: 404 });
    }
    if (url.includes('api.groq.com')) {
      return new Response(JSON.stringify({ error: { message: 'Groq quota limit' } }), { status: 429 });
    }
    return new Response('{}', { status: 500 });
  }) as typeof fetch;

  try {
    const aiPool = new (await import('./core/key-pool.js')).KeyPoolManager(orCfg.providerKeys);
    const router = new AiRouterEngine(orCfg, aiPool);

    await assert.rejects(
      () => router.complete({ prompt: 'Hola mundo' }),
      (err: Error) => {
        assert.match(err.message, /GROQ/i);
        assert.match(err.message, /OPENROUTER/i);
        return true;
      }
    );
    assert.ok(!requestedModels.includes('meta-llama/llama-3.3-70b-instruct'));
    assert.ok(requestedModels.includes('openrouter/free'));
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 4) Dynamic ASS viral subtitles + 16s ambient music WAV + multi-scene WAV concatenation
  const ass = buildViralAssSubtitles({
    width: 1080,
    height: 1920,
    subtitleStyle: 'hormozi',
    scenes: [
      { durationSec: 3, narration: 'Secreto oculto hoy', caption: 'Hook' },
      { durationSec: 3, narration: 'Mira este resultado', caption: 'Reveal' },
    ],
    ctaText: 'Comparte tu teoría',
  });
  assert.match(ass, /\[Script Info\]/);
  assert.match(ass, /&H0015CCFA/);
  assert.match(ass, /Dialogue: 0,/);
  assert.match(ass, /Dialogue: 1,.*Comparte tu teoría/);

  const tmpMusic = path.join(os.tmpdir(), `vf_music_${Date.now()}.wav`);
  try {
    synthesizeAmbientMusicWav('music://dark-pulse', tmpMusic);
    const mBuf = fs.readFileSync(tmpMusic);
    assert.equal(mBuf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.ok(mBuf.byteLength > 2_800_000); // 16s stereo 44.1kHz PCM
  } finally {
    try {
      fs.unlinkSync(tmpMusic);
    } catch {
      // ignore
    }
  }

  const w1 = buildSilentWavBuffer(1.2, 24000);
  const w2 = buildSilentWavBuffer(1.5, 24000);
  const combined = concatUniformPcmWavs([
    { wav: w1, padAfterSec: 0.1 },
    { wav: w2, padAfterSec: 0 },
  ]);
  assert.ok(combined, 'concatUniformPcmWavs must return valid combined WAV');
  assert.equal(combined.subarray(0, 4).toString('ascii'), 'RIFF');
  const combinedDur = computeWavDurationSec(combined);
  assert.ok(combinedDur && Math.abs(combinedDur - 2.8) < 0.05);
});

test('Long-form 8-scene Produce-Auto Pipeline: M2 (8 micro-scenes) -> M3 B-roll -> Batch TTS -> Real FFmpeg xfade+ASS+ducking+SFX verified by ffprobe', async (t) => {
  const hasSystemFfmpeg = fs.existsSync('/usr/bin/ffmpeg') && fs.existsSync('/usr/bin/ffprobe');
  if (!hasSystemFfmpeg) {
    t.skip('FFmpeg/FFprobe del sistema no disponible en este entorno');
    return;
  }

  const execFileAsync = promisify(execFile);
  const cfg = loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    FFMPEG_BIN: '/usr/bin/ffmpeg',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: 'vf_longform_tok:pro:500',
    GROQ_API_KEYS: 'gsk_longform_test_1234',
    PIXABAY_API_KEYS: 'pixabay_longform_test_1234',
    GEMINI_API_KEYS: 'AIzaLongformTtsTestKey12345',
  });
  // Prioritize Gemini TTS in offline Linux test container (where WebSocket to Edge is offline)
  cfg.engines.render.ttsPriority = ['gemini', 'openai'];

  const samplePng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  const pcmChunk = Buffer.alloc(24000 * 2 * 1.4, 0); // 1.4s per scene (~11.2s total across 8 scenes)

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('api.groq.com/openai/v1/chat/completions')) {
      const scenes = Array.from({ length: 8 }, (_, idx) => ({
        title: `Escena ${idx + 1}`,
        narrativeGoal: idx === 0 ? 'Hook' : idx === 7 ? 'CTA' : 'Desarrollo',
        narration: `Dato clave número ${idx + 1} que transforma tu edición profesional ahora.`,
        visualPrompt: `cinematic studio scene ${idx + 1}`,
        durationSec: 1.5,
        motion: idx % 3 === 0 ? 'zoom_in' : idx % 3 === 1 ? 'pan_right' : 'zoom_out',
        transition: idx % 2 === 0 ? 'fade' : 'whip',
        sfxTag: idx === 0 ? 'boom' : idx % 2 === 0 ? 'pop' : 'whoosh',
      }));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  conceptTitle: 'Producción Automatizada 8 Escenas',
                  ctaScreenText: 'Guarda este flujo completo',
                  scenes,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 180, completion_tokens: 420 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.includes('pixabay.com/api/videos')) {
      // Simulate no videos on half the hits so it tests photo fallback smoothly, and return unique URLs
      const q = new URL(url).searchParams.get('q') || 'clip';
      return new Response(JSON.stringify({ totalHits: 0, hits: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.includes('pixabay.com/api/')) {
      const q = encodeURIComponent(new URL(url).searchParams.get('q') || 'scene');
      return new Response(
        JSON.stringify({
          totalHits: 1,
          hits: [
            {
              id: Math.floor(Math.random() * 100000),
              tags: 'studio, dark, neon',
              imageWidth: 1080,
              imageHeight: 1920,
              previewURL: `https://cdn.pixabay.com/photo/2026/01/01/${q}.jpg`,
              webformatURL: `https://cdn.pixabay.com/photo/2026/01/01/${q}.jpg`,
              largeImageURL: `https://cdn.pixabay.com/photo/2026/01/01/${q}.jpg`,
              user: 'creator',
              pageURL: 'https://pixabay.com/',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.includes('cdn.pixabay.com/photo/')) {
      return new Response(samplePng, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    }

    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/L16;rate=24000',
                      data: pcmChunk.toString('base64'),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: `Unexpected URL: ${url}` }), { status: 500 });
  }) as typeof fetch;

  const { app } = await buildGatewayApp(cfg);
  const auth = { authorization: 'Bearer vf_longform_tok' };
  let downloadedTmp = '';
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/render/produce-auto',
      headers: auth,
      payload: {
        topic: 'Cómo automatizar videos virales largos con ritmo profesional',
        category: 'tutorial',
        aspectRatio: '9:16',
        targetDurationSec: 45,
        subtitleStyle: 'hormozi',
        musicAudioUrl: 'music://dark-pulse',
        watermarkEnabled: true,
        watermarkHandle: '@viralfactory',
        preset: 'veryfast',
      },
    });
    assert.equal(res.statusCode, 202);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.scenes.length, 8);
    assert.equal(body.voice.provider, 'gemini');
    assert.ok(body.voice.totalDurationSec >= 10);
    assert.ok(body.voice.wordsCount >= 40);

    const jobId = body.job.id as string;
    let finalJob = body.job;
    for (let i = 0; i < 180; i++) {
      const poll = await app.inject({
        method: 'GET',
        url: `/v1/render/jobs/${jobId}`,
        headers: auth,
      });
      finalJob = poll.json().job;
      if (finalJob.status === 'completed' || finalJob.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(finalJob.status, 'completed', `Produce-auto FFmpeg failed: ${finalJob.error || ''}`);

    const dlRes = await app.inject({
      method: 'GET',
      url: `/v1/render/jobs/${jobId}/download`,
      headers: auth,
    });
    assert.equal(dlRes.statusCode, 200);
    const mp4Buf = dlRes.rawPayload;
    assert.ok(mp4Buf.byteLength > 20_000);
    assert.equal(mp4Buf.subarray(4, 8).toString('ascii'), 'ftyp');

    downloadedTmp = path.join(os.tmpdir(), `vf_probe_${Date.now()}.mp4`);
    fs.writeFileSync(downloadedTmp, mp4Buf);
    const { stdout } = await execFileAsync('/usr/bin/ffprobe', [
      '-v',
      'error',
      '-show_format',
      '-show_streams',
      '-of',
      'json',
      downloadedTmp,
    ]);
    const probe = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
    };
    const videoStream = probe.streams?.find((s) => s.codec_type === 'video');
    const audioStream = probe.streams?.find((s) => s.codec_type === 'audio');
    assert.ok(videoStream, `Missing video stream in ffprobe (${mp4Buf.byteLength} bytes): ${stdout}`);
    assert.equal(videoStream.codec_name, 'h264');
    assert.equal(videoStream.width, 1080);
    assert.equal(videoStream.height, 1920);
    assert.ok(audioStream, `Missing audio stream in ffprobe: ${stdout}`);
    assert.equal(audioStream.codec_name, 'aac');
    const probedDur = Number(probe.format?.duration || 0);
    const expectedDur = body.scenes.reduce((a: number, s: { durationSec: number }) => a + s.durationSec, 0);
    assert.ok(
      Math.abs(probedDur - expectedDur) < 0.35,
      `Expected probed duration ~${expectedDur.toFixed(2)}s, got ${probedDur.toFixed(2)}s`
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (downloadedTmp) {
      try {
        fs.unlinkSync(downloadedTmp);
      } catch {
        // ignore
      }
    }
    await app.close();
  }
});

test('Mediabunny probing, Edge TTS XML escaping + metadata parser, Pexels M3 search, Replicate adapter, FFmpegLocal clip adapter, and Remotion schema', async () => {
  // 1) Mediabunny exact probing for PNG image buffer & WAV audio buffer
  const samplePng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  const imgProbe = await probeMediaWithMediabunny(samplePng);
  assert.equal(imgProbe.kind, 'image');
  assert.equal(imgProbe.width, 1);
  assert.equal(imgProbe.height, 1);

  const wav15 = buildSilentWavBuffer(1.5, 24000, 1, 16);
  const wavProbe = await probeMediaWithMediabunny(wav15);
  assert.equal(wavProbe.kind, 'audio');
  assert.equal(wavProbe.hasAudio, true);
  assert.ok(wavProbe.durationSec && Math.abs(wavProbe.durationSec - 1.5) < 0.08);
  assert.ok(wavProbe.durationMs && Math.abs(wavProbe.durationMs - 1500) < 80);

  // 2) Edge TTS XML escaping & 100ns-tick WordBoundary metadata parser
  const escaped = escapeXmlForSsml('Top 5 <hacks> & "secrets" \'2026\'');
  assert.equal(escaped, 'Top 5 &lt;hacks&gt; &amp; &quot;secrets&quot; &apos;2026&apos;');

  const metaChunk = Buffer.from(
    JSON.stringify({
      Metadata: [
        { Type: 'WordBoundary', Data: { Offset: 5_000_000, Duration: 2_500_000, text: { Text: 'Hola' } } },
        { Type: 'WordBoundary', Data: { Offset: 8_000_000, Duration: 3_000_000, text: { Text: 'mundo' } } },
      ],
    })
  );
  const parsedWords = parseEdgeWordBoundaryMetadata([metaChunk]);
  assert.deepEqual(parsedWords, [
    { w: 'Hola', start: 0.5, end: 0.75 },
    { w: 'mundo', start: 0.8, end: 1.1 },
  ]);

  // 3) Replicate secret redaction & Remotion-compatible composition schema
  const fakeRepKey = 'r8_test_secret_replicate_12345';
  assert.ok(!redactSecrets(`Bearer ${fakeRepKey}`).includes(fakeRepKey));

  const remotion = buildRemotionCompatibleComposition({
    title: 'Video 45s Demo',
    aspectRatio: '9:16',
    subtitleStyle: 'hormozi',
    scriptSource: 'm2_ai',
    fps: 30,
    voiceAudioUrl: '/v1/media/uploads/tts_demo.mp3',
    musicAudioUrl: 'music://dark-pulse',
    musicVolume: 0.16,
    scenes: [
      { id: 'sc-1', order: 1, narration: 'Escena uno', durationSec: 4.5, mediaUrl: 'https://cdn.pexels.com/a.mp4', mediaKind: 'video' },
      { id: 'sc-2', order: 2, narration: 'Escena dos', durationSec: 5.0, mediaUrl: 'https://cdn.pexels.com/b.mp4', mediaKind: 'video' },
    ],
  });
  assert.equal(remotion.schema, 'remotion-compatible/v1');
  assert.equal(remotion.width, 1080);
  assert.equal(remotion.height, 1920);
  assert.equal(remotion.durationInFrames, 285);
  assert.equal(remotion.clips[1].fromFrame, 135);

  // 4) Live mocked HTTP test for Pexels M3 search + Replicate video adapter + local FFmpeg clip adapter
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();

    if (url.startsWith('https://api.pexels.com/videos/search')) {
      return new Response(
        JSON.stringify({
          videos: [
            {
              id: 901,
              url: 'https://www.pexels.com/video/neon-tokyo-street-901/',
              width: 1080,
              height: 1920,
              duration: 7,
              image: 'https://images.pexels.com/videos/901/thumb.jpg',
              user: { name: 'Pexels Creator' },
              video_files: [
                { link: 'https://videos.pexels.com/video-files/901/901-hd_1080_1920_30fps.mp4', width: 1080, height: 1920, file_type: 'video/mp4' },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.startsWith('https://api.pexels.com/v1/search')) {
      return new Response(JSON.stringify({ photos: [] }), { status: 200 });
    }
    if (url.startsWith('https://api.replicate.com/v1/models/') && method === 'POST') {
      return new Response(
        JSON.stringify({
          id: 'rep_pred_001',
          status: 'starting',
          urls: { get: 'https://api.replicate.com/v1/predictions/rep_pred_001' },
        }),
        { status: 201, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url === 'https://api.replicate.com/v1/predictions/rep_pred_001' && method === 'GET') {
      return new Response(
        JSON.stringify({
          id: 'rep_pred_001',
          status: 'succeeded',
          output: 'https://replicate.delivery/pbxt/output_demo.mp4',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const cfg = makeTestConfig();
  const { app } = await buildGatewayApp(cfg);
  const auth = { authorization: 'Bearer vf_test_token_123' };

  try {
    // Pexels search returns portrait video scored first
    const pexelsRes = await app.inject({
      method: 'GET',
      url: '/v1/media/search?q=tokyo%20night&sources=pexels&type=video&aspect=9:16',
      headers: auth,
    });
    assert.equal(pexelsRes.statusCode, 200);
    const mediaData = pexelsRes.json().data;
    assert.equal(mediaData.items[0].source, 'pexels');
    assert.equal(mediaData.items[0].width, 1080);
    assert.equal(mediaData.items[0].height, 1920);

    // Replicate prediction submit & poll
    const repSubmit = await app.inject({
      method: 'POST',
      url: '/v1/render/video',
      headers: auth,
      payload: {
        costApproval: { provider: 'replicate', maxUsd: 5 },
        provider: 'replicate',
        model: 'replicate/wan-video/wan-2.1-t2v-480p',
        prompt: 'Cyberpunk motorcycle riding through rain',
        aspectRatio: '9:16',
      },
    });
    assert.equal(repSubmit.statusCode, 202);
    const repJobId = repSubmit.json().job.id;
    const repPoll = await app.inject({ method: 'GET', url: `/v1/render/jobs/${repJobId}`, headers: auth });
    assert.equal(repPoll.statusCode, 200);
    assert.equal(repPoll.json().job.status, 'completed');
    assert.equal(repPoll.json().job.outputUrl, 'https://replicate.delivery/pbxt/output_demo.mp4');

    // FFmpeg local clip adapter test (if ffmpeg exists in environment)
    if (fs.existsSync('/usr/bin/ffmpeg')) {
      const localRes = await app.inject({
        method: 'POST',
        url: '/v1/render/video',
        headers: auth,
        payload: {
          provider: 'ffmpeg_local',
          prompt: 'Dark moody obsidian intro backdrop',
          aspectRatio: '9:16',
          durationSec: 3,
          visualMood: 'neon_cyber',
        },
      });
      assert.equal(localRes.statusCode, 202);
      const localJobId = localRes.json().job.id;
      const localPoll = await app.inject({ method: 'GET', url: `/v1/render/jobs/${localJobId}`, headers: auth });
      assert.equal(localPoll.statusCode, 200);
      assert.equal(localPoll.json().job.status, 'completed');
      assert.match(localPoll.json().job.outputUrl, /^\/v1\/media\/uploads\/ffclip_.*\.mp4$/);

      // Verify generated MP4 clip directly with Mediabunny!
      const clipFileName = path.basename(localPoll.json().job.outputUrl);
      const clipDiskPath = path.join(os.tmpdir(), 'viral-factory-uploads', clipFileName);
      const mp4Probe = await probeMediaWithMediabunny(clipDiskPath);
      assert.equal(mp4Probe.kind, 'video');
      assert.equal(mp4Probe.width, 1080);
      assert.equal(mp4Probe.height, 1920);
      assert.equal(mp4Probe.probedBy, 'mediabunny');
      assert.ok(mp4Probe.durationSec && mp4Probe.durationSec >= 2.5);
    }
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});

test('FFmpeg local_runtime probe, $0 local/HF video & Edge TTS cost estimation, SAPI rate mapping, TTS rate forwarding, and relative ASS filter', async () => {
  // 1) Cost estimator returns $0 / paid:false for ffmpeg_local, huggingface, edge_tts, local_windows
  const ffCost = estimateActionCostUsd({ action: 'video_generation', model: 'ffmpeg_local/cinematic-montage', durationSec: 8 });
  assert.equal(ffCost.provider, 'ffmpeg_local');
  assert.equal(ffCost.paid, false);
  assert.equal(ffCost.estimatedCostUsd, 0);

  const hfCost = estimateActionCostUsd({ action: 'video_generation', model: 'huggingface/black-forest-labs/FLUX.1-schnell', durationSec: 6 });
  assert.equal(hfCost.provider, 'huggingface');
  assert.equal(hfCost.paid, false);
  assert.equal(hfCost.estimatedCostUsd, 0);

  const edgeCost = estimateActionCostUsd({ action: 'tts', provider: 'edge_tts', textLength: 500 });
  assert.equal(edgeCost.paid, false);
  assert.equal(edgeCost.estimatedCostUsd, 0);

  // 2) Windows SAPI rate mapping converts speed multipliers cleanly to -4..5 integers
  assert.equal(mapRateToWindowsSapi(undefined), 0);
  assert.equal(mapRateToWindowsSapi(1.0), 0);
  assert.equal(mapRateToWindowsSapi(1.2), 1);
  assert.equal(mapRateToWindowsSapi(0.8), -1);
  assert.equal(mapRateToWindowsSapi(12), 5);

  // 3) Relative ASS path avoids Windows C:\ colon parsing breakage in FFmpeg filter_complex
  const argsWithRelAss = buildLocalFfmpegArgs({
    inputFiles: [{ filePath: '/tmp/clip.mp4', kind: 'video', durationSec: 4, kenBurns: true, caption: 'Escena prueba' }],
    musicVolume: 0.2,
    watermarkHandle: '',
    outputPath: '/tmp/out.mp4',
    aspectRatio: '9:16',
    subtitleStyle: 'hormozi',
    assFilePath: 'subtitles.ass',
  });
  const filterGraph = argsWithRelAss[argsWithRelAss.indexOf('-filter_complex') + 1];
  assert.match(filterGraph, /ass='subtitles\.ass'/);

  // 4) Provider validator tags ffmpeg_local & edge_tts as kind='local_runtime' (not missing API keys)
  const cfg = loadGatewayConfig({
    NODE_ENV: 'test',
    FFMPEG_BIN: 'ffmpeg',
    LICENSE_TOKENS: 'vf_check_tok:pro:100',
    GEMINI_API_KEYS: 'AIzaTestTtsRateKey123456',
  });
  const originalFetch = globalThis.fetch;
  let geminiTtsCalled = false;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('speech.platform.bing.com')) {
      return new Response('', { status: 200 });
    }
    if (url.includes('generativelanguage.googleapis.com')) {
      geminiTtsCalled = true;
      const pcm = Buffer.alloc(24000 * 2 * 1, 0);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: pcm.toString('base64') } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  try {
    const pool = new KeyPoolManager(cfg.providerKeys);
    const checks = await validateConfiguredProvidersLive(cfg, pool, ['ffmpeg_local', 'edge_tts']);
    const ffCheck = checks.find((c) => c.id === 'ffmpeg_local');
    const edgeCheck = checks.find((c) => c.id === 'edge_tts');
    assert.equal(ffCheck?.kind, 'local_runtime');
    assert.equal(edgeCheck?.kind, 'local_runtime');

    // 5) POST /v1/render/tts forwards numeric rate field cleanly without validation rejection
    const { app } = await buildGatewayApp(cfg);
    try {
      const ttsRes = await app.inject({
        method: 'POST',
        url: '/v1/render/tts',
        headers: { authorization: 'Bearer vf_check_tok' },
        payload: {
          provider: 'gemini',
          text: 'Prueba de velocidad de locución controlada',
          rate: 1.15,
        },
      });
      assert.equal(ttsRes.statusCode, 200);
      assert.equal(geminiTtsCalled, true);
    } finally {
      await app.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
