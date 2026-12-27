import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRemixContextForAgents, saveRemixManifest } from '../media/source-remix.js';
import { directorPlanToBody, runDirectorAgent } from './director-agent.js';
import { runAgents } from './agent-runtime.js';
import { buildBrief } from '../render/director.js';
import type { AgentLlm } from './types.js';

const meta = { provider: 'mock-brain', model: 'm', ms: 1, repaired: false };

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vfs-rmx-agents-'));
}

function seedManifest(dir: string, licenseId: string, sourceAssetId: string, clipId: string) {
  const url = `/v1/media/uploads/${clipId}`;
  saveRemixManifest(
    {
      version: 2,
      sourceAssetId,
      licenseId,
      analysis: {
        sourceAssetId,
        sourceUrl: `/v1/media/uploads/${sourceAssetId}`,
        metadata: {
          durationSec: 12,
          width: 1080,
          height: 1920,
          fps: 30,
          videoCodec: 'h264',
          audioCodec: 'aac',
          hasAudio: true,
          audioChannels: 2,
          sampleRate: 44100,
          bitrateKbps: 2000,
          fileSizeBytes: 500000,
          formatName: 'mp4',
        },
        scenes: [
          {
            id: 'sc_1',
            index: 1,
            startSec: 0,
            endSec: 4,
            durationSec: 4,
            frameAssetId: 'rmx_f1.jpg',
            frameUrl: '/v1/media/uploads/rmx_f1.jpg',
            visualDescription: 'Presentador mostrando el producto real',
            mainAction: 'Demostración',
            shotType: 'Plano medio',
            cameraMovement: 'Estático',
            environment: 'Estudio',
            mood: 'Dinámico',
            narrativeUtility: 'Gancho real',
            analysisSource: 'ffmpeg_only',
            highlightScore: 88,
            highlightLabel: 'Gancho viral',
            scoreReasons: ['Audio activo'],
            silenceRatio: 0.05,
            isRecommendedHook: true,
          },
        ],
        analysisMode: 'ffmpeg_only',
        notes: 'ok',
        analyzedAt: new Date().toISOString(),
        audioSummary: {
          hasAudio: true,
          meanVolumeDb: -16,
          maxVolumeDb: -2,
          silenceCount: 1,
          totalSilenceSec: 0.5,
          speechRatio: 0.92,
          silences: [],
          speechSegments: [],
        },
        highlights: ['sc_1'],
      },
      clips: [
        {
          id: clipId,
          assetId: clipId,
          url,
          sourceAssetId,
          label: 'Gancho real del producto',
          startSec: 0,
          endSec: 4,
          durationSec: 4,
          width: 1080,
          height: 1920,
          hasAudio: true,
          fileSizeBytes: 250000,
          reframe: '9:16_blur',
          normalizedAudio: true,
          speed: 1,
          snappedToSilence: true,
          provenanceNote: 'test',
          createdAt: new Date().toISOString(),
        },
      ],
      transcript: {
        provider: 'groq_whisper',
        model: 'whisper-large-v3',
        language: 'es',
        text: 'Mira cómo funciona este producto en segundos.',
        hook: 'Mira cómo funciona',
        segments: [],
        transcribedAt: new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    },
    dir,
  );
  return url;
}

test('buildRemixContextForAgents: respeta opt-out, aislamiento de licencia y lista de clips autorizados', () => {
  const dir = makeTempDir();
  try {
    const clipUrl = seedManifest(dir, 'lic-1', 'up_src1.mp4', 'rmx_clip1.mp4');

    const ctx = buildRemixContextForAgents({ licenseId: 'lic-1', sourceRemixAssetId: 'up_src1.mp4', uploadDir: dir });
    assert.ok(ctx);
    assert.equal(ctx.clips.length, 1);
    assert.equal(ctx.clips[0].url, clipUrl);
    assert.match(ctx.promptBlock, /OPCIONAL/);
    assert.match(ctx.promptBlock, /Gancho real del producto/);
    assert.match(ctx.promptBlock, /Mira cómo funciona/);

    // Opt-out explícito: devuelve null
    assert.equal(buildRemixContextForAgents({ licenseId: 'lic-1', useRemixClips: false, uploadDir: dir }), null);

    // Aislamiento de licencia: otra licencia no ve los clips
    assert.equal(buildRemixContextForAgents({ licenseId: 'lic-2', sourceRemixAssetId: 'up_src1.mp4', uploadDir: dir }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Director decide libremente: reutilizar clip real en escena 1, ignorarlo en escena 2 y descartar IDs alucinados', async () => {
  const dir = makeTempDir();
  try {
    const clipUrl = seedManifest(dir, 'lic-1', 'up_src2.mp4', 'rmx_clip2.mp4');
    const remixCtx = buildRemixContextForAgents({ licenseId: 'lic-1', sourceRemixAssetId: 'up_src2.mp4', uploadDir: dir });
    assert.ok(remixCtx);

    let seenPrompt = '';
    const llm: AgentLlm = {
      available: () => true,
      vision: () => false,
      async json<T>(p: { user: string; validate: (r: unknown) => T | null }) {
        seenPrompt = p.user;
        const raw = {
          style: 'moderno',
          hookTreatment: 'directo',
          pacing: 'fast',
          scenes: [
            {
              route: 'ai',
              remixClipId: 'rmx_clip2.mp4', // El Director DECIDE usar el clip real
              visualPrompt: 'product demo',
              stockQuery: 'product demo',
              motion: 'zoom_in',
              transition: 'cut',
              characterBeat: 'none',
              why: 'Mejor usar el clip real del usuario.',
            },
            {
              route: 'stock',
              remixClipId: null, // El Director DECIDE NO usar Remix aquí
              visualPrompt: 'happy customer office',
              stockQuery: 'happy customer office',
              motion: 'pan_right',
              transition: 'fade',
              characterBeat: 'none',
              why: 'Aquí funciona mejor stock nuevo.',
            },
            {
              route: 'ai',
              remixClipId: 'rmx_inventado_999.mp4', // ID alucinado: debe ignorarse
              visualPrompt: 'futuristic skyline',
              stockQuery: 'city skyline night',
              motion: 'zoom_out',
              transition: 'zoom',
              characterBeat: 'none',
              why: 'Prueba de lista blanca.',
            },
          ],
        };
        const data = p.validate(raw);
        return data === null ? null : { data, meta };
      },
    };

    const caps = { aiVideo: true, aiImage: true, stock: true, stickman: false, blender: false };
    const plan = await runDirectorAgent(llm, {
      sceneTexts: ['Mira este producto real.', 'Así ahorran tiempo los equipos.', 'El futuro de la producción.'],
      purpose: 'viral',
      platform: 'vertical',
      caps,
      attempt: 1,
      radarBlock: '',
      character: false,
      remixBlock: remixCtx.promptBlock,
      remixClips: remixCtx.clips,
    });

    assert.ok(plan);
    assert.match(seenPrompt, /rmx_clip2\.mp4/);
    assert.equal(plan.scenes[0].remixClipUrl, clipUrl);
    assert.equal(plan.scenes[1].remixClipUrl, undefined);
    assert.equal(plan.scenes[2].remixClipUrl, undefined);

    const body = directorPlanToBody(plan, { sceneMedia: [{ kind: 'auto' }, { kind: 'auto' }, { kind: 'auto' }] });
    assert.deepEqual(body.sceneMedia[0], { kind: 'video', url: clipUrl });
    assert.equal(body.sceneMedia[1].kind, 'stock');
    assert.equal(body.sceneMedia[2].kind, 'ai');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runAgents integra remixContext e informa honestamente cuando el Director decide NO usar clips', async () => {
  const dir = makeTempDir();
  try {
    seedManifest(dir, 'lic-1', 'up_src3.mp4', 'rmx_clip3.mp4');
    const remixCtx = buildRemixContextForAgents({ licenseId: 'lic-1', sourceRemixAssetId: 'up_src3.mp4', uploadDir: dir });
    const caps = { aiVideo: false, aiImage: false, stock: true, stickman: false, blender: false };
    const input = {
      text: 'Primera escena de ejemplo. Segunda escena de ejemplo.',
      purpose: 'viral' as const,
      platform: 'vertical' as const,
      sourceRemixAssetId: 'up_src3.mp4',
    };
    const brief = buildBrief(input, caps, 1);

    const llm: AgentLlm = {
      available: () => true,
      vision: () => false,
      async json<T>(p: { validate: (r: unknown) => T | null; trace?: { agent: string } }) {
        if (p.trace?.agent === 'producer') return null;
        const data = p.validate({
          style: 'limpio',
          hookTreatment: 'pregunta',
          pacing: 'balanced',
          scenes: brief.sceneTexts.map(() => ({
            route: 'stock',
            remixClipId: null, // Decide explícitamente NO usar Remix
            visualPrompt: 'clean workspace',
            stockQuery: 'clean workspace',
            motion: 'zoom_in',
            transition: 'fade',
            characterBeat: 'none',
            why: 'Prefiero stock limpio.',
          })),
        });
        return data === null ? null : { data, meta };
      },
    };

    const out = await runAgents({
      llm,
      licenseId: 'lic-1',
      input,
      brief,
      rawCaps: caps,
      attempt: 1,
      radarBlock: '',
      remixContext: remixCtx,
    });
    assert.equal(out.agentsRun.director, 'ai');
    assert.match(out.notes.director || '', /evaluó 1 clips y eligió otras rutas/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
