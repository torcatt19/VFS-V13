// v11.2: allowlist exacta de JSON2Video, línea de tiempo OTIO, corrección tonal y puente de profundidad (con modelo SINTÉTICO:
// prueba la tubería onnxruntime → PNG, NO la calidad de Depth Anything, cuyo modelo real no se pudo descargar en este servidor).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertAllowedMediaProxyUrl } from '../../core/security.js';
import { buildOtio, mediaTarget } from './otio.js';
import { toneFilter } from './parallax.js';
import { estimateDepth, findDepthTool, DEPTH_MODEL_FILE } from './depth-estimator.js';

test('allowlist: solo renders de JSON2Video en su bucket exacto; el resto de amazonaws sigue bloqueado', () => {
  assert.equal(assertAllowedMediaProxyUrl('https://json2video-cdn1.s3.amazonaws.com/clients/3yqp4BgRcb/renders/2026-12-11-c9bec2604c2f204a.mp4').hostname, 'json2video-cdn1.s3.amazonaws.com');
  assert.throws(() => assertAllowedMediaProxyUrl('https://json2video-cdn1.s3.amazonaws.com/otra/cosa.mp4'), /Ruta no autorizada/);
  assert.throws(() => assertAllowedMediaProxyUrl('http://json2video-cdn1.s3.amazonaws.com/clients/abcd/renders/x1.mp4'), /HTTPS/);
  assert.throws(() => assertAllowedMediaProxyUrl('https://evil-bucket.s3.amazonaws.com/clients/abcd/renders/x1.mp4'), /no autorizado/);
  assert.throws(() => assertAllowedMediaProxyUrl('https://json2video-cdn1.s3.amazonaws.com.evil.com/clients/abcd/renders/x1.mp4'), /no autorizado/);
  assert.throws(() => assertAllowedMediaProxyUrl('https://json2video-cdn1.s3.amazonaws.com:8443/clients/abcd/renders/x1.mp4'), /Ruta no autorizada/);
});

test('OTIO: estructura válida, rutas locales seguras y duración total', () => {
  const t = { fps: 30, aspect: '9:16' as const, title: 'Prueba', voiceAudioUrl: '/v1/media/uploads/tts_ab12.mp3', scenes: [
    { order: 1, url: '/v1/media/uploads/up_aa11.mp4', mediaKind: 'video' as const, durationSec: 3.5, narration: 'Hola', used: 'ai_image' },
    { order: 2, url: '/v1/media/uploads/../../secreto.txt', mediaKind: 'video' as const, durationSec: 2, narration: 'Mundo', used: 'text' } ] };
  const o = buildOtio(t, '/tmp/up') as { tracks: { children: Array<{ children: Array<{ media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: string; target_url?: string } }; source_range: { duration: { value: number } } }> }> } };
  const v = o.tracks.children[0].children;
  assert.match(String(v[0].media_references.DEFAULT_MEDIA.target_url), /^file:\/\/\/([A-Za-z]:)?\/tmp\/up\/up_aa11\.mp4$/);
  assert.equal(v[1].media_references.DEFAULT_MEDIA.OTIO_SCHEMA, 'MissingReference.1', 'ruta con ../ no se exporta');
  assert.equal(v[0].source_range.duration.value, 105);
  assert.equal(mediaTarget('javascript:alert(1)', '/tmp'), undefined);
  // Validación con la biblioteca oficial OpenTimelineIO si está instalada (Python): se lee y se recalcula la duración.
  const py = spawnSync('python3', ['-c', 'import sys,opentimelineio as o; t=o.adapters.read_from_string(sys.stdin.read(),"otio_json"); print(t.duration().to_seconds(), len(t.video_tracks()[0]))'], { input: JSON.stringify(o) });
  if (py.status === 0) assert.equal(py.stdout.toString().trim(), '5.5 2');
});

test('corrección tonal: solo toca imágenes muy oscuras o lavadas', () => {
  assert.equal(toneFilter(120), '');
  assert.match(toneFilter(40), /gamma=1\.25/);
  assert.match(toneFilter(220), /gamma=0\.81/);
  assert.equal(toneFilter(undefined), '');
});

test('profundidad: sin instalar devuelve null; instalada (modelo sintético) genera un PNG gris del tamaño de la imagen', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'dep0-'));
  assert.equal(findDepthTool(path.join(empty, 'gw')), null);
  assert.equal(await estimateDepth('ffmpeg', 'x.jpg', 'y.png', { cwd: path.join(empty, 'gw') }), null);
  const realTool = path.resolve(process.cwd(), '..', 'tools', 'depth');
  if (!fs.existsSync(path.join(realTool, 'node_modules', 'onnxruntime-node')) || spawnSync('ffmpeg', ['-version']).status !== 0) return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dep1-'));
  const tool = path.join(root, 'tools', 'depth');
  fs.mkdirSync(path.join(tool, 'models'), { recursive: true });
  fs.copyFileSync(path.join(realTool, 'depth.mjs'), path.join(tool, 'depth.mjs'));
  fs.symlinkSync(path.join(realTool, 'node_modules'), path.join(tool, 'node_modules'));
  fs.copyFileSync(path.resolve('test/fixtures/fake-depth.onnx'), path.join(tool, 'models', DEPTH_MODEL_FILE));
  const img = path.join(root, 'i.png');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=864x1536', '-frames:v', '1', img]);
  const out = await estimateDepth('ffmpeg', img, path.join(root, 'd.png'), { cwd: path.join(root, 'gw') });
  assert.ok(out);
  assert.equal(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,pix_fmt', '-of', 'csv=p=0', out!]).stdout.toString().trim(), '864,1536,gray');
});
