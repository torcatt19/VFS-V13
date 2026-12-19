import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { blenderEnabled, findBlenderBin, parseDrawingTag, pickBlenderScene, renderBlenderScene } from './blender-scenes.js';

test('elige el concepto o el gesto según la frase', () => {
  assert.deepEqual(pickBlenderScene('Las ventas crecieron un 300 % en un año'), { kind: 'concept', kit: 'growth' });
  assert.deepEqual(pickBlenderScene('Todo está conectado por una red invisible de datos'), { kind: 'concept', kit: 'network' });
  assert.deepEqual(pickBlenderScene('¿Sabías que los pulpos tienen tres corazones?'), { kind: 'stickman', anim: 'think' });
  assert.deepEqual(pickBlenderScene('¡Por fin lo logramos!'), { kind: 'stickman', anim: 'celebrate' });
  assert.deepEqual(pickBlenderScene('El agua del lago es tranquila'), { kind: 'stickman', anim: 'explain' });
});

test('VF_BLENDER=off lo desactiva y sin Blender devuelve null (respaldo intacto)', async () => {
  assert.equal(blenderEnabled({ VF_BLENDER: 'off' }), false);
  assert.equal(blenderEnabled({}), true);
  assert.equal(blenderEnabled({ NODE_TEST_CONTEXT: 'child' }), false);
  assert.equal(blenderEnabled({ NODE_TEST_CONTEXT: 'child', VF_BLENDER: 'on' }), true);
  const out = path.join(os.tmpdir(), `vf_bl_test_${Date.now()}.mp4`);
  const r = await renderBlenderScene({ text: 'hola', durationSec: 3, aspect: '9:16', ffmpegBin: 'ffmpeg', outPath: out, env: { VF_BLENDER: 'off' } });
  assert.equal(r, null);
  assert.equal(fs.existsSync(out), false);
});

const FF = process.env.FFMPEG_BIN || 'ffmpeg';
const realBlender = findBlenderBin();
const hasFfmpeg = spawnSync(FF, ['-version']).status === 0;

test('render real con Blender: crea un MP4 de la duración pedida', { skip: !realBlender || !hasFfmpeg ? 'Blender o FFmpeg no disponibles' : false, timeout: 300_000 }, async () => {
  const out = path.join(os.tmpdir(), `vf_bl_real_${Date.now()}.mp4`);
  try {
    const r = await renderBlenderScene({ text: 'Las ganancias suben cada mes', durationSec: 5, aspect: '9:16', ffmpegBin: FF, outPath: out, env: { ...process.env, VF_BLENDER: 'on' } });
    assert.deepEqual(r, { kind: 'concept', kit: 'growth' });
    assert.ok(fs.statSync(out).size > 10_000);
    const probe = spawnSync(FF.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')), ['-v', 'error', '-show_entries', 'format=duration:stream=width,height', '-of', 'default=nw=1', out]).stdout.toString();
    assert.match(probe, /width=1080/);
    assert.match(probe, /height=1920/);
    const dur = Number(/duration=([\d.]+)/.exec(probe)?.[1]);
    assert.ok(Math.abs(dur - 5) < 0.3, `duración ${dur}`);
  } finally {
    fs.rmSync(out, { force: true });
  }
});

test('respeta la elección explícita del Director Visual', () => {
  assert.deepEqual(pickBlenderScene('[dibujo:growth] Un personaje explica una subida'), { kind: 'concept', kit: 'growth' });
  assert.deepEqual(pickBlenderScene('[dibujo:network] Una historia sobre ventas'), { kind: 'concept', kit: 'network' });
  assert.deepEqual(pickBlenderScene('[dibujo:stickman_walk] Una pregunta sorprendente'), { kind: 'stickman', anim: 'walk' });
  assert.deepEqual(pickBlenderScene('[dibujo:stickman_talk] Un proceso de crecimiento'), { kind: 'stickman', anim: 'talk' });
  assert.deepEqual(pickBlenderScene('[dibujo:stickman_think] ¡Por fin lo logramos!'), { kind: 'stickman', anim: 'think' });
  assert.deepEqual(pickBlenderScene('[dibujo:stickman_celebrate] Una duda'), { kind: 'stickman', anim: 'celebrate' });
  assert.deepEqual(pickBlenderScene('[dibujo:stickman_shrug] Mira esto'), { kind: 'stickman', anim: 'shrug' });
});
test('la etiqueta del Director manda sobre las palabras clave', () => {
  assert.deepEqual(pickBlenderScene('[dibujo:network] Las ventas crecieron mucho'), { kind: 'concept', kit: 'network' });
  assert.deepEqual(pickBlenderScene('[dibujo:stickman_point] Mira esto'), { kind: 'stickman', anim: 'point' });
  assert.deepEqual(pickBlenderScene('[dibujo:raro] Las ventas crecieron'), { kind: 'concept', kit: 'growth' });
  assert.equal(parseDrawingTag('[dibujo:growth] Hola mundo').rest, 'Hola mundo');
});

test('también entiende la descripción en inglés del Director (respaldo de una escena de IA)', () => {
  assert.deepEqual(pickBlenderScene('A glowing network of connected nodes representing data and algorithms'), { kind: 'concept', kit: 'network' });
  assert.deepEqual(pickBlenderScene('Rising bar chart showing revenue growth'), { kind: 'concept', kit: 'growth' });
  assert.deepEqual(pickBlenderScene('Person celebrating success with friends'), { kind: 'stickman', anim: 'celebrate' });
});

test('un concepto más largo que su animación termina en el estado final: no vuelve a empezar', { skip: !realBlender || !hasFfmpeg ? 'Blender o FFmpeg no disponibles' : false, timeout: 300_000 }, async () => {
  const out = path.join(os.tmpdir(), `vf_bl_hold_${Date.now()}.mp4`);
  const frame = (t: number) => spawnSync(FF, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'scale=64:114', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']).stdout;
  const diff = (a: Buffer, b: Buffer) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
  try {
    assert.ok(await renderBlenderScene({ text: 'Las ganancias suben cada mes', durationSec: 6.5, aspect: '9:16', ffmpegBin: FF, outPath: out, env: { ...process.env, VF_BLENDER: 'on' } }));
    const [start, end, last] = [frame(0.1), frame(3.8), frame(6.2)];
    assert.ok(diff(end, last) < 1.5, `se movió tras terminar: ${diff(end, last)}`);
    assert.ok(diff(start, last) > 4, 'acaba con la gráfica crecida');
  } finally { fs.rmSync(out, { force: true }); }
});
