import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Se carga como en el navegador (script clásico): el proyecto es ESM y la extensión no lo es.
const sandbox = {};
vm.runInNewContext(fs.readFileSync(new URL('../radar-core.js', import.meta.url), 'utf8'), sandbox);
const raw = sandbox.__VF_RADAR_CORE__;
// Lo que sale del otro contexto se pasa por JSON para comparar listas y objetos por su contenido.
const plain = (v) => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
const core = new Proxy(raw, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => plain(t[k](...a)) : t[k]) });
const NOW = Date.UTC(2026, 11, 26, 12);
const DAY = 86400000;

// Forma real de la respuesta de Reels de Instagram (xdt_api__v1__clips__home__connection_v2 → edges → node.media).
const igMedia = (code, user, play, extra = {}) => ({
  code, media_type: 2, product_type: 'clips', play_count: play, like_count: Math.round(play / 25), comment_count: Math.round(play / 900),
  taken_at: Math.round((NOW - 2 * DAY) / 1000), video_duration: 31.4, user: { username: user },
  caption: { text: `Hace 300 años alguien nos observaba #espacio #misterio @${user}` },
  clips_metadata: { music_info: { music_asset_info: { title: 'Interstellar Theme', display_artist: 'Hans Zimmer' } } },
  ...extra,
});
const igPayload = (...medias) => ({ data: { xdt_api__v1__clips__home__connection_v2: { edges: medias.map((media) => ({ node: { media } })) } } });

test('lee los datos reales de un reel de Instagram: vistas, me gusta, comentarios, fecha, audio, hashtags y autor', () => {
  const [m] = core.extractMedia('instagram', igPayload(igMedia('DhPYBwPPdK8', 'viralfactorystudio', 23664)));
  assert.equal(m.key, 'IG:DhPYBwPPdK8');
  assert.equal(m.url, 'https://www.instagram.com/reel/DhPYBwPPdK8/');
  assert.equal(m.author, '@viralfactorystudio');
  assert.equal(m.views, 23664);
  assert.equal(m.likes, 947);
  assert.equal(m.durationSec, 31);
  assert.equal(m.audio, 'Interstellar Theme · Hans Zimmer');
  assert.deepEqual(m.hashtags, ['#espacio', '#misterio']);
  assert.equal(m.takenAt, NOW - 2 * DAY);
});

test('lee TikTok, ignora fotos y nunca lanza con respuestas raras', () => {
  const tt = core.extractMedia('tiktok', { itemList: [{ id: '7412345678901234567', desc: 'Probé esto 30 días #reto', author: { uniqueId: 'ana' }, authorStats: { followerCount: 5000 }, stats: { playCount: 90000, diggCount: 8000, commentCount: 300, shareCount: 900, collectCount: 1200 }, music: { title: 'sonido original', authorName: 'ana' }, createTime: 1798000000, video: { duration: 22 } }] });
  assert.equal(tt[0].key, 'TT:7412345678901234567');
  assert.equal(tt[0].shares, 900);
  assert.deepEqual(core.extractMedia('instagram', igPayload({ code: 'FOTO12345', media_type: 1, like_count: 5 })), []);
  for (const bad of [null, 'x', 42, { a: { b: { c: [] } } }]) assert.deepEqual(core.extractMedia('instagram', bad), []);
});

test('puntuación justa: compara con lo normal de la cuenta, no por tamaño', () => {
  const ix = core.createIndex();
  for (const [code, v] of [['A1aaaa', 900], ['A2aaaa', 1100], ['A3aaaa', 1000], ['A4aaaa', 27000]]) core.upsert(ix, core.extractMedia('instagram', igPayload(igMedia(code, 'pequena', v)))[0], NOW);
  for (const [code, v] of [['B1bbbb', 1100000], ['B2bbbb', 1300000], ['B3bbbb', 1200000]]) core.upsert(ix, core.extractMedia('instagram', igPayload(igMedia(code, 'famosa', v)))[0], NOW);
  const small = core.scoreMedia(ix, ix.media['IG:A4aaaa'], NOW);
  const big = core.scoreMedia(ix, ix.media['IG:B3bbbb'], NOW);
  assert.ok(small.ratio >= 25, JSON.stringify(small));
  assert.ok(small.score > big.score + 30, `pequeña que explota ${small.score} vs famosa normal ${big.score}`);
  assert.match(small.basis, /cuenta/);
  assert.equal(core.topOutliers(ix, NOW)[0].id, 'IG:A4aaaa');
});

test('sin cuenta con qué comparar: la escala por tamaño sí distingue 800 de 1,2 millones', () => {
  const ix = core.createIndex();
  const s = (v) => core.scoreMedia(ix, { key: 'x' + v, views: v, author: '' }, NOW).score;
  assert.ok(s(1_200_000) - s(800) >= 30, `${s(800)} vs ${s(1_200_000)}`);
});

test('tendencias: el mismo vídeo en pantalla muchas pasadas cuenta una sola vez; pesan las que usan varias cuentas', () => {
  const ix = core.createIndex();
  const a = core.extractMedia('instagram', igPayload(igMedia('C1cccc', 'uno', 5000)))[0];
  for (let i = 0; i < 20; i++) core.upsert(ix, a, NOW + i * 5000); // 20 pasadas del Radar con el mismo reel quieto
  let t = core.trends(ix, NOW + 100000);
  assert.equal(t.hashtags.find((h) => h.label === '#espacio').count, 1);
  core.upsert(ix, { ...core.extractMedia('instagram', igPayload(igMedia('C2cccc', 'dos', 5000)))[0], hashtags: ['#espacio'] }, NOW);
  core.upsert(ix, { ...core.extractMedia('instagram', igPayload(igMedia('C3cccc', 'uno', 5000)))[0], hashtags: ['#cocina'], audio: '' }, NOW);
  t = core.trends(ix, NOW + 100000);
  assert.equal(t.hashtags[0].label, '#espacio');
  assert.equal(t.hashtags[0].authors, 2);
  assert.equal(t.audios[0].label, 'Interstellar Theme · Hans Zimmer');
});

test('lo visto hace más de 3 días ya no cuenta como tendencia', () => {
  const ix = core.createIndex();
  core.upsert(ix, core.extractMedia('instagram', igPayload(igMedia('D1dddd', 'uno', 5000)))[0], NOW - 5 * DAY);
  assert.equal(core.trends(ix, NOW).hashtags.length, 0);
});

test('las vistas solo suben y lo guardado se recupera tal cual', () => {
  const ix = core.createIndex();
  const m = core.extractMedia('instagram', igPayload(igMedia('E1eeee', 'uno', 5000)))[0];
  core.upsert(ix, m, NOW);
  core.upsert(ix, { ...m, views: 3000, caption: '' }, NOW + 1);
  assert.equal(ix.media['IG:E1eeee'].views, 5000);
  assert.match(ix.media['IG:E1eeee'].caption, /300 años/);
  const back = core.createIndex(JSON.parse(JSON.stringify(core.serialize(ix))));
  assert.equal(back.media['IG:E1eeee'].views, 5000);
});

test('ganchos: 10 tipos en español e inglés', () => {
  const cases = {
    '5 errores que te hacen perder dinero': /Lista/,
    'Deja de hacer esto con tu móvil': /Advertencia/,
    'Hace 300 años alguien comenzó a observarnos': /pasado/,
    'Imagina despertar sin recuerdos': /Imagina/,
    'Lo que nadie te cuenta sobre el café': /Secreto/,
    'El 90% de la gente lo hace mal': /cifra/,
    'Cómo ahorrar sin darte cuenta': /Tutorial/,
    'Probé dormir 4 horas durante 30 días': /Reto/,
    'Un perro duerme en el sofá': /Afirmación/,
  };
  for (const [t, re] of Object.entries(cases)) assert.match(core.hookOf(t), re, t);
});

test('cruza el enlace que se ve en pantalla con los datos de red', () => {
  assert.equal(core.keyFromUrl('https://www.instagram.com/reel/DhPYBwPPdK8/?igsh=x'), 'IG:DhPYBwPPdK8');
  assert.equal(core.keyFromUrl('https://www.instagram.com/viralfactorystudio/reel/DhPYBwPPdK8/'), 'IG:DhPYBwPPdK8');
  assert.equal(core.keyFromUrl('https://www.tiktok.com/@ana/video/7412345678901234567'), 'TT:7412345678901234567');
  assert.equal(core.keyFromUrl('https://example.com'), '');
});
