import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_EXPORT_DURATION_SEC,
  appendVisualStyleAnchor,
  applyCopilotQuickEdit,
  buildSmartStockQuery,
  computeTotalDuration,
  formatTimecode,
  sanitizeWatermarkHandle,
  validateProjectForExport,
} from './validators.ts';
import { createInitialStudioProject } from './presets.ts';
import { estimateClientActionCost } from './costEstimator.ts';
import { checkGatewayHealth, normalizeLicenseToken, searchMediaM3 } from './gatewayClient.ts';

test('seeded initial project passes strict export validation cleanly', () => {
  const project = createInitialStudioProject();
  const result = validateProjectForExport(project);
  assert.equal(result.ok, true);
  assert.equal(result.issues.length, 0);
  assert.equal(result.maxDurationSec, 300);
  assert.ok(result.totalDurationSec > 0 && result.totalDurationSec <= MAX_EXPORT_DURATION_SEC);
});

test('enforces strict 300s export cap while allowing unlimited M1 radar duration', () => {
  const project = createInitialStudioProject();
  // Radar analyzed a 45-minute source video (2700s) — completely allowed!
  project.radar = {
    ...project.radar!,
    sourceDurationSec: 2700,
  };
  assert.equal(validateProjectForExport(project).ok, true);

  // Pushing exported timeline to 305s must block export
  project.scenes = project.scenes.map((s) => ({ ...s, durationSec: 80 })); // 320s total
  const res = validateProjectForExport(project);
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === 'DURATION_EXCEEDED'));
});

test('blocks export if M2 script was not generated or contains generic filler', () => {
  const project = createInitialStudioProject();
  project.scriptSource = 'none';
  const noScript = validateProjectForExport(project);
  assert.equal(noScript.ok, false);
  assert.ok(noScript.issues.some((i) => i.code === 'SCRIPT_NOT_GENERATED'));

  const fillerProj = createInitialStudioProject();
  fillerProj.scenes[0].narration = '3 claves reales que nadie te muestra';
  const fillerRes = validateProjectForExport(fillerProj);
  assert.equal(fillerRes.ok, false);
  assert.ok(fillerRes.issues.some((i) => i.code === 'SCENE_FILLER_TEXT'));
});

test('separates AI instruction from subtitles and CTA screen text', () => {
  const project = createInitialStudioProject();
  project.aiInstruction = 'Usa tono documental muy serio y agrega pausas cortas';
  project.scenes[0].narration = 'Usa tono documental muy serio y agrega pausas cortas';
  project.ctaScreenText = 'Usa tono documental muy serio y agrega pausas cortas';

  const res = validateProjectForExport(project);
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === 'PROMPT_LEAK_IN_SUBTITLE'));
  assert.ok(res.issues.some((i) => i.code === 'PROMPT_LEAK_IN_CTA'));
});

test('sanitizes @usuario watermark and strictly rejects API keys or tokens', () => {
  assert.deepEqual(sanitizeWatermarkHandle('creadorpro'), { valid: true, sanitized: '@creadorpro' });
  assert.deepEqual(sanitizeWatermarkHandle('@mi.canal_2026'), { valid: true, sanitized: '@mi.canal_2026' });

  const leakedKeys = [
    'sk_live_9876543210abcdef',
    'gsk_abc1234567890xyz',
    'hf_token1234567890',
    'AIzaSyD1234567890abcdef12345',
    'nvapi-1234567890abcdef',
  ];
  for (const key of leakedKeys) {
    const out = sanitizeWatermarkHandle(key);
    assert.equal(out.valid, false, `Expected ${key} to be rejected`);
  }

  const project = createInitialStudioProject();
  project.watermark = { enabled: true, handle: 'sk_live_9876543210abcdef', position: 'top_right', opacity: 0.8 };
  const res = validateProjectForExport(project);
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === 'INVALID_WATERMARK'));
});

test('smart M3 stock query converts Spanish scene prompt into 2-3 English visual words', () => {
  assert.equal(buildSmartStockQuery('Escena de Tokio de noche con neón y lluvia'), 'tokyo night neon');
  assert.equal(buildSmartStockQuery('Escritorio de estudio de creador editando'), 'desk studio creator');
});

test('appends visual style anchor consistently without duplicating', () => {
  const once = appendVisualStyleAnchor('Rainy alley in Tokyo', '1990s dark anime cel shading');
  assert.ok(once.includes('Visual style anchor: 1990s dark anime cel shading'));
  const twice = appendVisualStyleAnchor(once, '1990s dark anime cel shading');
  assert.equal(twice, once);
});

test('copilot quick edits mutate scenes deterministically and preserve valid export', () => {
  const initial = createInitialStudioProject();
  const faster = applyCopilotQuickEdit(initial, 'faster_pace');
  assert.ok(computeTotalDuration(faster.project.scenes) < computeTotalDuration(initial.scenes));
  assert.equal(validateProjectForExport(faster.project).ok, true);

  const hooked = applyCopilotQuickEdit(initial, 'stronger_hook');
  assert.ok(hooked.project.scenes[0].narration.startsWith('Detén el scroll:'));

  assert.equal(formatTimecode(300), '05:00');
  assert.equal(formatTimecode(65), '01:05');
});

test('costEstimator marks ffmpeg_local, huggingface, and edge_tts as $0 free while pricing replicate/apiframe/json2video', () => {
  const ff = estimateClientActionCost({
    action: 'video_generation',
    provider: 'ffmpeg_local',
    model: 'ffmpeg_local/cinematic-montage',
    durationSec: 6,
  });
  assert.equal(ff.isPaid, false);
  assert.equal(ff.estimatedUsd, 0);

  const hf = estimateClientActionCost({
    action: 'video_generation',
    provider: 'huggingface',
    model: 'huggingface/black-forest-labs/FLUX.1-schnell',
    durationSec: 5,
  });
  assert.equal(hf.isPaid, false);
  assert.equal(hf.estimatedUsd, 0);

  const rep = estimateClientActionCost({
    action: 'video_generation',
    provider: 'replicate',
    model: 'replicate/wan-video/wan-2.1-t2v-480p',
    durationSec: 5,
  });
  assert.equal(rep.isPaid, true);
  assert.equal(rep.estimatedUsd, 0.08);

  const edge = estimateClientActionCost({ action: 'tts', provider: 'edge_tts', textChars: 500 });
  assert.equal(edge.isPaid, false);
  assert.equal(edge.estimatedUsd, 0);
});

test('searchMediaM3 preserves Pexels results and checkGatewayHealth detects all 5 M4 video engines + Edge TTS', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/v1/health')) {
      return new Response(
        JSON.stringify({
          ok: true,
          contractVersion: '2.1.0',
          engines: {
            ingest: { status: 'online' },
            ai: { status: 'online', configuredProviders: ['groq', 'sambanova'] },
            media: { status: 'online', providers: { pexels: true, pixabay: true } },
            render: {
              status: 'online',
              providers: {
                json2video: true,
                apiframe: true,
                replicate: true,
                huggingface: true,
                ffmpegLocal: true,
                edgeTts: true,
              },
              capabilities: {
                videoGeneration: true,
                tts: true,
                compositionLocalFfmpeg: true,
              },
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.endsWith('/v1/account/usage')) {
      return new Response(JSON.stringify({ ok: true, account: { plan: 'pro', creditsRemaining: 5000 } }), { status: 200 });
    }
    if (url.includes('/v1/media/search')) {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            query: 'tokyo night',
            items: [
              {
                id: 'px_1',
                type: 'video',
                title: 'Tokyo Neon',
                source: 'pexels',
                downloadUrl: 'https://videos.pexels.com/video-files/1/demo.mp4',
                previewUrl: 'https://images.pexels.com/videos/1/thumb.jpg',
                duration: 6,
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const status = await checkGatewayHealth({ baseUrl: 'http://127.0.0.1:8787', token: 'TokPruebaFicticio' });
    assert.equal(status.online, true);
    assert.equal(status.authOk, true);
    assert.deepEqual(status.m4.activeVideoProviders, [
      'json2video',
      'apiframe',
      'replicate',
      'huggingface',
      'ffmpeg_local',
    ]);
    assert.equal(status.m4.ttsReady, true);
    assert.ok(status.m3.activeProviders.includes('pexels'));

    const media = await searchMediaM3({ baseUrl: 'http://127.0.0.1:8787', token: 'TokPruebaFicticio' }, 'tokio noche', 'video', '9:16');
    assert.equal(media.items.length, 1);
    assert.equal(media.items[0].source, 'pexels');
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('Token de licencia: se limpia lo pegado y no hay token por defecto', () => {
  assert.equal(normalizeLicenseToken('  Bearer TokNuevo123:pro:5000 '), 'TokNuevo123');
  assert.equal(normalizeLicenseToken('LICENSE_TOKENS=TokNuevo123:pro'), 'TokNuevo123');
  assert.equal(normalizeLicenseToken("'TokNuevo123'"), 'TokNuevo123');
  assert.equal(normalizeLicenseToken('dos palabras'), '');
  assert.equal(normalizeLicenseToken(undefined), '');
});
