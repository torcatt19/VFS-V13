import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { colorGradeFilter, enhanceAsset, findFreeTools, freeToolsEnabled, needsInterpolation, needsUpscale, parseSceneCsv, pickSegmentStart, probeMedia } from './free-tools.js';

test('decisiones: cuándo agrandar, interpolar y recortar', () => {
  assert.equal(needsUpscale(640, 360, '9:16'), true);
  assert.equal(needsUpscale(1080, 1920, '9:16'), false);
  assert.equal(needsUpscale(0, 0, '9:16'), false);
  assert.equal(needsInterpolation(15, 5), true);
  assert.equal(needsInterpolation(30, 5), false);
  assert.equal(needsInterpolation(15, 60), false);
  assert.equal(pickSegmentStart([[0, 2], [2, 9], [9, 10]], 4), 2);
  assert.equal(pickSegmentStart([[0, 8]], 4), null);
  assert.deepEqual(parseSceneCsv('Timecode List:,00:00:02\nScene Number,Start Frame,Start Timecode,Start Time (seconds),End Frame,End Timecode,End Time (seconds)\n1,1,00:00:00,0.000,60,00:00:02,2.000\n2,61,00:00:02,2.000,300,00:00:10,10.000'), [[0, 2], [2, 10]]);
});

test('VF_FREE_TOOLS=off y bajo pruebas sin pedirlo: el archivo sale intacto', async () => {
  assert.equal(freeToolsEnabled({ VF_FREE_TOOLS: 'off' }), false);
  assert.equal(freeToolsEnabled({ NODE_TEST_CONTEXT: 'child' }), false);
  assert.equal(freeToolsEnabled({ NODE_TEST_CONTEXT: 'child', VF_FREE_TOOLS: 'on' }), true);
  const self = fileURLToPath(import.meta.url);
  const r = await enhanceAsset({ file: self, kind: 'image', aspect: '9:16', sceneSec: 3, ffmpegBin: 'ffmpeg', env: { VF_FREE_TOOLS: 'off' } });
  assert.deepEqual(r, { file: self, applied: [] });
});

const FF = process.env.FFMPEG_BIN || 'ffmpeg';
const hasFfmpeg = spawnSync(FF, ['-version']).status === 0;
const tools = findFreeTools();
const ON = { ...process.env, VF_FREE_TOOLS: 'on' };

test('Real-ESRGAN real: una foto pequeña sale al doble', { skip: !hasFfmpeg || !tools.realesrgan ? 'sin FFmpeg o Real-ESRGAN' : false, timeout: 180_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_ft_img_'));
  try {
    const src = path.join(dir, 'small.png');
    spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x568', '-frames:v', '1', src]);
    const r = await enhanceAsset({ file: src, kind: 'image', aspect: '9:16', sceneSec: 3, ffmpegBin: FF, workDir: dir, env: ON });
    assert.notEqual(r.file, src);
    const info = await probeMedia(r.file, FF);
    assert.equal(info?.width, 640);
    assert.match(r.applied.join(), /Real-ESRGAN/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('RIFE real: un clip de 12 fps sale a 24 fps', { skip: !hasFfmpeg || !tools.rife ? 'sin FFmpeg o RIFE' : false, timeout: 300_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_ft_vid_'));
  try {
    const src = path.join(dir, 'slow.mp4');
    spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=12:d=2', '-pix_fmt', 'yuv420p', src]);
    const r = await enhanceAsset({ file: src, kind: 'video', aspect: '9:16', sceneSec: 2, ffmpegBin: FF, workDir: dir, env: ON });
    const info = await probeMedia(r.file, FF);
    assert.ok(info && Math.round(info.fps) === 24, `fps ${info?.fps}`);
    assert.match(r.applied.join(), /RIFE/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('PySceneDetect real: en un vídeo largo elige el plano largo, no el inicio', { skip: !hasFfmpeg || !tools.scenedetect ? 'sin FFmpeg o PySceneDetect' : false, timeout: 300_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_ft_sd_'));
  try {
    const a = path.join(dir, 'a.mp4');
    const b = path.join(dir, 'b.mp4');
    const src = path.join(dir, 'long.mp4');
    spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=360x640:r=30:d=1.5', '-pix_fmt', 'yuv420p', a]);
    spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=30:d=8', '-pix_fmt', 'yuv420p', b]);
    fs.writeFileSync(path.join(dir, 'l.txt'), `file '${a.replace(/\\/g, '/')}'\nfile '${b.replace(/\\/g, '/')}'\n`);
    spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'l.txt'), '-c', 'copy', src]);
    const r = await enhanceAsset({ file: src, kind: 'video', aspect: '9:16', sceneSec: 3, ffmpegBin: FF, workDir: dir, env: ON });
    assert.match(r.applied.join(), /mejor plano desde 1\.[0-9] s/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('el tratamiento de color es un filtro válido de FFmpeg', { skip: !hasFfmpeg ? 'sin FFmpeg' : false }, () => {
  const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=180x320:d=0.2', '-vf', colorGradeFilter({}), '-f', 'null', '-']);
  assert.equal(r.status, 0, r.stderr?.toString());
  assert.equal(colorGradeFilter({ VF_COLOR_GRADE: 'off' }), '');
});

test('enhanceAsset: con el plazo agotado no lanza herramientas y devuelve el original', async () => {
  const file = fileURLToPath(import.meta.url);
  const t = Date.now();
  const r = await enhanceAsset({ file, kind: 'image', aspect: '9:16', sceneSec: 3, ffmpegBin: 'ffmpeg', env: { ...process.env, VF_FREE_TOOLS: 'on' }, maxMs: 0 });
  assert.deepEqual(r, { file, applied: [] });
  assert.ok(Date.now() - t < 5000);
});
