import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createMediaProbe, createMosaic, extractAudioBase64, jpegSize } from './media-probe.js';

function hasFfmpeg(): boolean {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}
const FF = hasFfmpeg();

test('media-probe con ffmpeg real: fotograma, sonoridad, duración y audio', { skip: !FF && 'ffmpeg no disponible' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-probe-'));
  try {
    const clip = path.join(dir, 'c.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-shortest', '-pix_fmt', 'yuv420p', clip]);
    const probe = createMediaProbe('ffmpeg');
    const jpg = await probe.frameJpeg(clip, 1, 512);
    assert.equal(jpg[0], 0xff);
    assert.equal(jpg[1], 0xd8);
    const d = await probe.duration(clip);
    assert.ok(d !== undefined && Math.abs(d - 2) < 0.3, `duración ${d}`);
    const l = await probe.loudness(clip);
    assert.ok(typeof l === 'number' && l < 0 && l > -60, `lufs ${l}`);
    const b64 = await extractAudioBase64(clip, 'ffmpeg');
    assert.ok(b64 && b64.length > 100);
    assert.equal(await probe.duration(path.join(dir, 'no-existe.mp4')), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mosaico: fotogramas verticales en fila, horizontales en dos columnas', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('ffmpeg no disponible');
  const shot = (s: string) => ({ label: s, base64: spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${s}:d=1`, '-frames:v', '1', '-f', 'mjpeg', '-'], { maxBuffer: 1 << 26 }).stdout.toString('base64') });
  const size = async (s: string, n: number) => jpegSize(Buffer.from((await createMosaic()(Array.from({ length: n }, () => shot(s)))).base64, 'base64'));
  assert.deepEqual(await size('360x640', 4), { width: 1536, height: 682 });
  assert.deepEqual(await size('640x360', 3), { width: 1280, height: 720 });
});
