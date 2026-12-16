import { spawnSync } from 'node:child_process';
// Prompts, cuaderno, lector de zip y acabado de clips de la ruta generativa. Los clips de prueba son FALSOS (mandelbrot de FFmpeg):
// esto prueba la plomería, no que ningún modelo genere vídeo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildFinishArgs, buildGenerativeScenes, buildKaggleNotebook, buildVisualPrompt, finishClip, generativeFrames, generativeSize, probeDurationSec, readClipsFromZip } from './generative-pack.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SKIP = hasFfmpeg ? false : 'ffmpeg no disponible';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vf_gp_'));
function fakeClip(dir: string, name: string, sec: number): string {
  const f = path.join(dir, name);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=s=480x832:r=24', '-t', String(sec), '-pix_fmt', 'yuv420p', f]);
  assert.equal(r.status, 0, String(r.stderr));
  return f;
}

/** Zip mínimo (deflate o store) escrito a mano para probar el lector sin depender de `zip`. */
function makeZip(entries: Array<{ name: string; data: Buffer; store?: boolean }>): Buffer {
  const locals: Buffer[] = []; const cds: Buffer[] = []; let off = 0;
  for (const e of entries) {
    const nameB = Buffer.from(e.name); const comp = e.store ? e.data : zlib.deflateRawSync(e.data); const method = e.store ? 0 : 8;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, comp);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(method, 10); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(e.data.length, 24); cd.writeUInt16LE(nameB.length, 28); cd.writeUInt32LE(off, 42);
    cds.push(cd, nameB); off += 30 + nameB.length + comp.length;
  }
  const cdBuf = Buffer.concat(cds); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cdBuf, end]);
}

test('prompts visuales: temas en inglés, cámara distinta por escena, y marca para revisar lo que no encaja', () => {
  const a = buildVisualPrompt('Una ciudad despierta bajo la lluvia', 0);
  assert.match(a.prompt, /city street at night/);
  assert.match(a.prompt, /rain/);
  assert.equal(a.needsReview, false);
  assert.notEqual(buildVisualPrompt('Una ciudad despierta', 0).prompt, buildVisualPrompt('Una ciudad despierta', 1).prompt);
  const b = buildVisualPrompt('Zxqv wplm', 2);
  assert.equal(b.needsReview, true);
  assert.match(b.prompt, /abstract cinematic/);
  assert.doesNotMatch(buildVisualPrompt('hola', 0).prompt, /[áéíóúñ]/i);
});

test('escenas: medidas válidas para LTX, nombres clip_NN.mp4 y prompts editados tienen prioridad', () => {
  for (const a of ['9:16', '16:9'] as const) { const s = generativeSize(a); assert.equal(s.width % 32, 0); assert.equal(s.height % 32, 0); }
  for (const d of [1, 4.2, 8, 20]) { const f = generativeFrames(d); assert.equal((f - 1) % 8, 0); assert.ok(f >= 49 && f <= 161); }
  const sc = buildGenerativeScenes([{ text: 'Una ciudad', durationSec: 4 }, { text: 'Zxqv', durationSec: 5 }], '9:16', [null, 'a red balloon floating']);
  assert.deepEqual(sc.map((x) => x.file), ['clip_01.mp4', 'clip_02.mp4']);
  assert.equal(sc[1].visual, 'a red balloon floating');
  assert.equal(sc[1].needsReview, false);
});

const hasPy3 = spawnSync('python3', ['--version']).status === 0;
test('cuaderno: nbformat 4, escenas con acentos/comillas no rompen el Python', { skip: hasPy3 ? false : 'python3 no disponible' }, () => {
  const sc = buildGenerativeScenes([{ text: 'Dijo "hola" — ¡qué día! \\ ñ', durationSec: 5 }], '9:16', ['a "quoted" prompt with ñ and \\ slash']);
  const nb = buildKaggleNotebook(sc);
  assert.equal(nb.nbformat, 4);
  const dir = tmp();
  const py = nb.cells.filter((c) => c.cell_type === 'code').map((c) => c.source.join('').split('\n').filter((l) => !l.startsWith('!')).join('\n')).join('\n\n');
  fs.writeFileSync(path.join(dir, 'nb.py'), py);
  const r = spawnSync('python3', ['-c', "import ast,sys; src=open(sys.argv[1]).read(); ast.parse(src); ns={}; exec(src.split('import torch')[0], ns); print(len(ns['SCENES']), ns['SCENES'][0]['visual'])", path.join(dir, 'nb.py')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1 a "quoted" prompt with ñ and \\ slash/);
});

test('lector de zip: deflate y store, ignora lo que no es clip, rechaza zips dañados y clips falsos', { skip: SKIP }, () => {
  const dir = tmp();
  const c1 = fs.readFileSync(fakeClip(dir, 'a.mp4', 1)); const c3 = fs.readFileSync(fakeClip(dir, 'b.mp4', 1));
  const zip = makeZip([
    { name: 'clips/clip_03.mp4', data: c3, store: true },
    { name: 'clip_01.mp4', data: c1 },
    { name: 'manifest.json', data: Buffer.from('[]') },
    { name: 'clip_02.mp4', data: Buffer.alloc(5000, 1) },
    { name: '../../etc/clip_07.txt', data: Buffer.from('x') },
  ]);
  const r = readClipsFromZip(zip);
  assert.deepEqual(r.clips.map((c) => c.scene), [1, 3]);
  assert.ok(r.clips[0].data.equals(c1) && r.clips[1].data.equals(c3));
  assert.ok(r.ignored.some((x) => /clip_02\.mp4 \(no parece un MP4\)/.test(x)));
  assert.throws(() => readClipsFromZip(Buffer.from('esto no es un zip')), /no es un \.zip/);
  assert.throws(() => readClipsFromZip(zip.subarray(0, zip.length - 10)), /zip/);
});

test('acabado: sube a 720×1280 a 30 fps y alarga por ping-pong si el clip es más corto que la escena', { skip: SKIP }, async () => {
  const dir = tmp(); const src = fakeClip(dir, 'clip_01.mp4', 2); const out = path.join(dir, 'fin.mp4');
  const args = buildFinishArgs({ inputPath: src, outputPath: out, width: 720, height: 1280, targetSec: 3.5, inputSec: 2 }).join(' ');
  assert.match(args, /reverse/); assert.match(args, /concat/);
  assert.doesNotMatch(buildFinishArgs({ inputPath: src, outputPath: out, width: 720, height: 1280, targetSec: 1.5, inputSec: 2 }).join(' '), /reverse/);
  await finishClip('ffmpeg', { inputPath: src, outputPath: out, width: 720, height: 1280, targetSec: 3.5, inputSec: probeDurationSec('ffprobe', src) });
  const p = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,duration', '-of', 'csv=p=0', out], { encoding: 'utf8' }).stdout.trim().split(',');
  assert.equal(p[0], '720'); assert.equal(p[1], '1280'); assert.equal(p[2], '30/1');
  assert.ok(Number(p[3]) >= 3.9, `duración ${p[3]}`);
  fs.writeFileSync(path.join(dir, 'bad.mp4'), Buffer.alloc(3000, 3));
  assert.throws(() => probeDurationSec('ffprobe', path.join(dir, 'bad.mp4')), /duración/);
});

// ── De punta a punta contra el Gateway real: paquete → importar zip → producir con clips marcados como generativos ──
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';

test('Gateway: pack + import de zip + producción; el clip importado sale etiquetado como IA y una marca falsa se rechaza', { skip: SKIP }, async () => {
  const TOKEN = 'vf_gen_tok'; const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  const dir = tmp();
  try {
    const script = 'Una ciudad despierta bajo la lluvia. Un creador camina con su cámara. Al final amanece sobre las montañas.';
    const pack = (await app.inject({ method: 'POST', url: '/v1/render/generative/pack', headers: H, payload: { script, aspectRatio: '9:16' } })).json();
    assert.equal(pack.ok, true);
    assert.equal(pack.scenes.length, 3);
    assert.match(pack.scenes[0].visual, /city/);
    assert.equal(pack.notebook.nbformat, 4);
    const edited = (await app.inject({ method: 'POST', url: '/v1/render/generative/pack', headers: H, payload: { script, prompts: ['a red balloon'] } })).json();
    assert.equal(edited.scenes[0].visual, 'a red balloon');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/render/generative/pack', headers: H, payload: { script, aspectRatio: '1:1' } })).statusCode, 400);

    const zip = makeZip([{ name: 'clip_01.mp4', data: fs.readFileSync(fakeClip(dir, 'a.mp4', 2)) }, { name: 'clip_03.mp4', data: fs.readFileSync(fakeClip(dir, 'b.mp4', 2)), store: true }, { name: 'clip_09.mp4', data: fs.readFileSync(fakeClip(dir, 'c.mp4', 1)) }]);
    const imp = await app.inject({ method: 'POST', url: '/v1/render/generative/import', headers: H, payload: { script, aspectRatio: '9:16', zipBase64: zip.toString('base64') } });
    assert.equal(imp.statusCode, 200, imp.body);
    const j = imp.json();
    assert.deepEqual(j.clips.map((c: { scene: number }) => c.scene), [1, 3], JSON.stringify(j.ignored));
    assert.deepEqual(j.missing, [2]);
    assert.ok(j.ignored.some((x: string) => /clip_09/.test(x)));
    assert.match(j.clips[0].url, /\/gen_[a-f0-9]+\.mp4$/);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/render/generative/import', headers: H, payload: { script, zipBase64: Buffer.from('x'.repeat(300)).toString('base64') } })).statusCode, 400);

    // marca falsa: un clip subido a mano no puede declararse «generado por IA»
    const up = await app.inject({ method: 'POST', url: '/v1/media/upload', headers: H, payload: { base64: fs.readFileSync(fakeClip(dir, 'd.mp4', 2)).toString('base64'), mimeType: 'video/mp4', filename: 'mio.mp4' } });
    const fake = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script, sceneMedia: [{ kind: 'video', url: up.json().asset.url, generated: true }] } });
    assert.equal(fake.statusCode, 400);
    assert.match(fake.json().error, /marca «generado por IA» no válida/);

    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: { ...H, 'idempotency-key': 'gen-e2e' }, payload: { script, aspectRatio: '9:16', music: 'none', sceneMedia: [{ kind: 'video', url: j.clips[0].url, generated: true }, { kind: 'text' }, { kind: 'video', url: j.clips[1].url, generated: true }] } });
    assert.equal(res.statusCode, 202, res.body);
    let job = res.json().job;
    for (let i = 0; i < 240 && job.status !== 'completed' && job.status !== 'failed'; i++) { await new Promise((r) => setTimeout(r, 1000)); job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${job.id}`, headers: H })).json().job; }
    assert.equal(job.status, 'completed', job.error);
    assert.deepEqual((job.result.sceneSources as Array<{ used: string }>).map((s) => s.used), ['ai', 'text', 'ai']);
    assert.equal(job.result.aiUsed, true);
    assert.match(job.result.sceneSources[0].credit, /generado por IA/);
  } finally {
    await app.close();
  }
});
