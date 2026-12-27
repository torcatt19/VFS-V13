import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCredit, motionFor, normalizeSceneMedia, pickStockItem, uploadKind } from './scene-media.js';
import type { UnifiedMediaItem } from '../media/router.js';

const item = (o: Partial<UnifiedMediaItem>): UnifiedMediaItem => ({
  id: 'x', source: 'pexels', type: 'video', title: 't', width: 1080, height: 1920, duration: 8, previewUrl: '', downloadUrl: 'https://videos.pexels.com/a.mp4', proxyUrl: '', author: 'A', license: 'Pexels', ...o,
});

test('detectMediaType reconoce firmas de vídeo e imagen y rechaza formatos desconocidos', async () => {
  const { detectMediaType } = await import('./scene-media.js');
  const mp4 = Buffer.alloc(12); mp4.write('ftyp', 4, 'ascii');
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const webp = Buffer.from('524946460000000057454250', 'hex');
  assert.equal(detectMediaType(mp4), 'video/mp4');
  assert.equal(detectMediaType(webm), 'video/webm');
  assert.equal(detectMediaType(jpeg), 'image/jpeg');
  assert.equal(detectMediaType(png), 'image/png');
  assert.equal(detectMediaType(webp), 'image/webp');
  assert.equal(detectMediaType(Buffer.from('archivo desconocido')), null);
  assert.equal(detectMediaType(Buffer.alloc(0)), null);
});
test('uploadKind solo acepta archivos subidos al propio Gateway', () => {
  assert.equal(uploadKind('/v1/media/uploads/up_ab12.jpg'), 'image');
  assert.equal(uploadKind('/v1/media/uploads/up_ab12.mp4'), 'video');
  assert.equal(uploadKind('/v1/media/uploads/up_ab12.mp3'), null);
  assert.equal(uploadKind('https://evil.test/a.jpg'), null);
  assert.equal(uploadKind('/v1/media/uploads/../../etc/passwd.jpg'), null);
  assert.equal(uploadKind('file:///c:/x.png'), null);
});

test('normalizeSceneMedia defaults omitted scenes to auto; invalid input is explicit', () => {
  assert.deepEqual(normalizeSceneMedia(undefined, 3).specs.map((s) => s.kind), ['auto', 'auto', 'auto']);
  const ok = normalizeSceneMedia([{ kind: 'image', url: '/v1/media/uploads/up_1.png' }, null, { kind: 'stock', query: 'ciudad de noche' }, { kind: 'ai' }], 4);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.specs.map((s) => s.kind), ['image', 'auto', 'stock', 'ai']);
  assert.match(normalizeSceneMedia([{ kind: 'image', url: 'https://x.test/a.jpg' }], 1).errors[0], /sube primero/);
  assert.match(normalizeSceneMedia([{ kind: 'video', url: '/v1/media/uploads/up_1.png' }], 1).errors[0], /es una imagen/);
  assert.match(normalizeSceneMedia([{ kind: 'magia' }], 1).errors[0], /no válido/);
  assert.match(normalizeSceneMedia('x', 1).errors[0], /lista/);
  assert.match(normalizeSceneMedia([{}, {}, {}], 2).errors[0], /3 entradas/);
});

test('normalizeSceneMedia limita las escenas con stock e IA', () => {
  const many = (kind: string, n: number) => Array.from({ length: n }, () => ({ kind }));
  assert.match(normalizeSceneMedia(many('stock', 16), 16).errors.join(' '), /stock/);
  assert.match(normalizeSceneMedia(many('ai', 13), 13).errors.join(' '), /IA/);
  assert.deepEqual(normalizeSceneMedia(many('ai', 12), 12).errors, []);
});

test('pickStockItem prefiere la orientación pedida, el vídeo y descarta lo no https', () => {
  const land = item({ id: 'land', width: 1920, height: 1080 });
  const port = item({ id: 'port', width: 1080, height: 1920 });
  assert.equal(pickStockItem([land, port], '9:16')?.id, 'port');
  assert.equal(pickStockItem([land, port], '16:9')?.id, 'land');
  const photo = item({ id: 'photo', type: 'photo' });
  assert.equal(pickStockItem([photo, port], '9:16', true)?.id, 'port');
  assert.equal(pickStockItem([photo, port], '9:16', false)?.id, 'photo');
  const wideVideo = item({ id: 'wide-video', width: 1920, height: 1080 });
  const portraitPhoto = item({ id: 'portrait-photo', type: 'photo', width: 1080, height: 1920 });
  assert.equal(pickStockItem([portraitPhoto, wideVideo], '9:16', true)?.id, 'wide-video');
  assert.equal(pickStockItem([item({ downloadUrl: 'http://x.test/a.mp4' }), item({ type: 'audio' })], '9:16'), undefined);
  assert.equal(pickStockItem([], '9:16'), undefined);

  const astronaut = item({ id: 'astronaut', title: 'Astronaut on Mars', width: 1080, height: 1920 });
  const beach = item({ id: 'beach', title: 'Tropical beach and ocean', width: 1080, height: 1920 });

  assert.equal(pickStockItem([beach, astronaut], '9:16', true, 'astronaut mars')?.id, 'astronaut');
  assert.ok(pickStockItem([beach], '9:16', true, 'astronaut mars'), 'sin coincidencias de palabras (búsqueda en español, títulos en inglés) no se descarta todo');
  assert.ok(pickStockItem([beach, astronaut], '9:16', true, 'tokyo night neon'));
  assert.equal(pickStockItem([beach], '9:16')?.id, 'beach');
});

test('formatCredit y motionFor', () => {
  assert.equal(formatCredit(item({ title: 'Nebulosa', author: 'NASA', source: 'nasa', license: 'Public Domain' })), 'Nebulosa · NASA · nasa · Public Domain');
  assert.equal(motionFor(0), 'zoom_in');
  assert.equal(motionFor(4), 'pan_right');
});

test('stylesForPrompt: siempre cinematic y añade especialidades del catálogo según el texto', async () => {
  const { stylesForPrompt } = await import('./scene-media.js');
  assert.deepEqual(stylesForPrompt('algo neutro'), ['cinematic']);
  assert.deepEqual(stylesForPrompt('Una ciudad de noche con coches'), ['cinematic', 'environments', 'vehicles']);
  assert.ok(stylesForPrompt('mujer emprendedora presenta el producto').includes('humans_faces'));
  assert.ok(stylesForPrompt('mujer emprendedora presenta el producto').includes('advertising_product'));
  assert.ok(stylesForPrompt('x'.repeat(5)).length <= 4);
});
