// QC objetivo de clips (src/engines/render/clip-qc.ts). No necesita PostgreSQL ni red: usa el FFmpeg/FFprobe locales
// (los mismos que exige el Gateway) para fabricar clips de referencia. Si no hay FFmpeg, las pruebas se OMITEN (no pasan en falso).
//
// Alcance HONESTO: el QC detecta clips vacios (negro, color liso, imagen congelada, demasiado cortos, ilegibles).
// NO distingue un zoom lento sobre una imagen fija ("Ken Burns") de movimiento real: la prueba `todo` lo documenta.
// Ver un video real sigue siendo el criterio final.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assessClip, describeQc } from '../../src/engines/render/clip-qc.js';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { LOCAL_UPLOAD_DIR } from '../../src/engines/render/ffmpeg-local.js';
import { track } from './helpers.js';

const FFMPEG = process.env.FFMPEG_BIN || 'ffmpeg';
let hasFfmpeg = true;
try {
  execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}
const SKIP = hasFfmpeg ? false : 'FFmpeg no disponible: pruebas de QC omitidas';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-qc-'));
const make = (name: string, input: string[], extra: string[] = []) => {
  const out = path.join(dir, name);
  execFileSync(FFMPEG, ['-v', 'error', '-y', ...input, ...extra, '-pix_fmt', 'yuv420p', out], { stdio: 'ignore' });
  return out;
};
const fixture = (kind: 'dark' | 'solid' | 'moving' | 'mandelbrot' | 'short') => {
  switch (kind) {
    case 'dark':
      return make('dark.mp4', ['-f', 'lavfi', '-i', 'color=c=0x101010:s=540x960:d=5:r=30']);
    case 'solid':
      return make('solid.mp4', ['-f', 'lavfi', '-i', 'color=c=0x3366cc:s=540x960:d=5:r=30']);
    case 'moving':
      return make('moving.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=540x960:d=5:r=30']);
    case 'mandelbrot':
      return make('mandel.mp4', ['-f', 'lavfi', '-i', 'mandelbrot=s=540x960:r=30'], ['-t', '5']);
    case 'short':
      return make('short.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=540x960:d=0.5:r=30']);
  }
};

test('QC: color oscuro liso -> mostly_black + static (no es video generado util)', { skip: SKIP }, async () => {
  const r = await assessClip(fixture('dark'), { ffmpegBin: FFMPEG });
  assert.equal(r.ok, false);
  assert.ok(r.flags.includes('mostly_black'), r.flags.join(','));
  assert.ok(r.flags.includes('static'), r.flags.join(','));
  assert.equal(r.metrics?.width, 540);
});

test('QC: color liso brillante -> static (no se confunde con negro)', { skip: SKIP }, async () => {
  const r = await assessClip(fixture('solid'), { ffmpegBin: FFMPEG });
  assert.deepEqual(r.flags, ['static']);
  assert.ok((r.metrics?.freezeRatio ?? 0) >= 0.9);
});

test('QC: clips con cambio visual real no generan alertas', { skip: SKIP }, async () => {
  for (const k of ['moving', 'mandelbrot'] as const) {
    const r = await assessClip(fixture(k), { ffmpegBin: FFMPEG });
    assert.equal(r.ok, true, `${k}: ${r.flags.join(',')} ${JSON.stringify(r.metrics)}`);
    assert.ok((r.metrics?.motionScore ?? 0) > 1.5);
  }
});

test('QC: clip demasiado corto -> too_short', { skip: SKIP }, async () => {
  const r = await assessClip(fixture('short'), { ffmpegBin: FFMPEG });
  assert.deepEqual(r.flags, ['too_short']);
});

test('QC: archivo inexistente o no multimedia -> unreadable, sin lanzar excepcion', { skip: SKIP }, async () => {
  const a = await assessClip(path.join(dir, 'no-existe.mp4'), { ffmpegBin: FFMPEG });
  assert.deepEqual(a.flags, ['unreadable']);
  const txt = path.join(dir, 'texto.mp4');
  fs.writeFileSync(txt, 'esto no es un video');
  const b = await assessClip(txt, { ffmpegBin: FFMPEG });
  assert.deepEqual(b.flags, ['unreadable']);
  assert.match(describeQc(b), /no se pudo analizar/);
});

test('QC: un binario con ruta no segura se rechaza (reutiliza assertSafeBinaryPath)', async () => {
  const r = await assessClip(path.join(dir, 'x.mp4'), { ffmpegBin: 'ffmpeg; rm -rf /' });
  assert.deepEqual(r.flags, ['unreadable']);
});

test('QC [TODO limite conocido]: zoom sobre imagen fija (Ken Burns) deberia marcarse, hoy NO se distingue de movimiento real', {
  skip: SKIP,
  todo: 'La diferencia entre fotogramas (motionScore) no separa un zoom sobre imagen fija de movimiento real; requiere compensacion de movimiento global',
}, async () => {
  const still = path.join(dir, 'still.png');
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=540x960:d=1:r=1', '-frames:v', '1', still], { stdio: 'ignore' });
  const kb = path.join(dir, 'kb.mp4');
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-loop', '1', '-i', still, '-vf', "zoompan=z='min(zoom+0.0008,1.2)':d=150:s=540x960:fps=30", '-t', '5', '-pix_fmt', 'yuv420p', kb], { stdio: 'ignore' });
  const r = await assessClip(kb, { ffmpegBin: FFMPEG });
  assert.equal(r.ok, false, 'un Ken Burns sobre imagen fija no debe pasar como video con movimiento real');
});

// --- Integracion: el trabajo de render recibe `result.qc` cuando el clip es local -------------------------------------
const TOKEN = 'vf_test_token_qc00000001';
test('QC integrado: un clip local completado queda con result.qc y una linea de log (adaptador SIMULADO, sin red ni creditos)', { skip: SKIP }, async () => {
  fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
  const name = `qc_test_${process.pid}_${Date.now()}.mp4`;
  fs.copyFileSync(fixture('dark'), path.join(LOCAL_UPLOAD_DIR, name));
  try {
    const cfg = loadGatewayConfig({
      NODE_ENV: 'test',
      PORT: '8787',
      ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      LICENSE_TOKENS: `${TOKEN}:pro:1000`,
      ADMIN_API_KEY: 'admin_prueba_no_real',
      WEBHOOK_SECRET: 'hook_prueba_no_real',
      RATE_LIMIT_MAX_PER_MIN: '100000',
      FFMPEG_BIN: FFMPEG,
    });
    const g = track(await buildGatewayApp(cfg, { stateFilePath: null }));
    (g.ctx.renderEngine as unknown as { registerVideoAdapter(a: unknown): void }).registerVideoAdapter({
      providerId: 'ffmpeg_local',
      listModels: () => [],
      submit: async (input: { prompt: string }) => ({
        provider: 'ffmpeg_local',
        model: 'ffmpeg_local/simulado',
        externalJobId: 'sim_qc',
        status: 'completed',
        videoUrl: `/v1/media/uploads/${name}`,
        statusUrl: '',
        responseUrl: '',
        enrichedPrompt: input.prompt,
      }),
      poll: async () => ({ status: 'completed', progress: 100, logs: [] }),
      cancel: async () => true,
    });
    const res = await g.app.inject({
      method: 'POST',
      url: '/v1/render/video',
      headers: { authorization: `Bearer ${TOKEN}`, 'idempotency-key': 'clave-qc-0001' },
      payload: { provider: 'ffmpeg_local', prompt: 'fondo oscuro de prueba' },
    });
    assert.equal(res.statusCode, 202, res.body);
    const id = res.json().job.id as string;
    let qc: { flags: string[] } | undefined;
    let logs: string[] = [];
    for (let i = 0; i < 100 && !qc; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const j = g.ctx.jobStore.get(id)!;
      qc = (j.result as { qc?: { flags: string[] } } | undefined)?.qc;
      logs = j.logs || [];
    }
    assert.ok(qc, 'el trabajo debe recibir result.qc');
    assert.ok(qc.flags.includes('mostly_black'), JSON.stringify(qc));
    assert.ok(logs.some((l) => l.startsWith('QC:') && l.includes('ALERTA')), logs.join(' | '));
    assert.equal(g.ctx.jobStore.get(id)!.status, 'completed', 'el QC informa, no cambia el estado del trabajo');
  } finally {
    fs.rmSync(path.join(LOCAL_UPLOAD_DIR, name), { force: true });
  }
});
