import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { buildLocalFfmpegArgs, chooseFraming, needsBlurFit } from './ffmpeg-local.js';
import { mixedFramingParams } from './framing-inputs.js';

const P = 'social_pro' as const;
const graphOf = (args: string[]): string => args[args.indexOf('-filter_complex') + 1];

test('chooseFraming sin preset: blur exactamente cuando needsBlurFit, si no native', () => {
  const cases: Array<[number | undefined, number | undefined]> = [
    [1920, 1080], [1080, 1920], [1000, 1000], [undefined, undefined], [1, 1], [1200, 1920], [3000, 800],
  ];
  for (const [w, h] of cases) {
    for (const [W, H] of [[1080, 1920], [1920, 1080]] as const) {
      const want = needsBlurFit(w, h, W, H) ? 'blur' : 'native';
      assert.equal(chooseFraming(w, h, W, H, 'video', false), want, `${w}x${h} -> ${W}x${H}`);
      assert.equal(chooseFraming(w, h, W, H, 'image', false, undefined), want);
    }
  }
});

test('chooseFraming con social_pro', () => {
  // misma proporción
  assert.equal(chooseFraming(1080, 1920, 1080, 1920, 'video', false, P), 'native');
  assert.equal(chooseFraming(720, 1280, 1080, 1920, 'image', false, P), 'native');
  assert.equal(chooseFraming(1000, 1700, 1080, 1920, 'image', false, P), 'native'); // dentro de 1.3
  // apaisado en vertical
  assert.equal(chooseFraming(1920, 1080, 1080, 1920, 'video', false, P), 'cover_pan');
  assert.equal(chooseFraming(1920, 1080, 1080, 1920, 'image', false, P), 'cover');
  assert.equal(chooseFraming(1920, 1080, 1080, 1920, 'video', true, P), 'cover');
  assert.equal(chooseFraming(1000, 1000, 1080, 1920, 'video', false, P), 'cover');
  // vertical o cuadrada en apaisado: NO se recorta al 31 % del alto; como siempre (blur / native)
  assert.equal(chooseFraming(1080, 1920, 1920, 1080, 'video', false, P), 'blur');
  assert.equal(chooseFraming(1000, 1000, 1920, 1080, 'image', false, P), 'blur');
  assert.equal(chooseFraming(1080, 1920, 1920, 1080, 'video', false, P), chooseFraming(1080, 1920, 1920, 1080, 'video', false));
  assert.equal(chooseFraming(1500, 1500, 1920, 1080, 'image', false, P), chooseFraming(1500, 1500, 1920, 1080, 'image', false));
  assert.equal(chooseFraming(1080, 1350, 1920, 1080, 'image', false, P), 'blur');
  assert.equal(chooseFraming(1920, 1080, 1920, 1080, 'video', false, P), 'native');
  assert.equal(chooseFraming(1700, 1000, 1920, 1080, 'image', false, P), 'native'); // casi 16:9
  assert.equal(chooseFraming(1600, 1200, 1920, 1080, 'image', false, P), 'cover'); // 4:3 apaisada: recorta ~25 %, no 69 %
  assert.equal(chooseFraming(2400, 1000, 1920, 1080, 'image', false, P), 'cover'); // mas ancha que 16:9: sigue siendo cover
  // baja resolucion: cover ampliaria > 2.2x
  assert.equal(chooseFraming(480, 270, 1080, 1920, 'video', false, P), 'blur'); // 7x
  assert.equal(chooseFraming(640, 360, 1080, 1920, 'video', false, P), 'blur'); // 5.3x
  assert.equal(chooseFraming(1280, 720, 1080, 1920, 'video', false, P), 'cover_pan'); // 2.67x
  assert.equal(chooseFraming(1280, 720, 1080, 1920, 'video', true, P), 'cover'); // gif: misma regla
  assert.equal(chooseFraming(600, 338, 1080, 1920, 'video', false, P), 'blur'); // 5.7x
  assert.equal(chooseFraming(1600, 900, 1080, 1920, 'video', false, P), 'cover_pan'); // 2.13x
  // extremo
  assert.equal(chooseFraming(4000, 1000, 1080, 1920, 'image', false, P), 'blur');
  assert.equal(chooseFraming(500, 3000, 1080, 1920, 'image', false, P), 'blur');
  // sin medidas
  assert.equal(chooseFraming(undefined, undefined, 1080, 1920, 'video', false, P), 'cover');
  assert.equal(chooseFraming(1, 1, 1080, 1920, 'image', false, P), 'cover');
});

test('args: native/cover sin difuminado; cover_pan recorta con x(t); blur solo ultimo recurso', () => {
  // Escenas de 2 s: por debajo del máximo de plano, así cada entrada es una escena y no se parte.
  const mixed = () => { const m = mixedFramingParams(); return { ...m, inputFiles: m.inputFiles.map((f) => ({ ...f, durationSec: 2 })) }; };
  const g = graphOf(buildLocalFfmpegArgs({ ...mixed(), finishPreset: P }));
  // escena 0: video 1920x1080 -> cover_pan con crop x dependiente de t
  const s0 = g.split(';').find((f) => f.startsWith('[0:v]'))!;
  assert.match(s0, /scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:x='\(in_w-out_w\)\*\(0\.35\+0\.3\*t\/\d+\.\d+\)':y=0/);
  assert.ok(!/boxblur/.test(s0));
  // escena 1 (imagen vertical, native) y 2 (cuadrada, cover): sin blur, zoom 1.06
  for (const i of [1, 2]) {
    const si = g.split(';').find((f) => f.startsWith(`[${i}:v]`))!;
    assert.ok(!/boxblur|split/.test(si), `escena ${i}`);
    assert.match(si, /zoompan/);
    assert.ok(!/0\.24\*on|0\.18|1\.18/.test(si), `zoom suave escena ${i}: ${si}`);
  }
  assert.match(g.split(';').find((f) => f.startsWith('[1:v]'))!, /z='1\+0\.06\*on\//);
  // gif 480x270 -> blur (ultimo recurso)
  assert.match(g, /\[3:v\]split=2/);
  // los demas no difuminan
  assert.equal((g.match(/boxblur/g) || []).length, 1);
  // escena par: deriva a la derecha; impar: a la izquierda
  const par = buildLocalFfmpegArgs({
    ...mixed(),
    inputFiles: [mixed().inputFiles[0], { ...mixed().inputFiles[0], filePath: 'z.mp4' }],
    finishPreset: P,
  });
  const gp = graphOf(par);
  assert.match(gp.split(';').find((f) => f.startsWith('[0:v]'))!, /0\.35\+0\.3\*t/);
  assert.match(gp.split(';').find((f) => f.startsWith('[1:v]'))!, /0\.65-0\.3\*t/);
});

test('args: sin finishPreset coinciden con la referencia (vertical llena la pantalla; horizontal como siempre)', () => {
  const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/framing-golden.json', import.meta.url), 'utf8')) as { v916: string[]; v169: string[] };
  assert.deepEqual(buildLocalFfmpegArgs(mixedFramingParams('9:16')), golden.v916);
  assert.deepEqual(buildLocalFfmpegArgs({ ...mixedFramingParams('9:16'), finishPreset: undefined }), golden.v916);
  assert.deepEqual(buildLocalFfmpegArgs(mixedFramingParams('16:9')), golden.v169);
  assert.deepEqual(buildLocalFfmpegArgs({ ...mixedFramingParams('16:9'), finishPreset: undefined }), golden.v169);
});

/** Energia de bordes horizontal de la banda superior (15 %) de un fotograma gris. */
function topBandEdgeEnergy(file: string, cwd: string): number {
  const raw = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', '1.0', '-i', file, '-frames:v', '1', '-vf', 'format=gray', '-f', 'rawvideo', '-'], { cwd, maxBuffer: 20_000_000 });
  assert.equal(raw.length, 1080 * 1920, 'fotograma 1080x1920');
  const rows = Math.round(1920 * 0.15);
  let sum = 0;
  for (let y = 0; y < rows; y++) for (let x = 1; x < 1080; x++) sum += Math.abs(raw[y * 1080 + x] - raw[y * 1080 + x - 1]);
  return sum / (rows * 1079);
}

test('FFmpeg real: 16:9 -> 1080x1920 con social_pro llena el cuadro (sin copia difuminada)', (t) => {
  const probe = spawnSync('ffmpeg', ['-version']);
  if (probe.status !== 0) return t.skip('ffmpeg no disponible');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'framing-'));
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30,noise=alls=40:allf=t+u', '-t', '3', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', 'src.mp4'], { cwd: dir });
    const mk = (finishPreset?: 'social_pro') => buildLocalFfmpegArgs({
      inputFiles: [
        { filePath: 'src.mp4', kind: 'video', durationSec: 2, kenBurns: false, caption: '', srcWidth: 1920, srcHeight: 1080, srcDurationSec: 3 },
        { filePath: 'src.mp4', kind: 'video', durationSec: 2, kenBurns: false, caption: '', srcWidth: 1920, srcHeight: 1080, srcDurationSec: 3 },
      ],
      musicVolume: 0.16, aspectRatio: '9:16', subtitleStyle: 'hormozi', watermarkHandle: '', preset: 'veryfast',
      outputPath: finishPreset ? 'pro.mp4' : 'old.mp4', ...(finishPreset ? { finishPreset } : {}),
    });
    for (const f of [undefined, P] as const) {
      const r = spawnSync('ffmpeg', mk(f), { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    }
    const dims = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', 'pro.mp4'], { cwd: dir, encoding: 'utf8' }).trim();
    assert.equal(dims, '1080,1920');
    const pro = topBandEdgeEnergy('pro.mp4', dir);
    const old = topBandEdgeEnergy('old.mp4', dir);
    // En vertical ya no hay copia difuminada con o sin acabado: las dos bandas conservan el detalle de la fuente.
    assert.ok(pro > 0.3 && old > 0.3, `banda superior: pro=${pro.toFixed(2)} sin acabado=${old.toFixed(2)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('args social_pro: unsharp solo cuando cover amplia > 1.8x (720p si, 1080p no)', () => {
  const mk = (srcWidth: number, srcHeight: number, kind: 'video' | 'image' = 'video') =>
    graphOf(buildLocalFfmpegArgs({
      ...mixedFramingParams(),
      inputFiles: [{ filePath: 'a.mp4', kind, durationSec: 3, kenBurns: true, motion: 'zoom_in', caption: '', srcWidth, srcHeight, srcDurationSec: 5 }],
      finishPreset: P,
    }));
  const g720 = mk(1280, 720);
  assert.match(g720, /crop=1080:1920:x='[^']+':y=0,unsharp=5:5:0\.6:5:5:0\.0,setsar=1/);
  assert.ok(!/boxblur/.test(g720));
  assert.ok(!/unsharp/.test(mk(1920, 1080)));
  assert.match(mk(1280, 720, 'image'), /unsharp=5:5:0\.6:5:5:0\.0/);
  assert.ok(!/unsharp/.test(mk(640, 360)) && /boxblur/.test(mk(640, 360)));
  // en horizontal sin preset nunca hay unsharp
  assert.ok(!/unsharp/.test(graphOf(buildLocalFfmpegArgs({ ...mixedFramingParams('16:9'), inputFiles: [{ filePath: 'a.mp4', kind: 'video', durationSec: 3, kenBurns: true, caption: '', srcWidth: 1280, srcHeight: 720 }] }))));
});

test('FFmpeg real: cover_pan con una fuente de 1 s en una escena de 2 s mueve la ventana (primer y ultimo fotograma difieren)', (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('ffmpeg no disponible');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'framepan-'));
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30', '-t', '1', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', 'src.mp4'], { cwd: dir });
    const args = buildLocalFfmpegArgs({
      inputFiles: [{ filePath: 'src.mp4', kind: 'video', durationSec: 2, kenBurns: false, caption: '', srcWidth: 1920, srcHeight: 1080, srcDurationSec: 1 }],
      musicVolume: 0.16, aspectRatio: '9:16', subtitleStyle: 'hormozi', watermarkHandle: '', preset: 'veryfast', outputPath: 'pan.mp4', finishPreset: P,
    });
    assert.match(graphOf(args), /crop=1080:1920:x='\(in_w-out_w\)\*\(0\.35\+0\.3\*t\//);
    const r = spawnSync('ffmpeg', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const frame = (ss: string): Buffer => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', ss, '-i', 'pan.mp4', '-frames:v', '1', '-vf', 'format=gray,scale=108:192', '-f', 'rawvideo', '-'], { cwd: dir, maxBuffer: 5_000_000 });
    const first = frame('0.05');
    const last = frame('1.90');
    assert.equal(first.length, 108 * 192);
    let diff = 0;
    for (let i = 0; i < first.length; i++) diff += Math.abs(first[i] - last[i]);
    assert.ok(diff / first.length > 3, `la ventana debe moverse: diferencia media ${(diff / first.length).toFixed(2)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
