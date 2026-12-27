import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// fileURLToPath: en Windows `pathname` da «/C:/…» con espacios codificados y la ruta no existe.
const EXT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadClassicScript(filename, extraGlobals = {}) {
  const code = fs.readFileSync(path.join(EXT_DIR, filename), 'utf8');
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    URL,
    URLSearchParams,
    Blob,
    Uint8Array,
    ArrayBuffer,
    Buffer,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
    console,
    ...extraGlobals
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename });
  return { exports: mod.exports, sandbox };
}

const { exports: bg } = loadClassicScript('background.js');
const { exports: inject } = loadClassicScript('inject.js');
const { exports: adapter, sandbox: adapterSandbox } = loadClassicScript('studio-gateway-adapter.js');
const { exports: proUi } = loadClassicScript('studio-pro-ui.js');

test('manifest.json is valid MV3 with MAIN inject and ISOLATED bridge + adapter + studio + pro-ui order', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.action.default_popup, 'popup.html');

  const mainCs = manifest.content_scripts.find((c) => c.world === 'MAIN');
  const isoCs = manifest.content_scripts.find((c) => c.world === 'ISOLATED');
  assert.ok(mainCs, 'MAIN content script must exist');
  assert.ok(isoCs, 'ISOLATED content script must exist');
  assert.deepEqual(mainCs.js, ['radar-core.js', 'inject.js']);
  assert.deepEqual(isoCs.js, ['mv3-bridge.js', 'studio-gateway-adapter.js', 'studio.js', 'studio-pro-ui.js']);
  assert.ok(mainCs.matches.includes('https://www.youtube.com/*'));
  assert.ok(isoCs.matches.includes('https://www.tiktok.com/*'));
});

test('studio-pro-ui.js pure helpers format timecodes, counts, engine states, transcript and channel filters', () => {
  assert.equal(proUi.formatTimecode(0), '00:00');
  assert.equal(proUi.formatTimecode(75), '01:15');
  assert.equal(proUi.formatCompactNumber(1520000), '1.5M');
  assert.equal(proUi.formatCompactNumber(14300), '14.3K');

  assert.deepEqual({ ...proUi.mapEngineStatusLabel({ enabled: true, status: 'online' }, true) }, {
    text: 'En línea',
    tone: 'online'
  });
  assert.deepEqual({ ...proUi.mapEngineStatusLabel({ enabled: false, status: 'disabled' }, true) }, {
    text: 'Desactivado',
    tone: 'disabled'
  });
  assert.deepEqual({ ...proUi.mapEngineStatusLabel({ enabled: true, status: 'online' }, false) }, {
    text: 'Sin conexión',
    tone: 'offline'
  });

  const segs = [
    { start: 0, text: 'Cómo retener audiencia en tres segundos' },
    { start: 4, text: 'Usa un corte rápido visual' }
  ];
  assert.equal(proUi.filterTranscriptSegments(segs, 'retener').length, 1);
  assert.equal(proUi.filterTranscriptSegments(segs, '').length, 2);

  const vids = [
    { videoId: 'a', isOutlier: true },
    { videoId: 'b', isOutlier: false }
  ];
  assert.equal(proUi.filterChannelVideos(vids, true).length, 1);
  assert.equal(proUi.filterChannelVideos(vids, false).length, 2);
});

test('background.js security: validates Gateway URLs, blocks insecure schemes & path traversal, masks tokens', () => {
  assert.equal(bg.validateGatewayBaseUrl('https://api.viralfactory.io/'), 'https://api.viralfactory.io');
  assert.equal(bg.validateGatewayBaseUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.equal(bg.validateGatewayBaseUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');

  assert.throws(() => bg.validateGatewayBaseUrl('http://evil.example.com'), /HTTPS/i);
  assert.throws(() => bg.validateGatewayBaseUrl('javascript:alert(1)'), /inválida|HTTPS/i);
  assert.throws(() => bg.validateGatewayBaseUrl('https://user:pass@api.example.com'), /credenciales/i);

  const built = bg.buildGatewayEndpointUrl('https://api.viralfactory.io', '/v1/media/search', { q: 'neon city', limit: 10 });
  assert.equal(built, 'https://api.viralfactory.io/v1/media/search?q=neon+city&limit=10');

  assert.throws(() => bg.buildGatewayEndpointUrl('https://api.viralfactory.io', '/admin/secret'), /\/v1\//);
  assert.throws(() => bg.buildGatewayEndpointUrl('https://api.viralfactory.io', '/v1/../admin'), /inválida/i);

  const safeCfg = bg.sanitizeConfigForClient({
    enabled: true,
    baseUrl: 'http://localhost:8787',
    studioWebUrl: 'http://localhost:3000',
    licenseToken: 'vf_live_super_secret_token_9876'
  });
  assert.equal(safeCfg.hasLicenseToken, true);
  assert.equal(safeCfg.tokenHint, 'vf_l••••9876');
  assert.equal(safeCfg.studioWebUrl, 'http://localhost:3000');
  assert.equal('licenseToken' in safeCfg, false, 'Raw licenseToken must never be returned to client scripts');
});

test('inject.js classifies YouTube, Shorts, Channels, TikTok, Instagram, and Facebook URLs accurately', () => {
  const ytVid = inject.classifyPageUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'Test Video - YouTube');
  assert.equal(ytVid.platform, 'youtube');
  assert.equal(ytVid.kind, 'video');
  assert.equal(ytVid.videoId, 'dQw4w9WgXcQ');
  assert.equal(ytVid.title, 'Test Video');

  const ytShort = inject.classifyPageUrl('https://www.youtube.com/shorts/abc123XYZ09', 'Short');
  assert.equal(ytShort.kind, 'video');
  assert.equal(ytShort.videoId, 'abc123XYZ09');

  const ytChan = inject.classifyPageUrl('https://www.youtube.com/@MrBeast/videos', 'MrBeast - YouTube');
  assert.equal(ytChan.kind, 'channel');
  assert.equal(ytChan.channelHandle, '@MrBeast');

  const ttChan = inject.classifyPageUrl('https://www.tiktok.com/@creator_pro', 'Creator');
  assert.equal(ttChan.platform, 'tiktok');
  assert.equal(ttChan.kind, 'channel');

  const igReel = inject.classifyPageUrl('https://www.instagram.com/reel/CxYz12345/', 'Reel');
  assert.equal(igReel.platform, 'instagram');
  assert.equal(igReel.kind, 'video');
  assert.equal(igReel.videoId, 'CxYz12345');
});

test('studio-gateway-adapter.js maps Motor 1 Video & Channel Ingest, Motor 2 AI, Motor 3 Media, and Motor 4 TTS', async () => {
  adapterSandbox.__VF_MV3_BRIDGE__ = {
    gateway: {
      isEnabled: () => true,
      shouldFallbackToLocal: () => true,
      getCachedStatus: () => ({ connected: true, engines: { ingest: { status: 'online' } } }),
      aiComplete: async (payload) => ({
        provider: 'groq',
        model: 'llama-4-scout',
        json: { hook: '3 segundos que cambian tu edición', promptLen: payload.prompt.length },
        text: '',
        usage: { inputTokens: 120, outputTokens: 80 }
      }),
      aiTranscribe: async () => ({
        text: 'Hola mundo esto es un gancho viral',
        hook: 'Hola mundo',
        language: 'es',
        segments: [{ start: 0, end: 2.1, text: 'Hola mundo' }]
      }),
      mediaSearch: async () => ({
        items: [
          {
            id: 'pxb_101',
            source: 'Pixabay',
            type: 'video',
            title: 'Tokyo Night Neon',
            downloadUrl: 'https://cdn.pixabay.com/video/101/clip.mp4',
            previewUrl: 'https://cdn.pixabay.com/101.jpg',
            proxyUrl: '/v1/media/proxy?url=...',
            width: 1080,
            height: 1920,
            duration: 6
          }
        ]
      }),
      mediaProxyBlob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' }),
      tts: async () => ({
        provider: 'elevenlabs',
        mimeType: 'audio/mpeg',
        audioBase64: Buffer.from('fake-mp3').toString('base64'),
        words: [
          { w: 'Hola', start: 0, end: 0.4 },
          { w: 'mundo', start: 0.45, end: 0.9 }
        ]
      }),
      ingestVideo: async (url) => ({
        cached: false,
        platform: 'youtube',
        url,
        videoId: 'dQw4w9WgXcQ',
        metadata: {
          title: 'Cómo retener 80% en Shorts',
          author: 'StudioLab',
          durationSec: 42,
          views: 250000,
          likes: 18000,
          comments: 420,
          thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
        },
        transcript: {
          source: 'youtube_captions',
          language: 'es',
          fullText: 'Si pierdes al público en dos segundos nadie verá el final.',
          segments: [{ start: 0, end: 3.0, text: 'Si pierdes al público en dos segundos' }]
        },
        peakClips: [{ id: 'clip_1', start: 0, end: 12, duration: 12, title: 'Hook inicial', hookScore: 94 }],
        viralSkeleton: {
          formatName: 'Retención 3-Segundos',
          hookType: 'advertencia',
          hookVerbalPattern: 'Si cometes [ERROR], pierdes [RESULTADO]',
          hookVisualPattern: 'Zoom rápido + subtítulo rojo',
          estimatedCutPaceSec: 1.5,
          retentionBeats: [{ phase: 'Hook', timeRange: '0-3s', purpose: 'Romper patrón', editorDirection: 'Corte seco' }],
          whyItWorks: 'Promete una solución inmediata al dolor principal.',
          reusableFormula: 'Hook de advertencia -> Prueba visual -> 3 pasos -> CTA',
          suggestedIdeas: ['Idea 1', 'Idea 2'],
          suggestedScriptSeed: { topic: 'Retención en Shorts', hook: 'No hagas esto en el segundo 1' }
        }
      }),
      ingestChannel: async () => ({
        platform: 'youtube',
        channel: { name: 'StudioLab', handle: '@StudioLab' },
        videos: [
          {
            videoId: 'vid1',
            title: 'Outlier Mega Viral',
            url: 'https://www.youtube.com/watch?v=vid1',
            thumbnailUrl: 'https://i.ytimg.com/vi/vid1/hqdefault.jpg',
            views: 900000,
            durationSec: 35,
            outlierRatio: 4.5,
            isOutlier: true
          }
        ]
      })
    }
  };

  assert.equal(adapter.isActive(), true);

  const aiRes = await adapter.completeAI({ promptText: 'Genera un guion JSON', labeledImages: [] });
  assert.equal(aiRes.provider, 'gateway:groq');
  assert.equal(aiRes.result.hook, '3 segundos que cambian tu edición');

  const trRes = await adapter.transcribeRecord({
    record: { author: 'creator', videoUrl: 'https://cdn.example.com/clip.mp4' },
    downloadBlobFn: async () => new Blob([new Uint8Array([9, 8, 7])], { type: 'video/mp4' })
  });
  assert.equal(trRes.hook, 'Hola mundo');

  const mediaRes = await adapter.searchMedia({ query: 'neon', type: 'video', aspect: '9:16' });
  assert.equal(mediaRes.length, 1);
  assert.equal(mediaRes[0].kind, 'video');
  assert.equal(mediaRes[0].source, 'Pixabay');

  const ttsRes = await adapter.synthesizeVoice({
    text: 'Hola mundo',
    provider: 'elevenlabs',
    voiceConfig: { elevenVoiceId: 'pNInz6obpgDQGcFmaJgB' },
    decodeAudioFn: async (ab) => ({ duration: 1.0, byteLength: ab.byteLength }),
    estimateTimingsFn: () => []
  });
  assert.equal(ttsRes.engine, 'Gateway · ELEVENLABS');
  assert.equal(ttsRes.words.length, 2);

  const vidIngest = await adapter.ingestUrl({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
  assert.equal(vidIngest.kind, 'video');
  assert.equal(vidIngest.record.uid, 'youtube_dQw4w9WgXcQ');
  assert.equal(vidIngest.record.dna.nombre_formato, 'Retención 3-Segundos');
  assert.equal(vidIngest.record.peakClips.length, 1);

  const chIngest = await adapter.ingestUrl({ url: 'https://www.youtube.com/@StudioLab' });
  assert.equal(chIngest.kind, 'channel');
  assert.equal(chIngest.records.length, 1);
  assert.equal(chIngest.records[0].isOutlier, true);

  delete adapterSandbox.__VF_MV3_BRIDGE__;
});

test('Contract 2.1.0: Extension adapter supports parsedJson, pipeline concept, real AI video clips, and Tampermonkey bridge aligns', async () => {
  assert.equal(adapter.contractVersion, '2.1.0');

  adapterSandbox.__VF_MV3_BRIDGE__ = {
    gateway: {
      isEnabled: () => true,
      aiComplete: async () => ({
        provider: 'groq',
        model: 'llama-4-scout',
        parsedJson: { concepto: 'Alineado con contrato 2.1.0' },
        text: ''
      }),
      generatePipelineConcept: async (payload) => ({
        conceptTitle: payload.topic,
        scenes: [{ order: 1, title: 'Hook', narration: 'Texto real', durationSec: 3 }]
      }),
      listVideoModels: async () => [{ id: 'fal-ai/kling-video/v1.6/standard/text-to-video', provider: 'fal' }],
      generateVideoClip: async (payload) => ({
        id: 'job_vid_1',
        kind: 'video_generation',
        model: payload.model,
        status: 'queued'
      }),
      createRenderJob: async (payload) => ({
        id: 'job_img_1',
        kind: 'image_generation',
        model: payload.model,
        status: 'processing'
      }),
      exportStudioProject: async (payload) => ({
        id: 'job_exp_1',
        kind: 'composition_export',
        status: 'processing',
        title: payload.title
      }),
      getRenderJob: async (jobId) => ({
        id: jobId,
        status: 'completed',
        outputUrl: `https://v3.fal.media/files/${jobId}.mp4`
      }),
      listRenderJobs: async () => [{ id: 'job_vid_1', status: 'completed' }],
      cancelRenderJob: async (jobId) => ({ id: jobId, status: 'cancelled' }),
      listAssets: async () => [{ id: 'asset_1', kind: 'video' }],
      getAccountLedger: async () => [{ id: 'led_1', delta: -10, reason: 'render_video' }]
    }
  };

  const aiParsed = await adapter.completeAI({ promptText: 'JSON test', labeledImages: [] });
  assert.equal(aiParsed.result.concepto, 'Alineado con contrato 2.1.0');

  const concept = await adapter.generateConceptFromRecord({
    record: { caption: 'Retención 3s', viralSkeleton: { formatName: 'Hook 3s' } }
  });
  assert.equal(concept.scenes.length, 1);

  const models = await adapter.listVideoModels();
  assert.equal(models[0].id, 'fal-ai/kling-video/v1.6/standard/text-to-video');

  const vidJob = await adapter.generateVideoClip({
    model: 'fal-ai/kling-video/v1.6/standard/text-to-video',
    prompt: 'Cinematic night skyline'
  });
  assert.equal(vidJob.kind, 'video_generation');

  const imgJob = await adapter.generateImageClip({
    prompt: 'Rainy Tokyo neon street',
    aspectRatio: '9:16'
  });
  assert.equal(imgJob.kind, 'image_generation');

  const polled = await adapter.pollRenderJobUntilComplete('job_vid_1', { intervalMs: 50, timeoutMs: 1000 });
  assert.equal(polled.status, 'completed');
  assert.match(polled.outputUrl, /\.mp4$/);

  const listed = await adapter.listRenderJobs(10);
  assert.equal(listed.length, 1);

  const cancelled = await adapter.cancelRenderJob('job_vid_1');
  assert.equal(cancelled.status, 'cancelled');

  const assets = await adapter.listAssets();
  assert.equal(assets[0].kind, 'video');

  const ledger = await adapter.getAccountLedger();
  assert.equal(ledger[0].delta, -10);

  const expJob = await adapter.exportProject({ title: 'Demo MP4', scenes: [] });
  assert.equal(expJob.kind, 'composition_export');

  delete adapterSandbox.__VF_MV3_BRIDGE__;

  // Verify Tampermonkey Userscript Gateway Bridge loads cleanly and shares contract 2.1.0
  const tmPath = path.resolve(EXT_DIR, '..', 'viral-factory-userscript', 'viral-factory-studio-gateway.user.js');
  const tmCode = fs.readFileSync(tmPath, 'utf8');
  const tmStore = {};
  const tmMod = { exports: {} };
  const tmSandbox = {
    module: tmMod,
    exports: tmMod.exports,
    URL,
    GM_getValue: (k, d) => (k in tmStore ? tmStore[k] : d),
    GM_setValue: (k, v) => {
      tmStore[k] = v;
    },
    GM_openInTab: () => {},
    GM_registerMenuCommand: () => {},
    location: { href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    console
  };
  vm.runInNewContext(tmCode, tmSandbox, { filename: 'viral-factory-studio-gateway.user.js' });
  const tmClient = tmMod.exports;
  assert.equal(tmClient.contractVersion, '2.1.0');
  assert.equal(tmClient.getConfig().licenseToken, '', 'sin token por defecto (el antiguo quedó expuesto)');
  assert.equal(tmClient.getConfig().studioWebUrl, 'http://localhost:3000');
  assert.equal(typeof tmClient.listJobs, 'function');
  assert.equal(typeof tmClient.listAssets, 'function');
  assert.equal(typeof tmClient.getAccountLedger, 'function');
  const studioUrl = tmClient.openWebStudio('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  const parsedTmStudio = new URL(studioUrl);
  assert.equal(parsedTmStudio.origin, 'http://localhost:3000');
  assert.equal(parsedTmStudio.searchParams.get('radar'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(parsedTmStudio.searchParams.get('gateway'), 'http://127.0.0.1:8787');
});

test('Unified Embedded Web Studio: manifest CSP, web_accessible_resources, Studio :3000 priority, :8787 iframe guard, and movable drawer/FAB clamping', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  const csp = manifest.content_security_policy?.extension_pages || '';
  assert.match(csp, /frame-src[^;]*http:\/\/localhost:\*/i);
  assert.match(csp, /http:\/\/127\.0\.0\.1:\*/i);

  const war = Array.isArray(manifest.web_accessible_resources) ? manifest.web_accessible_resources[0] : null;
  assert.ok(war, 'web_accessible_resources must expose popup.html & popup.js for CSP-safe in-page drawer');
  assert.ok(war.resources.includes('popup.html'));
  assert.ok(war.resources.includes('popup.js'));
  assert.ok(war.matches.includes('https://www.youtube.com/*'));

  // Default Gateway (:8787), sin token por defecto, and Web Studio (:3000) configuration
  assert.equal(bg.DEFAULT_GATEWAY_CONFIG.baseUrl, 'http://127.0.0.1:8787');
  assert.equal(bg.DEFAULT_GATEWAY_CONFIG.studioWebUrl, 'http://localhost:3000');
  assert.equal(bg.DEFAULT_GATEWAY_CONFIG.licenseToken, '');
  // Token pegado de cualquier forma → solo el token; tokens retirados no se usan.
  assert.equal(bg.normalizeLicenseToken('  Bearer TokNuevo123:pro:5000 '), 'TokNuevo123');
  assert.equal(bg.normalizeLicenseToken('LICENSE_TOKENS=TokNuevo123:pro'), 'TokNuevo123');
  assert.equal(bg.normalizeLicenseToken('"TokNuevo123"'), 'TokNuevo123');
  assert.equal(bg.normalizeLicenseToken('dos palabras'), '');
  // Dirección sin http:// local → se completa; un token en el campo de dirección → mensaje claro.
  assert.equal(bg.validateGatewayBaseUrl('localhost:8787'), 'http://localhost:8787');
  assert.equal(bg.validateGatewayBaseUrl('127.0.0.1:8787/'), 'http://127.0.0.1:8787');
  assert.throws(() => bg.validateGatewayBaseUrl('TokNuevo123'), /parece un token/i);

  // Strict :8787 iframe / Studio URL guard
  assert.equal(bg.isGatewayApiUrl('http://127.0.0.1:8787', 'http://127.0.0.1:8787'), true);
  assert.equal(bg.isGatewayApiUrl('http://localhost:8787', 'http://127.0.0.1:8787'), true);
  assert.equal(bg.sanitizeStudioWebUrl('http://127.0.0.1:8787', 'http://127.0.0.1:8787'), 'http://localhost:3000');
  assert.equal(proUi.isGatewayPortUrl('http://127.0.0.1:8787', 'http://127.0.0.1:8787'), true);
  assert.equal(
    new URL(bg.buildEmbeddedStudioUrl('http://127.0.0.1:8787', { gatewayUrl: 'http://127.0.0.1:8787' })).origin,
    'http://localhost:3000'
  );

  // Studio probing: :3000 primary -> 127.0.0.1:3000 -> fallback :5173
  const probed = [];
  const fallbackRes = await bg.resolveStudioUrlWithProbe('http://localhost:3000', null, async (url) => {
    probed.push(url);
    return url === 'http://localhost:5173';
  });
  assert.equal(fallbackRes.reachable, true);
  assert.equal(fallbackRes.resolvedUrl, 'http://localhost:5173');
  assert.equal(fallbackRes.usedFallback, true);
  assert.deepEqual(probed, ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:5173']);

  // Graceful offline handling without throwing
  const offlineRes = await bg.resolveStudioUrlWithProbe('http://localhost:3000', null, async () => false);
  assert.equal(offlineRes.reachable, false);
  assert.equal(offlineRes.resolvedUrl, 'http://localhost:3000');
  assert.ok(offlineRes.error.length > 0);

  // Embedded Studio URL construction preserves gateway :8787 & radar sync params
  const embedUrl = bg.buildEmbeddedStudioUrl('http://localhost:3000', {
    embedded: true,
    surface: 'drawer',
    gatewayUrl: 'http://127.0.0.1:8787',
    radarUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    radarKind: 'video',
    syncNonce: 12345
  });
  const parsedEmbed = new URL(embedUrl);
  assert.equal(parsedEmbed.origin, 'http://localhost:3000');
  assert.equal(parsedEmbed.searchParams.get('embedded'), '1');
  assert.equal(parsedEmbed.searchParams.get('surface'), 'drawer');
  assert.equal(parsedEmbed.searchParams.get('gateway'), 'http://127.0.0.1:8787');
  assert.equal(parsedEmbed.searchParams.get('radar'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(parsedEmbed.searchParams.get('sync'), '12345');

  // Drawer & FAB viewport clamping keeps floating controls on-screen after drag/resize/reopen
  const clampedOffscreen = proUi.clampDrawerRect(
    { left: 4000, top: -200, width: 2400, height: 1800 },
    { width: 1280, height: 720 }
  );
  assert.ok(clampedOffscreen.left >= 12);
  assert.ok(clampedOffscreen.top >= 12);
  assert.ok(clampedOffscreen.width <= 1256);
  assert.ok(clampedOffscreen.height <= 696);

  const clampedTiny = proUi.clampDrawerRect(
    { left: 100, top: 100, width: 120, height: 80 },
    { width: 1280, height: 720 }
  );
  assert.equal(clampedTiny.width, 480);
  assert.equal(clampedTiny.height, 360);

  const clampedFab = proUi.clampFabPos({ left: -50, top: 5000 }, { width: 170, height: 38 }, { width: 1280, height: 720 });
  assert.ok(clampedFab.left >= 10);
  assert.ok(clampedFab.top <= 720 - 38 - 10);

  // Adapter live radar sync forwarding
  let syncedPayload = null;
  adapterSandbox.__VF_MV3_BRIDGE__ = {
    syncRadarToStudio: async (payload) => {
      syncedPayload = payload;
      return { ok: true, syncState: { activeRadarUrl: payload.url } };
    }
  };
  const syncRes = await adapter.syncRadarToStudio({
    url: 'https://www.youtube.com/@MrBeast',
    title: 'MrBeast'
  });
  assert.equal(syncRes.ok, true);
  assert.equal(syncedPayload.kind, 'channel');
  assert.equal(syncedPayload.platform, 'youtube');
  delete adapterSandbox.__VF_MV3_BRIDGE__;
});


