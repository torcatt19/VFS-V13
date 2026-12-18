import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN_RELEVANCE, candidateFromMediaItem, rankCandidates, sceneKeywords, scoreCandidate, urlSlugWords } from './media-relevance.js';

test('sceneKeywords quita palabras vacías y traduce lo que query-smart conoce', () => {
  const kw = sceneKeywords('La ciudad de noche con lluvia y el dinero');
  assert.ok(kw.includes('city') && kw.includes('night') && kw.includes('rain') && kw.includes('money'), kw.join(','));
  assert.ok(!kw.includes('de') && !kw.includes('la') && !kw.includes('con'));
  // Con la consulta ya traducida primero van sus palabras; las del texto sin traducción conocida no se añaden.
  const withQuery = sceneKeywords('Ahorra cada mes sin sufrir', 'saving money');
  assert.deepEqual(withQuery.slice(0, 2), ['saving', 'money']);
  assert.ok(!withQuery.includes('ahorra'));
  assert.deepEqual(sceneKeywords('', undefined), []);
});

test('urlSlugWords lee la ruta de pexels y descarta números, extensiones y ruido', () => {
  assert.deepEqual(urlSlugWords('https://www.pexels.com/video/aerial-view-of-clouds-123456/'), ['aerial', 'view', 'clouds']);
  assert.deepEqual(urlSlugWords('https://videos.pexels.com/video-files/123/123-hd_1080_1920_30fps.mp4'), []);
  assert.deepEqual(urlSlugWords(undefined), []);
});

test('scoreCandidate: coincidencia, orientación y resolución pesan 60/25/15', () => {
  const kw = ['city', 'night'];
  const exact = scoreCandidate({ title: 'City at night', url: 'https://x.test/a', width: 1080, height: 1920 }, kw, '9:16');
  assert.equal(exact, 100);
  const landscape = scoreCandidate({ title: 'City at night', url: 'https://x.test/a', width: 1920, height: 1080 }, kw, '9:16');
  assert.equal(landscape, 75, 'sin el 25 % de orientación');
  assert.equal(scoreCandidate({ title: 'City at night', url: 'https://x.test/a', width: 1920, height: 1080 }, kw, '16:9'), 100);
  const half = scoreCandidate({ title: 'City park', width: 1080, height: 1920, url: '' }, kw, '9:16');
  assert.equal(half, 30 + 25 + 15);
});

test('scoreCandidate: sin texto recibe el 50 % neutro del componente de palabras', () => {
  const kw = ['city'];
  const neutral = scoreCandidate({ url: 'https://videos.pexels.com/video-files/1/1-hd_1080_1920_30fps.mp4', width: 1080, height: 1920 }, kw, '9:16');
  assert.equal(neutral, 30 + 25 + 15);
  assert.ok(neutral >= MIN_RELEVANCE);
});

test('scoreCandidate: con texto y ninguna palabra en común queda por debajo del mínimo aunque sea vertical HD', () => {
  const s = scoreCandidate({ title: 'Neon sci-fi corridor', url: '', width: 1080, height: 1920 }, ['beach', 'sand'], '9:16');
  assert.ok(s < MIN_RELEVANCE, String(s));
});

test('rankCandidates ordena, descarta lo que no llega y usa las rutas como texto', () => {
  const items = [
    { id: 'scifi', title: 'Neon sci-fi corridor', width: 1080, height: 1920, previewUrl: '', downloadUrl: 'https://x.test/a.mp4', proxyUrl: '' },
    { id: 'wide', title: 'Beach waves', width: 1920, height: 1080, previewUrl: '', downloadUrl: 'https://x.test/b.mp4', proxyUrl: '' },
    { id: 'slug', title: '', width: 1080, height: 1920, previewUrl: 'https://www.pexels.com/video/palm-beach-sunset-77/', downloadUrl: 'https://x.test/c.mp4', proxyUrl: '' },
    { id: 'none', title: '', width: 1080, height: 1920, previewUrl: '', downloadUrl: 'https://x.test/d.mp4', proxyUrl: '' },
  ];
  const ranked = rankCandidates(items, candidateFromMediaItem, ['beach', 'sunset'], '9:16');
  assert.deepEqual(ranked.map((r) => r.item.id), ['slug', 'none', 'wide']);
  assert.ok(!ranked.some((r) => r.item.id === 'scifi'), 'lo fuera de tema se descarta');
  assert.equal(ranked[0].item.id, 'slug');
  assert.equal(ranked.find((r) => r.item.id === 'none')?.neutral, true);
});
