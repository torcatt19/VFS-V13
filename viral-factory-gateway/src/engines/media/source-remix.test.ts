import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadGatewayConfig } from '../../core/config.js';
import { PersistentStateStore } from '../../core/state-store.js';
import { buildGatewayApp } from '../../app.js';
import { setAgentLlmForTests } from '../agents/agent-runtime.js';
import type { AgentLlm } from '../agents/types.js';
import { LOCAL_UPLOAD_DIR } from '../render/ffmpeg-local.js';
import { parseSceneOverrides } from '../../routes/director.js';
import { toolById } from '../tools/registry.js';
import {
  analyzeUploadedVideoScenes,
  detectAudioActivity,
  detectSceneCuts,
  extractBatchClips,
  extractSourceClip,
  listRemixManifests,
  loadRemixManifest,
  matchScriptToSourceScenes,
  probeUploadedMedia,
  snapRangeToSilence,
  transcribeSourceVideo,
} from './source-remix.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const meta = { provider: 'fake-remix', model: 'mock-v1', ms: 2, repaired: false };

function makeTempDir(prefix = 'vfs-rmx-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Genera un MP4 real de 6 s con 3 escenas visuales distintas (16:9) y un silencio claro de 1.2 s en el medio. */
function generateThreeSceneWithSilenceMp4(destPath: string): void {
  const res = spawnSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=640x360:d=2:r=24',
      '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:d=2:r=24',
      '-f', 'lavfi', '-i', 'color=c=lime:s=640x360:d=2:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.4',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1.2',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=2.4',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v];[3:a][4:a][5:a]concat=n=3:v=0:a=1[a]',
      '-map', '[v]',
      '-map', '[a]',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '30',
      '-c:a', 'aac',
      '-shortest',
      destPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(res.status, 0, `No se pudo generar vídeo de prueba: ${res.stderr}`);
}

function fakeVisionLlm(): AgentLlm {
  return {
    available: () => true,
    vision: () => true,
    async json<T>(p: { validate: (r: unknown) => T | null; images?: unknown[] }) {
      if (p.images && p.images.length > 0) {
        const raw = p.images.map((_, i) => ({
          sceneIndex: i + 1,
          visualDescription: `Escena visual ${i + 1} detectada por IA`,
          mainAction: 'Cambio de plano',
          shotType: i === 0 ? 'Plano general' : 'Primer plano',
          cameraMovement: 'Estático',
          environment: 'Estudio',
          mood: 'Energético',
          narrativeUtility: 'Gancho visual',
        }));
        const data = p.validate(raw);
        return data === null ? null : { data, meta };
      }
      const matchPayload = {
        continuityNote: 'Continuidad verificada entre clips reales y escenas pendientes.',
        matches: [
          {
            sceneIndex: 0,
            recommendedAction: 'reutilizar_fragmento',
            matchedClipId: 'clip-inexistente-999', // Debe descartarse por seguridad
            matchedSceneId: 'sc_1',
            recommendedRoute: 'video',
            reason: 'Prueba de descarte de ID alucinado.',
          },
        ],
      };
      const data = p.validate(matchPayload);
      return data === null ? null : { data, meta };
    },
  };
}

afterEach(() => {
  setAgentLlmForTests(null);
});

test('registro de herramientas: source_remix declara capacidades reales de FFmpeg', () => {
  const tool = toolById('source_remix');
  assert.ok(tool, 'Debe existir el manifiesto source_remix');
  assert.equal(tool.runtime.kind, 'ffmpeg');
  assert.ok(tool.capabilities.includes('analyze_scenes'));
  assert.ok(tool.capabilities.includes('extract_clip'));
  assert.equal(tool.evidence, 'real');
});

test(
  'Video Remix Pro FFmpeg real: silencios, highlight score, 9:16 blur, loudnorm, velocidad, lote, transcripción y manifiesto',
  { skip: !HAS_FFMPEG && 'sin FFmpeg' },
  async () => {
    const tmp = makeTempDir();
    const srcName = `src_${crypto.randomBytes(4).toString('hex')}.mp4`;
    const srcPath = path.join(tmp, srcName);
    generateThreeSceneWithSilenceMp4(srcPath);

    try {
      const store = new PersistentStateStore(path.join(tmp, 'state.json'));

      const metaProbe = await probeUploadedMedia(srcPath);
      assert.ok(metaProbe.durationSec >= 5.5 && metaProbe.durationSec <= 6.5, `duración inesperada: ${metaProbe.durationSec}`);
      assert.equal(metaProbe.width, 640);
      assert.equal(metaProbe.height, 360);
      assert.equal(metaProbe.hasAudio, true);

      // Inteligencia de audio: detectar el silencio real en el medio (2.4s – 3.6s)
      const audio = await detectAudioActivity(srcPath, metaProbe.durationSec, metaProbe.hasAudio);
      assert.equal(audio.hasAudio, true);
      assert.ok(audio.silenceCount >= 1, `debe detectar al menos 1 silencio real, obtuvo: ${JSON.stringify(audio)}`);
      assert.ok(audio.speechRatio > 0.5 && audio.speechRatio < 0.95);

      // Snap a silencio: debe ajustar 2.65s hacia el punto medio del silencio (~3.0s)
      const snapped = snapRangeToSilence(0.0, 2.65, audio.silences, metaProbe.durationSec, 0.75);
      assert.equal(snapped.snapped, true);
      assert.ok(snapped.endSec >= 2.6 && snapped.endSec <= 3.5);

      const cuts = await detectSceneCuts(srcPath, metaProbe.durationSec, undefined, 0.25);
      assert.ok(cuts.length >= 2);

      // Análisis completo + scoring de ganchos + persistencia
      const analysis = await analyzeUploadedVideoScenes({
        sourceAssetId: srcName,
        licenseId: 'lic-a',
        filePath: srcPath,
        stateStore: store,
        threshold: 0.25,
        maxScenes: 6,
        useAi: false,
        uploadDir: tmp,
      });
      assert.equal(analysis.analysisMode, 'ffmpeg_only');
      assert.ok(analysis.scenes.length >= 3);
      assert.ok(analysis.highlights.length >= 1);
      assert.ok(analysis.scenes.some((s) => s.isRecommendedHook));
      assert.ok(analysis.scenes.every((s) => s.highlightScore >= 15 && s.highlightScore <= 99));
      assert.ok(analysis.audioSummary.silenceCount >= 1);
      for (const sc of analysis.scenes) {
        assert.match(sc.frameUrl, /^\/v1\/media\/uploads\/rmx_[a-f0-9]+_s\d+\.jpg$/);
      }

      // Visión IA simulada
      const aiAnalysis = await analyzeUploadedVideoScenes({
        sourceAssetId: srcName,
        licenseId: 'lic-a',
        filePath: srcPath,
        stateStore: store,
        threshold: 0.25,
        maxScenes: 4,
        useAi: true,
        llm: fakeVisionLlm(),
        objective: 'Crear un short dinámico',
        uploadDir: tmp,
      });
      assert.equal(aiAnalysis.analysisMode, 'ffmpeg_ai');
      assert.ok(aiAnalysis.scenes.some((s) => /detectada por IA/.test(s.visualDescription)));

      // Recorte Pro: 16:9 → 9:16 con fondo blur, loudnorm -14 LUFS, velocidad 1.25x y snap a silencio
      const clipPro = await extractSourceClip({
        sourceAssetId: srcName,
        licenseId: 'lic-a',
        sourcePath: srcPath,
        startSec: 0,
        endSec: 2.65,
        label: 'Gancho vertical blur',
        includeAudio: true,
        reframe: '9:16_blur',
        normalizeAudio: true,
        speed: 1.25,
        snapToSilence: true,
        stateStore: store,
        uploadDir: tmp,
      });
      assert.equal(clipPro.width, 1080, '9:16_blur debe producir 1080px de ancho');
      assert.equal(clipPro.height, 1920, '9:16_blur debe producir 1920px de alto');
      assert.equal(clipPro.reframe, '9:16_blur');
      assert.equal(clipPro.normalizedAudio, true);
      assert.equal(clipPro.speed, 1.25);
      assert.equal(clipPro.snappedToSilence, true);
      assert.ok(clipPro.fileSizeBytes > 1000);

      // Rango inválido rechazado
      await assert.rejects(
        () =>
          extractSourceClip({
            sourceAssetId: srcName,
            licenseId: 'lic-a',
            sourcePath: srcPath,
            startSec: 2.0,
            endSec: 2.1,
            stateStore: store,
            uploadDir: tmp,
          }),
        /rango de recorte no es válido/i,
      );

      // Extracción por lotes
      const batch = await extractBatchClips({
        sourceAssetId: srcName,
        licenseId: 'lic-a',
        sourcePath: srcPath,
        ranges: [
          { startSec: 0, endSec: 1.5, label: 'Lote A' },
          { startSec: 4, endSec: 5.5, label: 'Lote B' },
        ],
        options: { reframe: '1:1_crop', normalizeAudio: false, speed: 1 },
        stateStore: store,
        uploadDir: tmp,
      });
      assert.equal(batch.length, 2);
      assert.equal(batch[0].width, 1080);
      assert.equal(batch[0].height, 1080);

      // Transcripción con aiEngine simulado y respaldo whisper_space
      const tr = await transcribeSourceVideo({
        sourceAssetId: srcName,
        licenseId: 'lic-a',
        filePath: srcPath,
        uploadDir: tmp,
        aiTranscribe: async () => ({
          provider: 'groq_whisper',
          model: 'whisper-large-v3',
          language: 'es',
          text: 'Hola mundo esto es una prueba real de transcripción.',
          hook: 'Hola mundo',
          segments: [],
        }),
      });
      assert.equal(tr.provider, 'groq_whisper');
      assert.match(tr.text, /prueba real/);

      const trFallback = await transcribeSourceVideo({
        sourceAssetId: srcName,
        licenseId: 'lic-a',
        filePath: srcPath,
        uploadDir: tmp,
        aiTranscribe: async () => { throw new Error('sin clave'); },
        whisperFallback: async () => ({ text: 'Respaldo desde Whisper Space.' }),
      });
      assert.equal(trFallback.provider, 'whisper_space');

      // Manifiesto persistido y aislamiento por licencia
      const loadedA = loadRemixManifest(srcName, 'lic-a', tmp);
      assert.ok(loadedA && loadedA.clips.length >= 3 && loadedA.transcript?.text);
      assert.equal(loadRemixManifest(srcName, 'lic-b', tmp), null);
      assert.equal(listRemixManifests('lic-a', tmp).length, 1);
      assert.equal(listRemixManifests('lic-b', tmp).length, 0);

      // matchScript con LLM: descarta IDs alucinados
      const aiMatch = await matchScriptToSourceScenes({
        licenseId: 'lic-a',
        sceneTexts: ['Intro con vídeo real'],
        scenes: analysis.scenes,
        clips: [clipPro],
        llm: fakeVisionLlm(),
      });
      assert.equal(aiMatch.sceneOverrides[0], null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test(
  'Gateway E2E Pro v2: upload → Range 206 → remixes → analyze → extract-batch → auto-highlight 9:16 → remix manifest → aislamiento',
  { skip: !HAS_FFMPEG && 'sin FFmpeg' },
  async () => {
    const tmp = makeTempDir('vfs-rmx-gw-');
    const mp4Path = path.join(tmp, 'sample.mp4');
    generateThreeSceneWithSilenceMp4(mp4Path);
    const mp4Buf = fs.readFileSync(mp4Path);

    const tokenA = 'dev-remix-token-a';
    const tokenB = 'dev-remix-token-b';

    const config = loadGatewayConfig({
      NODE_ENV: 'test',
      PORT: '8787',
      LICENSE_TOKENS: `${tokenA}:pro:100,${tokenB}:pro:100`,
      ADMIN_API_KEY: 'remix_test_admin_key',
    });

    const { app } = await buildGatewayApp(config, { stateFilePath: path.join(tmp, 'gw-state.json') });
    await app.ready();

    const createdFiles: string[] = [];

    try {
      // 1. Subir MP4
      const up = await app.inject({
        method: 'POST',
        url: '/v1/media/upload',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          base64: mp4Buf.toString('base64'),
          mimeType: 'video/mp4',
          filename: 'tres-escenas-silencio.mp4',
        },
      });
      assert.equal(up.statusCode, 200, up.body);
      const upJson = up.json() as { ok: boolean; asset: { id: string; url: string; kind: string } };
      const assetId = upJson.asset.id;
      createdFiles.push(path.join(LOCAL_UPLOAD_DIR, assetId));
      createdFiles.push(path.join(LOCAL_UPLOAD_DIR, `${assetId}.remix.json`));

      // 2. Range 206 y 416
      const rangeRes = await app.inject({
        method: 'GET',
        url: upJson.asset.url,
        headers: { authorization: `Bearer ${tokenA}`, range: 'bytes=0-1023' },
      });
      assert.equal(rangeRes.statusCode, 206);
      assert.equal(rangeRes.headers['accept-ranges'], 'bytes');
      assert.equal(rangeRes.rawPayload.byteLength, 1024);

      const badRange = await app.inject({
        method: 'GET',
        url: upJson.asset.url,
        headers: { authorization: `Bearer ${tokenA}`, range: `bytes=${mp4Buf.byteLength + 100}-${mp4Buf.byteLength + 200}` },
      });
      assert.equal(badRange.statusCode, 416);

      // 3. Aislamiento entre licencias y path traversal
      const unauth = await app.inject({ method: 'POST', url: `/v1/media/uploads/${assetId}/analyze-scenes`, payload: {} });
      assert.equal(unauth.statusCode, 401);

      const getB = await app.inject({ method: 'GET', url: upJson.asset.url, headers: { authorization: `Bearer ${tokenB}` } });
      assert.equal(getB.statusCode, 404);

      const trav = await app.inject({
        method: 'POST',
        url: `/v1/media/uploads/..%2F..%2Fetc%2Fpasswd/analyze-scenes`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {},
      });
      assert.ok(trav.statusCode === 400 || trav.statusCode === 404);

      // 4. Preset Auto-Highlight 9:16 blur (ejecuta análisis + extracción en un solo clic)
      const autoRes = await app.inject({
        method: 'POST',
        url: `/v1/media/uploads/${assetId}/auto-highlight`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { count: 2, reframe: '9:16_blur', normalizeAudio: true, snapToSilence: true },
      });
      assert.equal(autoRes.statusCode, 200, autoRes.body);
      const autoJson = autoRes.json() as {
        ok: boolean;
        analysis: { scenes: Array<{ frameAssetId: string; highlightScore: number }> };
        clips: Array<{ id: string; url: string; width: number; height: number }>;
        sceneOverrides: Array<{ kind: string; url: string }>;
      };
      assert.equal(autoJson.ok, true);
      assert.equal(autoJson.clips.length, 2);
      assert.equal(autoJson.clips[0].width, 1080);
      assert.equal(autoJson.clips[0].height, 1920);
      for (const sc of autoJson.analysis.scenes) {
        createdFiles.push(path.join(LOCAL_UPLOAD_DIR, sc.frameAssetId));
      }
      for (const c of autoJson.clips) {
        createdFiles.push(path.join(LOCAL_UPLOAD_DIR, c.id));
      }

      // Verificar compatibilidad directa con parseSceneOverrides del Director
      const parsed = parseSceneOverrides(autoJson.sceneOverrides);
      assert.ok(parsed.sceneOverrides && parsed.sceneOverrides.length === 2);

      // 5. Biblioteca persistida (/remixes antes de /:assetId) y aislamiento para tokenB
      const libA = await app.inject({ method: 'GET', url: '/v1/media/uploads/remixes', headers: { authorization: `Bearer ${tokenA}` } });
      assert.equal(libA.statusCode, 200, libA.body);
      const libAJson = libA.json() as { ok: boolean; sessions: Array<{ sourceAssetId: string; clipCount: number }> };
      assert.ok(libAJson.sessions.some((s) => s.sourceAssetId === assetId && s.clipCount === 2));

      const libB = await app.inject({ method: 'GET', url: '/v1/media/uploads/remixes', headers: { authorization: `Bearer ${tokenB}` } });
      assert.equal(libB.statusCode, 200);
      const libBJson = libB.json() as { ok: boolean; sessions: Array<{ sourceAssetId: string }> };
      assert.ok(!libBJson.sessions.some((s) => s.sourceAssetId === assetId));

      // 6. Recuperar manifiesto de sesión individual
      const sesA = await app.inject({ method: 'GET', url: `/v1/media/uploads/${assetId}/remix`, headers: { authorization: `Bearer ${tokenA}` } });
      assert.equal(sesA.statusCode, 200);
      const sesB = await app.inject({ method: 'GET', url: `/v1/media/uploads/${assetId}/remix`, headers: { authorization: `Bearer ${tokenB}` } });
      assert.equal(sesB.statusCode, 404);

      // 7. Extracción por lotes
      const batchRes = await app.inject({
        method: 'POST',
        url: `/v1/media/uploads/${assetId}/extract-batch`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          ranges: [{ startSec: 0, endSec: 1.2, label: 'Batch 1' }],
          reframe: '1:1_blur',
          normalizeAudio: false,
        },
      });
      assert.equal(batchRes.statusCode, 200, batchRes.body);
      const batchJson = batchRes.json() as { ok: boolean; clips: Array<{ id: string; width: number; height: number }> };
      assert.equal(batchJson.clips.length, 1);
      assert.equal(batchJson.clips[0].width, 1080);
      assert.equal(batchJson.clips[0].height, 1080);
      createdFiles.push(path.join(LOCAL_UPLOAD_DIR, batchJson.clips[0].id));
    } finally {
      await app.close();
      for (const f of createdFiles) {
        try { fs.rmSync(f, { force: true }); } catch {}
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
