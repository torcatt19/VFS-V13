import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { castPrefix, findBars, KeyframeStudio, keyframePrompt, sanitizeCast, trimBars, type KeyframeGenerator } from './ai-keyframe.js';

const FF = process.env.FFMPEG_BIN || 'ffmpeg';
const skip = spawnSync(FF, ['-version']).status === 0 ? false : 'sin FFmpeg';
const robot = { id: 'robot', look: 'small rusty robot with round blue eyes' };
const man = { id: 'man', look: 'old man with a white beard and navy coat' };
const png = (vf: string) => spawnSync(FF, ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=576x1024${vf}`, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-'], { maxBuffer: 1 << 26 }).stdout;

test('franjas de cine: solo si están en los dos lados', () => {
  const img = (f: (y: number) => number) => Uint8Array.from({ length: 10 * 100 }, (_, i) => f(Math.floor(i / 10)));
  assert.deepEqual(findBars(img((y) => (y < 8 || y >= 94 ? 0 : 120)), 10, 100), { top: 8, bottom: 6, left: 0, right: 0 });
  assert.equal(findBars(img((y) => (y < 20 ? 0 : 120)), 10, 100).top, 0, 'un techo oscuro no es una franja');
  assert.equal(findBars(img(() => 0), 10, 100).top, 0, 'una imagen negra no se recorta');
});

test('FFmpeg real: quita las franjas y conserva el tamaño; una imagen limpia sale intacta', { skip }, async () => {
  const size = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)];
  const clean = png('');
  assert.equal((await trimBars(FF, { buffer: clean, ext: 'png' }, 576, 1024)).buffer, clean);
  const barred = png(',drawbox=y=0:h=60:color=black:t=fill,drawbox=y=964:h=60:color=black:t=fill');
  const out = await trimBars(FF, { buffer: barred, ext: 'png' }, 576, 1024);
  assert.equal(out.trimmed, true);
  assert.deepEqual(size(out.buffer), [576, 1024]);
  assert.equal((await trimBars(FF, out, 576, 1024)).buffer, out.buffer, 'ya no queda franja');
});

test('cada personaje tiene UNA ficha por vídeo y sus escenas la reciben como referencia', async () => {
  const calls: Array<{ prompt: string; refs: string[] }> = [];
  let left = 10;
  const gen: KeyframeGenerator = { remaining: () => left, generate: async (prompt, o) => { calls.push({ prompt, refs: (o.references ?? []).map(String) }); return { buffer: Buffer.from(/reference photo: small/.test(prompt) ? 'R' : /reference photo/.test(prompt) ? 'M' : 'ESCENA'), ext: 'jpg' }; } };
  const studio = new KeyframeStudio(gen, 'no-existe');
  const size = { width: 576, height: 1024 };
  await studio.make(`${castPrefix([robot])}sits on the floor`, [robot], size);
  await studio.make(`${castPrefix([man, robot])}stand together`, [man, robot], size);
  assert.equal(calls.filter((c) => /reference photo/.test(c.prompt)).length, 2);
  assert.deepEqual(calls.filter((c) => c.refs.length).map((c) => c.refs), [['R'], ['M', 'R']]);
  left = 0;
  assert.equal(await studio.make('x', [], size), null, 'sin cupo, el motor usa su respaldo');
});

test('el prompt dice qué imagen es quién y no repite la descripción en la acción', () => {
  const p = keyframePrompt(`${castPrefix([robot])}sits on the floor`, [robot]);
  assert.equal(p.split(robot.look).length - 1, 1);
  assert.match(p, /Image 1 is this character.*New scene: sits on the floor/);
  assert.equal(sanitizeCast([{ id: 'a', look: 'corto' }, 7, null]), undefined);
});
