import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeImage, dhashFrom9x8, hammingHex, judge, sharpnessAndBrightness } from './image-qc.js';
import { buildParallaxArgs, chooseLayout, renderParallaxClip } from './parallax.js';

const FF = process.env.FFMPEG_BIN || 'ffmpeg';
const HAS_FF = spawnSync(FF, ['-version']).status === 0;

test('funciones puras: nitidez, brillo, huella y veredicto', () => {
  const flat = new Uint8Array(100 * 100).fill(120);
  assert.equal(sharpnessAndBrightness(flat, 100, 100).sharpness, 0);
  const checker = new Uint8Array(100 * 100).map((_, i) => (((i % 100) + Math.floor(i / 100)) % 2 ? 255 : 0));
  assert.ok(sharpnessAndBrightness(checker, 100, 100).sharpness > 1000);
  const h = dhashFrom9x8(new Uint8Array(72).map((_, i) => i % 9));
  assert.equal(h.length, 16); assert.equal(hammingHex(h, h), 0);
  const base = { width: 1024, height: 1024, sharpness: 5, brightness: 120, dhash: h };
  const v = judge(base, { width: 1080, height: 1920 }, [h]);
  assert.deepEqual(v.flags.sort(), ['borrosa', 'duplicada', 'resolucion_baja']);
  assert.equal(v.ok, false);
  assert.equal(judge({ ...base, sharpness: 80, dhash: 'ffffffffffffffff' }, { width: 1080, height: 1920 }, [h]).ok, true, 'resolución baja sola no invalida');
  assert.equal(chooseLayout({ width: 1080, height: 1920, srcWidth: 1024, srcHeight: 1024 }), 'fit_blur');
  assert.equal(chooseLayout({ width: 1080, height: 1920, srcWidth: 864, srcHeight: 1536 }), 'cover');
  assert.ok(buildParallaxArgs({ inputPath: 'a.jpg', outputPath: 'b.mp4', width: 1080, height: 1920, durationSec: 3, srcWidth: 1024, srcHeight: 1024 }).join(' ').includes('alphamerge'));
});

test('analyzeImage distingue una imagen nítida de su versión desenfocada (FFmpeg real) y el encaje 2.5D produce 1080×1920', { skip: !HAS_FF }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iqc-'));
  const sharp = path.join(dir, 's.png');
  const blur = path.join(dir, 'b.png');
  spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1024x1024', '-frames:v', '1', sharp]);
  spawnSync(FF, ['-v', 'error', '-y', '-i', sharp, '-vf', 'gblur=sigma=8', blur]);
  const a = await analyzeImage(FF, sharp, { width: 1080, height: 1920 });
  const b = await analyzeImage(FF, blur, { width: 1080, height: 1920 }, [a.dhash]);
  assert.equal(a.width, 1024);
  assert.ok(a.sharpness > 12 && !a.flags.includes('borrosa'), `nítida: ${a.sharpness}`);
  assert.ok(b.flags.includes('borrosa'), `desenfocada: ${b.sharpness}`);
  assert.ok(b.flags.includes('duplicada'), 'misma imagen desenfocada = casi igual');
  const out = path.join(dir, 'c.mp4');
  await renderParallaxClip(FF, { inputPath: sharp, outputPath: out, width: 1080, height: 1920, durationSec: 2, srcWidth: 1024, srcHeight: 1024 });
  const pr = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,nb_frames', '-of', 'csv=p=0', out]).stdout.toString().trim();
  assert.equal(pr, '1080,1920,60');
});
