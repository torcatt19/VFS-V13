import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planCharacterOverlays } from './character-overlay-bridge.js';
import { characterBeatsFor, denylistMatch, isDrawnScene, relevanceKeywordsFor, selectStock, summarizeRejections, MIN_FALLBACK_RELEVANCE } from './stock-selection.js';
import { candidateFromMediaItem } from './media-relevance.js';

const mk = (id: string, title: string, over: Record<string, unknown> = {}) => ({ id, type: 'video', source: 'pexels', title, width: 1080, height: 1920, previewUrl: '', downloadUrl: `https://x.test/${id}.mp4`, proxyUrl: '', ...over }) as any;

test('denylist: ES+EN, sin acentos ni mayusculas, todas las fuentes', () => {
  for (const t of ['Diez datos que confirman la falsa plandemia', 'Plandemic: the hidden story', 'PLANDEMIC full video', 'Teoría CONSPIRACIÓN mundial', 'conspiracy theories', 'Fake News exposed', 'El bulo del año', 'hoax video', 'Illuminati symbols', 'El Nuevo Orden Mundial', 'new world order', 'Flat Earth proof', 'La Tierra Plana', 'chemtrails over city', 'movimiento anti-vacunas', 'antivacuna', 'QAnon rally', 'propaganda poster', 'NSFW clip', 'explicit content', 'falsa pandemia']) {
    assert.ok(denylistMatch(t), t);
  }
  for (const t of ['People in a busy cafe', 'Phone on a wooden table', 'Vaccine lab research', 'Peaceful church at sunset']) assert.equal(denylistMatch(t), undefined, t);
});

test('selectStock: la denylist rechaza siempre, tambien sin social_pro, y la fuente cuenta', () => {
  const items = [mk('a', 'Diez datos falsa plandemia', { source: 'internet_archive' }), mk('b', 'Man holding phone'), mk('c', 'ok clip', { source: 'qanon_archive' })];
  const r = selectStock(items, candidateFromMediaItem, ['phone'], '9:16', { socialPro: false });
  assert.deepEqual(r.ranked.map((x) => x.item.id), ['b']);
  assert.deepEqual(r.rejections.map((x) => [x.id, x.reason]).sort(), [['a', 'denylist'], ['c', 'denylist']]);
});

test('selectStock social_pro: descarta por relevancia y anota la puntuacion', () => {
  const items = [mk('bird', 'Bird flying over lake'), mk('cafe', 'Busy cafe with people')];
  const r = selectStock(items, candidateFromMediaItem, ['cafe', 'people'], '9:16', { socialPro: true });
  assert.deepEqual(r.ranked.map((x) => x.item.id), ['cafe']);
  const rej = r.rejections.find((x) => x.id === 'bird')!;
  assert.equal(rej.reason, 'relevancia');
  assert.ok(typeof rej.score === 'number' && rej.score < 35);
  assert.equal(r.lowRelevance, false);
});

test('selectStock social_pro: si todo queda bajo el minimo se usa el mejor con >= 20 (no relleno, no denylist) con relevancia baja', () => {
  const items = [mk('plexus', 'Plexus particles background'), mk('bird', 'Bird flying over lake'), mk('church', 'Aerial church', { width: 1920, height: 1080 }), mk('bad', 'conspiracy truth')];
  const r = selectStock(items, candidateFromMediaItem, ['cafe', 'people'], '9:16', { socialPro: true });
  assert.equal(r.lowRelevance, true);
  assert.equal(r.ranked[0].item.id, 'bird', 'vertical HD gana a la apaisada');
  assert.ok(r.ranked[0].score >= MIN_FALLBACK_RELEVANCE);
  assert.ok(!r.ranked.some((x) => x.item.id === 'plexus' || x.item.id === 'bad'));
  assert.ok(r.rejections.some((x) => x.id === 'plexus' && x.reason === 'relleno'));
  assert.ok(r.rejections.some((x) => x.id === 'bad' && x.reason === 'denylist'));
});

test('selectStock social_pro: nada por encima de 20 -> sin candidatos', () => {
  const items = [mk('w', 'Bird flying', { width: 100, height: 100 })];
  const r = selectStock(items, candidateFromMediaItem, ['cafe'], '9:16', { socialPro: true });
  assert.equal(r.ranked.length, 0);
  assert.equal(r.lowRelevance, false);
});

test('selectStock: excluye lo ya rechazado y lo no https', () => {
  const items = [mk('a', 'cafe'), mk('b', 'cafe', { downloadUrl: 'http://x.test/b.mp4' }), mk('c', 'cafe')];
  const r = selectStock(items, candidateFromMediaItem, ['cafe'], '9:16', { socialPro: true, rejectedUrls: new Set(['https://x.test/a.mp4']) });
  assert.deepEqual(r.ranked.map((x) => x.item.id), ['c']);
});

test('summarizeRejections lista los 5 primeros', () => {
  const rejs = Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, title: `Titulo ${i}`, reason: 'relevancia' as const, score: i }));
  const s = summarizeRejections(rejs);
  assert.equal(s.length, 5);
  assert.match(s[0], /Titulo 0/);
  assert.match(s[0], /relevancia/);
});

test('relevanceKeywordsFor: stockQuery/visualPrompt del Director en ingles mandan; sin ellos, el texto ES se pasa a EN', () => {
  const dir = relevanceKeywordsFor({ text: 'la gente decide en tres segundos', directorQuery: 'people at busy cafe', engineQuery: 'gente decide tres' });
  assert.deepEqual(dir.slice(0, 3), ['people', 'busy', 'cafe']);
  assert.ok(!dir.includes('gente'));
  const es = relevanceKeywordsFor({ text: 'Solo tu teléfono y el dinero en la ciudad', engineQuery: 'telefono dinero ciudad' });
  assert.ok(es.includes('phone') && es.includes('money') && es.includes('city'), es.join(','));
  // el prompt con etiqueta [dibujo:x] no aporta palabras de etiqueta
  const tagged = relevanceKeywordsFor({ text: 'x', directorQuery: '[dibujo:growth] growing chart' });
  assert.ok(tagged.includes('chart') && tagged.includes('growing'), tagged.join(','));
  assert.ok(!tagged.includes('dibujo') && !tagged.includes('growth'), tagged.join(','));
});

test('isDrawnScene: blender, stickman, animacion y tarjeta con [dibujo:..]', () => {
  assert.equal(isDrawnScene({ kind: 'blender' } as any, { used: 'animation' } as any), true);
  assert.equal(isDrawnScene({ kind: 'stickman' } as any, { used: 'animation' } as any), true);
  assert.equal(isDrawnScene({ kind: 'auto' } as any, { used: 'animation' } as any), true);
  assert.equal(isDrawnScene({ kind: 'text', prompt: '[dibujo:growth] frase' } as any, { used: 'text' } as any), true);
  assert.equal(isDrawnScene({ kind: 'text' } as any, { used: 'text' } as any), false);
  assert.equal(isDrawnScene({ kind: 'stock' } as any, { used: 'stock_video' } as any), false);
  assert.equal(isDrawnScene(undefined, { used: 'stock_video' } as any), false);
});

test('summarizeRejections: lista negra y descargas van antes que los descartes por puntuación', () => {
  const rejs = [
    ...Array.from({ length: 6 }, (_, i) => ({ id: `l${i}`, title: `Bajo ${i}`, reason: 'relevancia' as const, score: 10 })),
    { id: 'd', title: 'Conspira', reason: 'denylist' as const, detail: 'conspira' },
    { id: 'x', title: 'Roto', reason: 'descarga' as const },
  ];
  const s = summarizeRejections(rejs);
  assert.match(s[0], /Conspira/);
  assert.match(s[1], /Roto/);
  assert.equal(s.length, 5);
});

// Personaje de verdad: catálogo temporal como character-plan.test.ts, planificador real y beats de characterBeatsFor.
const PNG_4X4 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAEAQMAAACTPww9AAAAA1BMVEX/AAAZ4gk3AAAAAXRSTlMAQObYZgAAAApJREFUCNdjYAAAAAIAAeIhvDMAAAAASUVORK5CYII=', 'base64');
const REAL_GATEWAY = fileURLToPath(new URL('../../../', import.meta.url));
function makeGateway(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-charskip-'));
  fs.mkdirSync(path.join(dir, 'assets', 'characters'), { recursive: true });
  for (const f of ['vfs-overlay-rules.json', 'contextual-overlay.mjs', 'overlay-render-hook.mjs']) fs.copyFileSync(path.join(REAL_GATEWAY, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'assets', 'characters', 'manifest.json'), JSON.stringify({ characters: [{ id: 'c1', name: 'Uno', file: 'uno.png', mode: 'auto', enabled: true }] }));
  fs.writeFileSync(path.join(dir, 'assets', 'characters', 'uno.png'), PNG_4X4);
  return dir;
}

test('personaje: sin overlay en la escena dibujada y con overlay en la normal del mismo vídeo', async () => {
  const dir = makeGateway();
  try {
    const scenes = [{ text: 'Mira esto con calma', durationSec: 5 }, { text: 'Y ahora el resumen final', durationSec: 5 }];
    const cb = characterBeatsFor([{ kind: 'text', prompt: '[dibujo:growth] Mira esto con calma' }, { kind: 'stock' }], [{ used: 'text' }, { used: 'stock_video' }], undefined);
    assert.deepEqual(cb.drawn, [0]);
    assert.deepEqual(cb.beats, ['none', undefined]);
    const withSkip = await planCharacterOverlays(scenes, { id: 'c1', mode: 'auto' }, cb.beats, dir);
    assert.equal(withSkip.overlays.length, 1);
    assert.ok(withSkip.overlays[0].startSec >= 5, `el overlay es de la escena 2: ${withSkip.overlays[0].startSec}`);
    // Control: sin escenas dibujadas, las dos llevan personaje (y los beats del estilo se conservan).
    const none = characterBeatsFor([{ kind: 'stock' }, { kind: 'stock' }], [{ used: 'stock_video' }, { used: 'stock_photo' }], ['enter', undefined]);
    assert.deepEqual(none.beats, ['enter', undefined]);
    assert.equal((await planCharacterOverlays(scenes, { id: 'c1', mode: 'auto' }, none.beats, dir)).overlays.length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
