import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { lastFrame, TakeChain } from './take-chain.js';

const FF = process.env.FFMPEG_BIN || 'ffmpeg';
const skip = spawnSync(FF, ['-version']).status === 0 ? false : 'sin FFmpeg';

test('FFmpeg real: devuelve el ÚLTIMO fotograma del clip, no otro', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_chain_'));
  try {
    const clip = path.join(dir, 'c.mp4');
    // rojo todo el clip y azul solo en los 2 últimos fotogramas
    assert.equal(spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', "color=red:s=96x160:r=24:d=2,drawbox=color=blue:t=fill:enable='gte(n,46)'", '-pix_fmt', 'yuv420p', clip]).status, 0);
    const img = await lastFrame(FF, clip);
    assert.ok(img);
    const px = spawnSync(FF, ['-v', 'error', '-i', 'pipe:0', '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { input: img.buffer }).stdout;
    assert.ok(px[2] > 180 && px[0] < 60, `esperaba azul y salió ${[...px]}`);
    assert.equal(await lastFrame(FF, path.join(dir, 'no-existe.mp4')), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('solo encadena con la toma IA inmediatamente anterior y si el Director lo pidió', async () => {
  const seen: string[] = [];
  const chain = new TakeChain(async (c) => { seen.push(c); if (c === 'roto') throw new Error('x'); return { buffer: Buffer.from(c), ext: 'png' }; });
  chain.remember(0, 'toma0');
  chain.remember(3, 'roto');
  assert.equal(String((await chain.startFor(1, true))?.buffer), 'toma0');
  assert.equal(await chain.startFor(1, false), null);
  assert.equal(await chain.startFor(2, true), null, 'la anterior no fue una toma IA');
  assert.equal(await chain.startFor(4, true), null, 'si no se puede leer, la toma sigue con su fotograma');
  assert.deepEqual(seen, ['toma0', 'roto']);
});
