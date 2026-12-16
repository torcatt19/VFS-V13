// Reparación de la integración de Stickman (v14.6): validación del MP4, respaldo cuando falla, rutas permitidas por la
// estrategia del Director, renders reales 9:16 y 16:9 y un montaje con varias escenas de fuentes distintas.
// Las pruebas que dibujan de verdad necesitan VF_STICKMAN_DIR (repositorio instalado); sin él se saltan.
// Ninguna prueba sale a Internet: `fetch` se intercepta y cualquier llamada externa hace fallar la prueba.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';
import { decideSpend, spendClassOf } from '../../core/spend-guard.js';
import { LOCAL_RENDER_DIR, LOCAL_UPLOAD_DIR } from '../render/ffmpeg-local.js';
import { buildBrief, planSceneMix } from '../render/director.js';
import { StickmanVideoAdapter, STICKMAN_MAX_SEC, stickmanSpecFor, validateStickmanClip } from './adapters/stickman.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const DIR = process.env.VF_STICKMAN_DIR || '';
const ready = hasFfmpeg && DIR && fs.existsSync(path.join(DIR, 'node_modules', '@napi-rs', 'canvas'));
const EVID = process.env.VF_EVIDENCE_DIR || '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vfs-stk-int-'));

const probe = (file: string) => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { encoding: 'utf8' });
  const j = JSON.parse(r.stdout) as { streams: Array<Record<string, string | number>>; format: { duration: string } };
  const v = j.streams.find((s) => s.codec_type === 'video')!;
  const [a, b] = String(v.avg_frame_rate).split('/').map(Number);
  return { width: Number(v.width), height: Number(v.height), codec: String(v.codec_name), pix: String(v.pix_fmt), fps: a / b, duration: Number(j.format.duration), audio: j.streams.some((s) => s.codec_type === 'audio') };
};
const evidence = (file: string, name: string) => {
  if (!EVID) return;
  fs.mkdirSync(EVID, { recursive: true });
  fs.copyFileSync(file, path.join(EVID, name));
  fs.writeFileSync(path.join(EVID, `${name}.ffprobe.json`), JSON.stringify(probe(file), null, 2));
};
const testClip = (file: string, w: number, h: number, sec: number) =>
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${w}x${h}:r=30:d=${sec}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]).status === 0;

/** Sin red: cualquier fetch fuera de localhost se anota y la prueba lo comprueba al final. */
function guardNetwork(): { calls: string[]; restore: () => void } {
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    throw new Error(`red bloqueada en la prueba: ${url}`);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

async function waitJob(app: Awaited<ReturnType<typeof buildGatewayApp>>['app'], H: Record<string, string>, id: string, tries = 900) {
  let job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
  for (let i = 0; i < tries && job.status !== 'completed' && job.status !== 'failed'; i++) {
    await new Promise((r) => setTimeout(r, 400));
    job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
  }
  return job;
}

// Carpeta «instalada» falsa: pasa la comprobación de instalación, pero el motor de dibujo no existe → el trabajador falla
// de verdad (no es un simulacro del adaptador: es el mismo proceso hijo que en producción, con un error real).
function brokenStickmanDir(): string {
  const d = path.join(tmp, 'broken', 'skills', 'directing-stickman-videos');
  fs.mkdirSync(path.join(d, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(d, 'node_modules', '@napi-rs', 'canvas'), { recursive: true });
  fs.writeFileSync(path.join(d, 'scripts', 'autopilot-render.mjs'), 'export {};\n');
  return d;
}

test('validación del MP4: acepta un clip correcto y rechaza vacío, corrupto, orientación equivocada y clip corto', { skip: hasFfmpeg ? false : 'sin ffmpeg/ffprobe' }, async () => {
  const good = path.join(tmp, 'good.mp4');
  assert.ok(testClip(good, 720, 1280, 4.4));
  const ok = await validateStickmanClip(good, { aspect: '9:16', durationSec: 4 }, 'ffprobe');
  assert.equal(ok.ok, true, ok.reason);
  assert.deepEqual([ok.width, ok.height, ok.codec, ok.fps], [720, 1280, 'h264', 30]);
  assert.match(String((await validateStickmanClip(good, { aspect: '16:9', durationSec: 4 }, 'ffprobe')).reason), /orientación/);
  assert.match(String((await validateStickmanClip(good, { aspect: '9:16', durationSec: 8 }, 'ffprobe')).reason), /más corto/);
  const empty = path.join(tmp, 'empty.mp4');
  fs.writeFileSync(empty, '');
  assert.match(String((await validateStickmanClip(empty, { aspect: '9:16', durationSec: 4 }, 'ffprobe')).reason), /vacío/);
  const junk = path.join(tmp, 'junk.mp4');
  fs.writeFileSync(junk, Buffer.alloc(20_000, 7));
  assert.match(String((await validateStickmanClip(junk, { aspect: '9:16', durationSec: 4 }, 'ffprobe')).reason), /ffprobe/);
  assert.match(String((await validateStickmanClip(path.join(tmp, 'no-existe.mp4'), { aspect: '9:16', durationSec: 4 }, 'ffprobe')).reason), /no dejó/);
});

test('adaptador: un trabajador que dice «ok» pero deja un MP4 corrupto se rechaza y el archivo se borra', { skip: hasFfmpeg ? false : 'sin ffmpeg/ffprobe' }, async () => {
  const worker = path.join(tmp, 'liar-worker.mjs');
  fs.writeFileSync(worker, "import fs from 'node:fs';\nconst o = process.argv[process.argv.indexOf('--out') + 1];\nfs.writeFileSync(o, Buffer.alloc(50000, 1));\nconsole.log(JSON.stringify({ ok: true, width: 720, height: 1280, durationSec: 4 }));\n");
  const dir = brokenStickmanDir();
  const prev = fs.existsSync(path.resolve('tools', 'stickman', 'render-scene.mjs'));
  assert.ok(prev, 'el trabajador real debe existir (stickmanInstalled lo comprueba)');
  const a = new StickmanVideoAdapter({ dir, ffmpegBin: 'ffmpeg', worker });
  const sub = await a.submit({ provider: 'stickman', prompt: 'Primero, apunta cada gasto.', aspectRatio: '9:16', durationSec: 4 } as never);
  const r = await a.wait(sub.externalJobId!);
  assert.equal(r?.status, 'failed');
  assert.match(String(r?.error), /validación/);
  assert.equal(fs.existsSync(path.join(LOCAL_UPLOAD_DIR, `${sub.externalJobId}.mp4`)), false, 'no queda basura en uploads');
});

test('límites: hasta 30 s por escena (no 15) y estrategia del Director: intento 2 sin IA, intento 3 sin palitos', () => {
  assert.equal(STICKMAN_MAX_SEC, 30);
  assert.equal(stickmanSpecFor('Una escena larga con voz.', '9:16', 22).durationSec, 22);
  assert.equal(stickmanSpecFor('Una escena larga con voz.', '9:16', 99).durationSec, 30);
  const caps = { aiVideo: true, aiImage: true, stock: true, stickman: true };
  const input = { text: 'Primero, apunta cada gasto. Después, separa lo necesario. Por último, guarda un poco cada día.', purpose: 'educar', platform: 'vertical', visualStyle: 'stickman' as const };
  const b1 = buildBrief(input as never, caps, 1);
  assert.deepEqual(b1.body.allowedRoutes, caps);
  const b2 = buildBrief(input as never, caps, 2);
  assert.deepEqual(b2.body.allowedRoutes, { aiVideo: false, aiImage: false, stock: true, stickman: true });
  assert.ok(b2.body.sceneMedia.every((m) => m && m.kind === 'auto' && (m as { prefer?: string }).prefer === 'stickman'));
  const b3 = buildBrief(input as never, caps, 3);
  assert.equal(b3.body.allowedRoutes.stickman, false);
  assert.ok(b3.body.sceneMedia.every((m) => m?.kind === 'text'), 'intento 3: producción mínima (solo tarjetas)');
  // No se fuerza en escenas que necesitan personas o lugares reales.
  const mix = planSceneMix([{ text: 'Primero, ve al gimnasio con tu familia.' }, { text: 'Primero, apunta cada gasto.' }], caps, { purpose: 'educar' });
  assert.deepEqual(mix.map((m) => m.prefer), ['stock', 'stickman']);
});

test('motores de pago siguen bloqueados y Stickman es gratis', () => {
  const cfg = loadGatewayConfig({ NODE_ENV: 'test' });
  assert.equal(cfg.videoEngines.allowPaid, false);
  assert.equal(spendClassOf('stickman'), 'free');
  assert.equal(decideSpend('stickman', 0, false).allowed, true);
  for (const paid of ['fal', 'kling', 'json2video']) assert.equal(decideSpend(paid, 0.1, false).allowed, false, paid);
});

test('respaldo: si Stickman falla, la escena pasa al siguiente método y el vídeo se exporta igual', { skip: hasFfmpeg ? false : 'sin ffmpeg' }, async () => {
  const TOKEN = 'vf_stk_fallback_2026';
  const H = { authorization: `Bearer ${TOKEN}` };
  const net = guardNetwork();
  // El registro lee VF_STICKMAN_DIR del entorno del proceso (igual que en producción): se apunta a la carpeta rota.
  const prevDir = process.env.VF_STICKMAN_DIR;
  process.env.VF_STICKMAN_DIR = brokenStickmanDir();
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:500`, VF_VIDEO_ENGINES: 'stickman', VF_STICKMAN_DIR: process.env.VF_STICKMAN_DIR }));
  if (prevDir === undefined) delete process.env.VF_STICKMAN_DIR; else process.env.VF_STICKMAN_DIR = prevDir;
  try {
    const res = await app.inject({
      method: 'POST', url: '/v1/render/produce-local', headers: H,
      payload: {
        script: 'Primero, apunta cada gasto. Después, separa lo necesario de lo que sobra.', aspectRatio: '9:16', voiceProvider: 'none', music: 'none',
        sceneMedia: [{ kind: 'auto', prefer: 'stickman' }, { kind: 'stickman' }],
        // Lo que manda el Director en un intento sin IA ni archivo: la escalera solo puede usar palitos y tarjeta.
        allowedRoutes: { aiVideo: false, aiImage: false, stock: false, stickman: true },
        videoBudgetUsd: 10, idempotencyKey: `stk-fb-${Date.now()}`,
      },
    });
    assert.equal(res.statusCode, 202, res.body);
    const job = await waitJob(app, H, res.json().job.id);
    assert.equal(job.status, 'completed', JSON.stringify(job.error || job.logs?.slice(-3)));
    const src = job.result.sceneSources as Array<{ used: string; fallbackReason?: string; attempts?: Array<{ step: string; ok: boolean; reason?: string }> }>;
    assert.deepEqual(src.map((s) => s.used), ['text', 'text']);
    assert.deepEqual(src[0].attempts?.map((a) => a.step), ['stickman'], 'la estrategia prohíbe IA y archivo: no se prueban');
    assert.match(String(src[0].attempts?.[0].reason), /palitos/);
    assert.match(String(src[1].fallbackReason), /palitos/);
    assert.deepEqual(net.calls, [], 'sin llamadas externas');
  } finally {
    net.restore();
    await app.close();
  }
});

for (const aspect of ['9:16', '16:9'] as const) {
  test(`render real ${aspect} con el adaptador (FFprobe: tamaño, códec, fps y duración)`, { skip: ready ? false : 'Stickman no instalado (VF_STICKMAN_DIR)' }, async () => {
    const a = new StickmanVideoAdapter({ dir: DIR, ffmpegBin: 'ffmpeg' });
    const sub = await a.submit({ provider: 'stickman', prompt: '¿Por qué publicar en TikTok cada día?', aspectRatio: aspect, durationSec: 5 } as never);
    const r = await a.wait(sub.externalJobId!);
    assert.equal(r?.status, 'completed', r?.error);
    const file = path.join(LOCAL_UPLOAD_DIR, path.basename(String(r?.videoUrl)));
    const p = probe(file);
    assert.deepEqual([p.width, p.height], aspect === '9:16' ? [720, 1280] : [1280, 720]);
    assert.equal(p.codec, 'h264');
    assert.equal(p.pix, 'yuv420p');
    assert.equal(p.fps, 30);
    assert.ok(p.duration >= 5 && p.duration < 6.5, String(p.duration));
    assert.equal(p.audio, false, 'sin audio: la voz y la música las pone el montaje');
    evidence(file, `stickman-${aspect === '9:16' ? 'vertical' : 'horizontal'}.mp4`);
  });
}

test('montaje real 16:9 con varias fuentes: palitos explícito, tu imagen, tarjeta y palitos en automático', { skip: ready ? false : 'Stickman no instalado (VF_STICKMAN_DIR)' }, async () => {
  const TOKEN = 'vf_stk_mix_2026';
  const H = { authorization: `Bearer ${TOKEN}` };
  const net = guardNetwork();
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:500`, VF_VIDEO_ENGINES: 'stickman', VF_STICKMAN_DIR: DIR }));
  try {
    fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
    const img = `up_stkmix${Date.now()}.png`;
    assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:d=1', '-frames:v', '1', path.join(LOCAL_UPLOAD_DIR, img)]).status, 0);
    const res = await app.inject({
      method: 'POST', url: '/v1/render/produce-local', headers: H,
      payload: {
        script: 'Primero, apunta cada gasto durante una semana. Así se ve tu mes en una hoja. El 70% de la gente no ahorra nada. Por último, guarda un poco cada día.',
        aspectRatio: '16:9', voiceProvider: 'none', music: 'none',
        sceneMedia: [{ kind: 'stickman' }, { kind: 'image', url: `/v1/media/uploads/${img}` }, { kind: 'text' }, { kind: 'auto', prefer: 'stickman' }],
        allowedRoutes: { aiVideo: false, aiImage: false, stock: false, stickman: true },
        idempotencyKey: `stk-mix-${Date.now()}`,
      },
    });
    assert.equal(res.statusCode, 202, res.body);
    const job = await waitJob(app, H, res.json().job.id);
    assert.equal(job.status, 'completed', JSON.stringify(job.error || job.logs?.slice(-3)));
    const src = job.result.sceneSources as Array<{ used: string }>;
    assert.deepEqual(src.map((s) => s.used), ['animation', 'image', 'text', 'animation']);
    const dl = await app.inject({ method: 'GET', url: `/v1/render/jobs/${job.id}/download`, headers: H });
    assert.equal(dl.statusCode, 200);
    const out = path.join(LOCAL_RENDER_DIR, 'stickman-mix-16x9.mp4');
    fs.writeFileSync(out, dl.rawPayload);
    const p = probe(out);
    assert.deepEqual([p.width, p.height], [1920, 1080]);
    assert.equal(p.codec, 'h264');
    assert.ok(p.duration > 8, String(p.duration));
    assert.deepEqual(net.calls, [], 'sin llamadas externas');
    evidence(out, 'montaje-varias-fuentes-16x9.mp4');
    if (EVID) fs.writeFileSync(path.join(EVID, 'montaje-varias-fuentes-16x9.escenas.json'), JSON.stringify({ sceneSources: job.result.sceneSources, logs: job.logs }, null, 2));
  } finally {
    net.restore();
    await app.close();
  }
});
