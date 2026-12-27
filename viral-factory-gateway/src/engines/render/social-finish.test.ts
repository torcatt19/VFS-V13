import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { loudnessCorrection, runLocalFfmpegRender, LOCAL_UPLOAD_DIR, buildLocalFfmpegArgs, buildViralAssSubtitles, planSocialShots, chooseFraming } from './ffmpeg-local.js';
import { subtitleBandFor } from './character-layer.js';

const P = 'social_pro' as const;
const graphOf = (args: string[]): string => args[args.indexOf('-filter_complex') + 1];

const scene = (durationSec: number, extra: Record<string, unknown> = {}) => ({
  filePath: `s${durationSec}.mp4`, kind: 'video' as const, durationSec, kenBurns: true, caption: '', srcWidth: 1080, srcHeight: 1920, srcDurationSec: 20, ...extra,
});
const base = (durs: number[], extra: Record<string, unknown> = {}) => ({
  inputFiles: durs.map((d, i) => scene(d, { filePath: `s${i}.mp4` })),
  audioVoicePath: 'voice.mp3',
  audioMusicPath: 'music.mp3',
  musicVolume: 0.16,
  aspectRatio: '9:16' as const,
  subtitleStyle: 'hormozi' as const,
  assFilePath: 'subtitles.ass',
  watermarkHandle: '',
  outputPath: 'out.mp4',
  ...extra,
});

test('ritmo: ningún plano pasa de 2.8 s (2.2 s en el arranque); las escenas cortas quedan; el total no cambia', () => {
  const durs = [2, 5.5, 6, 2.5, 2.8, 4.3];
  const shots = planSocialShots(durs.map((d) => scene(d)));
  assert.equal(shots.length, 3 + 2 + 3 + 2, '3 escenas cortas (2, 2.5, 2.8) + 5.5 s en 2, 6 s en 3 y 4.3 s en 2');
  assert.ok(shots.every((x) => x.durationSec <= 2.8 + 1e-9), 'ningun plano supera 2.8 s');
  assert.equal(planSocialShots([scene(4.4)]).length, 2, 'arranque: planos de 2.2 s');
  // escenas muy largas: ceil(dur/máximo) planos, alternando general y acercamiento
  const long = planSocialShots([scene(10), scene(8.5), scene(13)]);
  assert.equal(long.length, 5 + 4 + 5);
  assert.deepEqual(long.slice(0, 5).map((x) => !!x.punch), [false, true, false, true, false]);
  assert.ok(long.every((x) => x.durationSec <= 2.8 + 1e-9));
  assert.ok(Math.abs(long.reduce((a, x) => a + x.durationSec, 0) - 31.5) < 0.01);
  const total = shots.reduce((a, s) => a + s.durationSec, 0);
  assert.ok(Math.abs(total - durs.reduce((a, b) => a + b, 0)) < 0.01);
  assert.ok(total / shots.length <= 3.5, `media ${total / shots.length}`);
  // el segundo plano usa el mismo medio y corta en seco
  const idx = shots.findIndex((s) => s.shotB);
  assert.equal(shots[idx].filePath, shots[idx - 1].filePath);
  assert.equal((shots[idx] as { transition?: string }).transition, 'cut');
  // guion típico: la media de plano baja de 3.5 s
  const typical = planSocialShots([5, 6, 4, 7, 5, 3, 6].map((d) => scene(d)));
  assert.ok(typical.reduce((a, s) => a + s.durationSec, 0) / typical.length <= 3.5);
});

test('args social_pro: escenas largas se parten (más entradas y xfades); sin preset no se parten', () => {
  const durs = [4, 5, 2.5];
  const sceneInputs = (a: string[]) => a.filter((x, i) => a[i - 1] === '-i' && /^s\d+\.mp4$/.test(x));
  const pro = buildLocalFfmpegArgs({ ...base(durs), finishPreset: P });
  const old = buildLocalFfmpegArgs(base(durs));
  assert.equal(sceneInputs(pro).length, 5);
  assert.equal(sceneInputs(old).length, 3);
  assert.equal((graphOf(pro).match(/xfade=/g) || []).length, 4);
  assert.equal((graphOf(old).match(/xfade=/g) || []).length, 2);
  // el vídeo dura lo mismo
  const t = (a: string[]) => a[a.indexOf('-t', a.indexOf('-movflags')) + 1];
  assert.equal(t(pro), t(old));
});

test('transiciones social_pro: xfade 0.15-0.20 s, solo cut/whip/zoom/fade corto', () => {
  const g = graphOf(buildLocalFfmpegArgs({
    ...base([2, 2, 2, 2, 2]),
    inputFiles: ['cut', 'whip', 'zoom', 'fade', undefined].map((tr, i) => scene(2, { filePath: `s${i}.mp4`, ...(tr ? { transition: tr } : {}) })),
    finishPreset: P,
  }));
  const xf = [...g.matchAll(/xfade=transition=(\w+):duration=([\d.]+)/g)];
  assert.equal(xf.length, 4);
  for (const m of xf) {
    const d = Number(m[2]);
    assert.ok(d >= 0.15 && d <= 0.2, `duracion ${d}`);
    assert.ok(['fadefast', 'smoothleft', 'zoomin', 'fade'].includes(m[1]), `transicion ${m[1]}`);
  }
  assert.deepEqual(xf.map((m) => m[1]), ['smoothleft', 'zoomin', 'fade', 'fadefast']);
  // sin preset: la duracion de siempre (0.2-0.4)
  const old = graphOf(buildLocalFfmpegArgs(base([3, 3, 3])));
  assert.match(old, /xfade=transition=\w+:duration=0\.400/);
});

const assFor = (finishPreset?: 'social_pro', width = 1080, height = 1920, style: 'hormozi' | 'cinema' = 'hormozi') =>
  buildViralAssSubtitles({
    width, height, subtitleStyle: style,
    scenes: [{ durationSec: 6, narration: 'Ahorra dinero cada mes sin sufrir ni renunciar a nada importante' }],
    ctaText: 'Sigue para más trucos',
    ...(finishPreset ? { finishPreset } : {}),
  });

test('subtitulos social_pro: alineacion 2, MarginV ~30 % del alto, margen derecho >= 12 %, <= 3 palabras, resaltado palabra a palabra', () => {
  const ass = assFor(P);
  const styleLine = ass.split('\n').find((l) => l.startsWith('Style: Main'))!;
  const f = styleLine.replace('Style: ', '').split(',');
  // Name, Font, Size, Primary, Secondary, Outline, Back, Bold, Italic, U, S, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, ML, MR, MV, Enc
  const [size, bold, outline, align, ml, mr, mv] = [Number(f[2]), Number(f[7]), Number(f[16]), Number(f[18]), Number(f[19]), Number(f[20]), Number(f[21])];
  assert.equal(align, 2);
  assert.equal(mv, Math.round(1920 * 0.3));
  assert.ok(mv >= 570 && mv <= 590, String(mv));
  assert.ok(mr >= 0.12 * 1080 && ml === mr, `MarginR ${mr}`);
  assert.equal(bold, -1);
  assert.ok(size >= 76 && outline >= 5);
  // la linea nunca entra en el 18 % inferior
  assert.ok(mv >= 0.18 * 1920);
  const dialogs = ass.split('\n').filter((l) => l.startsWith('Dialogue: 0,'));
  assert.ok(dialogs.length > 6, 'un evento por palabra');
  for (const d of dialogs) {
    const text = d.split(',,').pop()!.replace(/\{[^}]*\}/g, '');
    assert.ok(text.trim().split(/\s+/).length <= 3, text);
  }
  assert.match(dialogs[0], /\\c&H0015CCFA/, 'palabra resaltada en amarillo');
  // CTA tambien fuera de la zona de interfaz
  const cta = ass.split('\n').find((l) => l.startsWith('Style: CTA'))!.replace('Style: ', '').split(',');
  assert.ok(Number(cta[21]) >= 0.18 * 1920 && Number(cta[20]) >= 0.12 * 1080);
  // cualquier estilo elegido usa el resaltado palabra a palabra
  assert.match(assFor(P, 1080, 1920, 'cinema'), /\\fscx108/);
  // 16:9 usa las mismas proporciones
  const h = assFor(P, 1920, 1080).split('\n').find((l) => l.startsWith('Style: Main'))!.split(',');
  assert.equal(Number(h[21]), Math.round(1080 * 0.3));
  assert.ok(Number(h[20]) >= 0.12 * 1920);
});

test('subtitulos sin preset en vertical: grandes y de 3 palabras; el CTA como siempre', () => {
  const ass = assFor();
  assert.match(ass, /Style: Main,Arial,84,.*,2,56,56,290,1/);
  assert.match(ass, /Style: CTA,.*,2,60,60,135,1/);
  assert.equal(assFor(undefined), assFor());
});

test('audio social_pro: voz a -14 LUFS / TP -1, cama de música más baja (-6 dB), fundidos de 0.3 s y 0.6 s', () => {
  const g = graphOf(buildLocalFfmpegArgs({ ...base([3, 3]), finishPreset: P }));
  assert.match(g, /loudnorm=I=-14:TP=-1:LRA=11/);
  assert.ok(!/loudnorm=I=-16:TP=-1\.5/.test(g));
  assert.match(g, /loudnorm=I=-30\.0:TP=-3:LRA=7/, 'cama -24 (vertical) + (-6)');
  assert.match(g, /loudnorm=I=-14:TP=-1:LRA=11,aformat=[^,\[]+,alimiter=limit=0\.89,afade=t=in/, 'normalizacion final de la mezcla completa');
  assert.match(g, /afade=t=in:st=0:d=0\.3/);
  assert.match(g, /afade=t=out:st=5\.40:d=0\.6\[aout\]/);
  // la mezcla del Productor solo da forma a la voz; el programa final es fijo a -14 y el ducking nunca es menor de -6
  const ov = graphOf(buildLocalFfmpegArgs({ ...base([3, 3]), finishPreset: P, audioMix: { loudnessTarget: -16, musicDuckDb: 0 } }));
  assert.match(ov, /loudnorm=I=-16:TP=-1:LRA=11,aformat/, 'la voz usa su objetivo');
  assert.match(ov, /loudnorm=I=-14:TP=-1:LRA=11,aformat=[^,\[]+,alimiter=limit=0\.89/);
  assert.match(ov, /loudnorm=I=-30\.0:TP=-3:LRA=7/, 'ducking efectivo <= -6 aunque la peticion diga 0');
  const deeper = graphOf(buildLocalFfmpegArgs({ ...base([3, 3]), finishPreset: P, audioMix: { loudnessTarget: -16, musicDuckDb: -10 } }));
  assert.match(deeper, /loudnorm=I=-34\.0:TP=-3:LRA=7/, 'un ducking mas fuerte se respeta');
  // solo voz (un unico canal) tambien lleva fundidos
  const solo = graphOf(buildLocalFfmpegArgs({ ...base([3, 3]), audioMusicPath: undefined, finishPreset: P }));
  assert.match(solo, /atrim=0:6\.00,loudnorm=I=-14:TP=-1:LRA=11,aformat=[^,\[]+,alimiter=limit=0\.89,afade=t=in:st=0:d=0\.3,afade=t=out:st=5\.40:d=0\.6\[aout\]/);
  // sin preset en vertical: la voz como siempre, el programa a -14 de plataforma y sin fundidos
  const old = graphOf(buildLocalFfmpegArgs(base([3, 3])));
  assert.match(old, /loudnorm=I=-16:TP=-1\.5:LRA=11/);
  assert.match(old, /loudnorm=I=-14:TP=-1:LRA=11/);
  assert.ok(!/afade/.test(old));
});

test('subtitleBandFor con preset: banda 60-72 % para que el personaje no tape la zona de subtitulos', () => {
  assert.deepEqual(subtitleBandFor(1080, 1920), { top: 1344, bottom: 1728 });
  assert.deepEqual(subtitleBandFor(1080, 1920, undefined), { top: 1344, bottom: 1728 });
  assert.deepEqual(subtitleBandFor(1080, 1920, P), { top: 1152, bottom: 1382 });
  const band = subtitleBandFor(1080, 1920, P);
  const mv = Math.round(1920 * 0.3);
  assert.ok(band.top < 1920 - mv - 90 && band.bottom > 1920 - mv, 'cubre la linea de subtitulos');
  // el personaje se apoya en el borde inferior, por debajo de la banda, y cabe entero en ese hueco
  const g = graphOf(buildLocalFfmpegArgs({
    ...base([3, 3]), finishPreset: P,
    characterOverlays: [{ assetPath: 'c.png', mode: 'pause_side', side: 'right', startSec: 0.5, endSec: 3, scalePx: 440 }],
  }));
  assert.match(g, /H-h\+14/);
  assert.ok(Number(/scale=-1:(\d+)/.exec(g)?.[1]) <= 1920 - band.bottom);
  assert.match(graphOf(buildLocalFfmpegArgs({ ...base([3, 3]), characterOverlays: [{ assetPath: 'c.png', mode: 'pause_side', side: 'right', startSec: 0.5, endSec: 3, scalePx: 440 }] })), /1344-h-24/);
});

test('FFmpeg real: social_pro con escena larga partida, voz y música, sale con la duración correcta', (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('ffmpeg no disponible');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialfin-'));
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '8', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', 'src.mp4'], { cwd: dir });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=8', 'voice.wav'], { cwd: dir });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=120:duration=8', 'music.wav'], { cwd: dir });
    const args = buildLocalFfmpegArgs({
      inputFiles: [
        { filePath: 'src.mp4', kind: 'video', durationSec: 4.6, kenBurns: false, transition: 'zoom', caption: '', srcWidth: 1280, srcHeight: 720, srcDurationSec: 8 },
        { filePath: 'src.mp4', kind: 'video', durationSec: 2.4, kenBurns: false, transition: 'whip', caption: '', srcWidth: 1280, srcHeight: 720, srcDurationSec: 8 },
        { filePath: 'src.mp4', kind: 'video', durationSec: 1.2, kenBurns: false, transition: 'fade', caption: '', srcWidth: 1280, srcHeight: 720, srcDurationSec: 1 },
      ],
      audioVoicePath: 'voice.wav', audioMusicPath: 'music.wav', musicVolume: 0.16, aspectRatio: '9:16', subtitleStyle: 'hormozi',
      watermarkHandle: '', preset: 'veryfast', outputPath: 'out.mp4', finishPreset: P,
    });
    const r = spawnSync('ffmpeg', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', 'out.mp4'], { cwd: dir, encoding: 'utf8' }).trim());
    assert.ok(Math.abs(dur - 8.2) < 0.3, `duracion ${dur}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FFmpeg real: social_pro con audioMix -16/0 del Productor mide -14 LUFS integrados (+-1.5)', (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('ffmpeg no disponible');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialloud-'));
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '14', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', 'src.mp4'], { cwd: dir });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=14', '-af', 'tremolo=f=3:d=0.6', 'voice.wav'], { cwd: dir });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=120:duration=14', 'music.wav'], { cwd: dir });
    const args = buildLocalFfmpegArgs({
      inputFiles: [
        { filePath: 'src.mp4', kind: 'video', durationSec: 7, kenBurns: false, caption: '', srcWidth: 640, srcHeight: 360, srcDurationSec: 14 },
        { filePath: 'src.mp4', kind: 'video', durationSec: 7, kenBurns: false, caption: '', srcWidth: 640, srcHeight: 360, srcDurationSec: 14 },
      ],
      audioVoicePath: 'voice.wav', audioMusicPath: 'music.wav', musicVolume: 0.16, aspectRatio: '9:16', subtitleStyle: 'hormozi',
      watermarkHandle: '', preset: 'veryfast', outputPath: 'out.mp4', finishPreset: P, audioMix: { loudnessTarget: -16, musicDuckDb: 0 },
    });
    const r = spawnSync('ffmpeg', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const m = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', 'out.mp4', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { cwd: dir, encoding: 'utf8' });
    const summary = m.stderr.slice(m.stderr.lastIndexOf('Summary:'));
    const lufs = Number(/I:\s+(-?[\d.]+)\s+LUFS/.exec(summary)?.[1]);
    const peak = Number(/Peak:\s+(-?[\d.]+)\s+dBFS/.exec(summary)?.[1]);
    assert.ok(Math.abs(lufs + 14) <= 1.5, `integrado ${lufs} LUFS`);
    assert.ok(peak <= -0.5, `pico ${peak} dBFS`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('corrección de sonoridad: usa el resumen de ebur128, ignora el silencio y los desvíos de menos de 0,5 dB', () => {
  const log = (i: string) => `[Parsed] t: 1 I: -30.0 LUFS\nSummary:\n  Integrated loudness:\n    I:         ${i} LUFS\n    Threshold: -23 LUFS`;
  assert.ok(Math.abs(loudnessCorrection(log('-12.9'))! + 1.1) < 1e-9);
  assert.ok(Math.abs(loudnessCorrection(log('-16.5'))! - 2.5) < 1e-9);
  assert.equal(loudnessCorrection(log('-14.3')), undefined);
  assert.equal(loudnessCorrection(log('-70.0')), undefined);
  assert.equal(loudnessCorrection('sin medida'), undefined);
});

test('subtitulos: una linea nunca une el final de una frase con el principio de la siguiente', () => {
  const said = 'no te despierta como crees tu cuerpo ya produce cortisol dos comas bien'.split(' ');
  const voiceWords = said.map((w, i) => ({ w, start: i * 0.4, end: i * 0.4 + 0.35 }));
  const scenes = [{ durationSec: 2, narration: '¿No te despierta como crees?' }, { durationSec: 3, narration: 'Tu cuerpo ya produce cortisol. 2 comas, bien.' }];
  const linesOf = (preset?: 'social_pro') => [...new Set(buildViralAssSubtitles({ width: 1080, height: 1920, subtitleStyle: 'hormozi', scenes, voiceWords, ...(preset ? { finishPreset: preset } : {}) })
    .split('\n').filter((l) => l.startsWith('Dialogue: 0,')).map((d) => d.split(',,').pop()!.replace(/\{[^}]*\}/g, '').trim().toLowerCase()))];
  const lines = linesOf('social_pro');
  assert.ok(lines.every((l) => !/crees tu|cortisol dos/.test(l)), lines.join(' | '));
  assert.equal(lines.join(' '), said.join(' '), 'no se pierde ninguna palabra');
  const plain = linesOf();
  assert.ok(plain.every((l) => !/crees tu|cortisol dos/.test(l)), `sin preset tampoco: ${plain.join(' | ')}`);
  assert.equal(plain.join(' '), said.join(' '), 'sin preset tampoco se pierde ninguna palabra');
});

test('FFmpeg real: el render completo sale a -14 LUFS (±0.7), con vídeo intacto y sin restos .tmp', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('ffmpeg no disponible');
  fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
  const id = `t19-${process.pid}`;
  const clip = path.join(LOCAL_UPLOAD_DIR, `${id}.mp4`);
  const voice = path.join(LOCAL_UPLOAD_DIR, `${id}.wav`);
  let out = '';
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=540x960:r=30:d=6', '-pix_fmt', 'yuv420p', clip]);
    // Voz simulada: tono con pausas, muy baja, para que una sola pasada de loudnorm se desvíe.
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', "aevalsrc='0.03*sin(2*PI*220*t)*gt(sin(2*PI*0.7*t),-0.2)':d=6:s=48000", voice]);
    const r = await runLocalFfmpegRender({
      ffmpegBin: 'ffmpeg', jobId: id, watermarkHandle: '', onProgress: () => undefined,
      project: { aspectRatio: '9:16', finishPreset: 'social_pro', voiceAudioUrl: 'voz', scenes: [{ url: 'clip', durationSec: 6, narration: 'una prueba corta' }] } as never,
      resolveMediaToFile: async (url) => (url === 'voz' ? voice : clip),
    });
    out = r.outputFile;
    const m = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', out, '-vn', '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' });
    const lufs = Number(m.stderr.slice(m.stderr.lastIndexOf('Summary:')).match(/I:\s*(-?[\d.]+) LUFS/)![1]);
    assert.ok(Math.abs(lufs + 14) <= 0.7, `${lufs} LUFS`);
    const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', out], { encoding: 'utf8' });
    const info = JSON.parse(p.stdout);
    assert.deepEqual(info.streams.map((x: { codec_type: string }) => x.codec_type).sort(), ['audio', 'video']);
    assert.ok(Math.abs(Number(info.format.duration) - 6) < 0.4, info.format.duration);
    assert.ok(!fs.existsSync(`${out}.tmp`));
  } finally { for (const f of [clip, voice, out]) if (f) fs.rmSync(f, { force: true }); }
});

test('los planos partidos cambian de encuadre de verdad: vertical, horizontal (recorrido) y foto', () => {
  for (const extra of [{}, { srcWidth: 1920, srcHeight: 1080 }, { kind: 'image' as const }]) {
    const g = graphOf(buildLocalFfmpegArgs({ ...base([2, 5]), inputFiles: [scene(2), scene(5, { filePath: 'b.mp4', ...extra })], finishPreset: P }));
    const [a, b] = [1, 2].map((i) => g.split(';').find((f) => f.startsWith(`[${i}:v]`)) || '');
    assert.notEqual(a.replace(/^\[\d+:v\]/, '').match(/scale=\d+:\d+/g)?.join(), b.replace(/^\[\d+:v\]/, '').match(/scale=\d+:\d+/g)?.join(), JSON.stringify(extra));
  }
});

test('color, palabra clave y personaje: el color va antes del personaje y de los subtítulos, y solo con el acabado', () => {
  const files = [4, 3].map((durationSec, i) => ({ path: `c${i}.mp4`, durationSec, kind: 'video' as const, srcWidth: 1080, srcHeight: 1920, srcDurationSec: 9 }));
  const graph = (finishPreset?: 'social_pro') => {
    const a = buildLocalFfmpegArgs({ inputFiles: files, aspectRatio: '9:16', assFilePath: 'subtitles.ass', outputPath: 'o.mp4', characterOverlays: [{ assetPath: 'p.png', mode: 'pause_side', side: 'left', startSec: 0, endSec: 3, scalePx: 400 }], ...(finishPreset ? { finishPreset } : {}) } as never);
    return a[a.indexOf('-filter_complex') + 1];
  };
  const g = graph('social_pro');
  assert.equal(g.split('colorbalance=').length, 2, 'una sola corrección');
  assert.ok(g.indexOf('colorbalance=') < g.indexOf('overlay='), 'antes del personaje');
  assert.ok(g.indexOf('overlay=') < g.indexOf("ass='"), 'y el personaje antes de los subtítulos');
  assert.doesNotMatch(graph(), /colorbalance=|\[graded\]/);
  const old = process.env.VF_COLOR_GRADE;
  process.env.VF_COLOR_GRADE = 'off';
  try { assert.doesNotMatch(graph('social_pro'), /\[graded\]/); } finally { if (old === undefined) delete process.env.VF_COLOR_GRADE; else process.env.VF_COLOR_GRADE = old; }
});

test('subtitulos social_pro: la palabra clave sale en verde y más grande, una por escena; sin preset no', () => {
  const ass = (preset?: 'social_pro') => buildViralAssSubtitles({ width: 1080, height: 1920, subtitleStyle: 'hormozi', scenes: [{ durationSec: 4, narration: 'Espera noventa minutos y sal a caminar al sol.' }], ...(preset ? { finishPreset: preset } : {}) });
  const green = ass('social_pro').split('\n').filter((l) => l.includes('&H0055E07A'));
  assert.equal(green.length, 1);
  assert.match(green[0], /fscx114.*noventa/i);
  assert.doesNotMatch(ass(), /&H0055E07A|fscx114/);
});

test('una toma de vídeo hecha con IA queda entera; las demás escenas siguen con planos cortos', () => {
  const shots = planSocialShots([{ durationSec: 8, continuous: true }, { durationSec: 6 }]);
  assert.deepEqual(shots[0], { durationSec: 8, continuous: true });
  assert.ok(shots.length > 2 && shots.slice(1).every((x) => x.durationSec <= 2.8));
  const files = [{ filePath: 'ia.mp4', kind: 'video' as const, durationSec: 8, kenBurns: false, caption: '', srcWidth: 1080, srcHeight: 1920, srcDurationSec: 8, continuous: true }];
  const args = buildLocalFfmpegArgs({ inputFiles: files, aspectRatio: '9:16', outputPath: 'o.mp4', finishPreset: 'social_pro' } as never);
  assert.equal(args.filter((a) => a === 'ia.mp4').length, 1, 'el clip entra una sola vez');
  assert.doesNotMatch(args[args.indexOf('-filter_complex') + 1], /xfade/);
});

test('subtitulos social_pro: nunca hay dos líneas a la vez, aunque la voz dé palabras simultáneas o desordenadas', () => {
  const voiceWords = [['Entre', 0, 0.3], ['gritos', 0.3, 0.6], ['y', 0.6, 0.62], ['pan', 0.61, 0.9], ['pasó', 0.61, 1.2], ['el', 0.6, 1.25], ['tiempo', 1.3, 1.7], ['y', 1.7, 1.7], ['la', 1.7, 1.75], ['vida', 1.72, 2.2]].map(([w, start, end]) => ({ w: String(w), start: Number(start), end: Number(end) || 0.1 }));
  const ass = buildViralAssSubtitles({ width: 1080, height: 1920, subtitleStyle: 'hormozi', scenes: [{ durationSec: 3, narration: 'Entre gritos y pan pasó el tiempo y la vida' }], voiceWords, finishPreset: 'social_pro' });
  const sec = (t: string) => t.split(':').reduce((acc, x) => acc * 60 + Number(x), 0);
  const rows = ass.split('\n').filter((l) => l.startsWith('Dialogue: 0,')).map((l) => l.split(',')).map((p) => [sec(p[1]), sec(p[2])]);
  assert.equal(rows.length, voiceWords.length, 'no se pierde ninguna palabra');
  rows.forEach(([start, end], i) => { assert.ok(end > start); if (i) assert.ok(start >= rows[i - 1][1] - 1e-9, `${i}: ${JSON.stringify(rows.slice(i - 1, i + 1))}`); });
});

test('vertical sin acabado: subtítulos de 3 palabras, grandes y sin caja; horizontal como siempre', () => {
  const scenes = [{ durationSec: 6, narration: 'Imagina estar acostado en una cama de hospital y escuchar a los médicos' }];
  const v = buildViralAssSubtitles({ width: 1080, height: 1920, subtitleStyle: 'cinema', scenes });
  const style = v.split('\n').find((l) => l.startsWith('Style: Main'))!.split(',');
  assert.ok(Number(style[2]) >= 84, style.join(','));
  assert.equal(style[7], '-1');
  assert.equal(style[15], '1', 'sin caja (BorderStyle 1)');
  for (const l of v.split('\n').filter((x) => x.startsWith('Dialogue: 0'))) assert.ok(l.replace(/\{[^}]*\}/g, '').split(',').slice(9).join(',').trim().split(/\s+/).length <= 3, l);
  const h = buildViralAssSubtitles({ width: 1920, height: 1080, subtitleStyle: 'cinema', scenes });
  assert.match(h, /Style: Main,Arial,44,.*,3,10,0,/);
});

test('vertical sin acabado: llena la pantalla con un clip horizontal, sin bandas borrosas', () => {
  assert.equal(chooseFraming(1920, 1080, 1080, 1920, 'video', false, 'social_pro'), 'cover_pan');
});
