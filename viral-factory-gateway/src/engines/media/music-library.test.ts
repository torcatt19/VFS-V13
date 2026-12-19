import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MusicLibrary, buildOpenverseUrl, creditFor, instrumentalScore, licenseLabel, musicQueriesFor, selectCandidates } from './music-library.js';

const mp3 = Buffer.alloc(40_000, 7);

function fakeFetch(results: unknown[], opts: { audioStatus?: number; redirectTo?: string; failSearch?: boolean } = {}) {
  const calls: string[] = [];
  const impl = async (url: string): Promise<Response> => {
    calls.push(url);
    const u = new URL(url);
    if (u.hostname === 'api.openverse.org') {
      if (opts.failSearch) throw new Error('sin red');
      return new Response(JSON.stringify({ result_count: results.length, results }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (opts.redirectTo && !url.includes('final')) return new Response(null, { status: 302, headers: { location: opts.redirectTo } });
    return new Response(mp3, { status: opts.audioStatus ?? 200, headers: { 'content-type': 'audio/mpeg', 'content-length': String(mp3.length) } });
  };
  return { impl, calls };
}

const track = (over: Record<string, unknown> = {}) => ({
  id: 'abc-123', title: 'Sunrise', creator: 'Ana', license: 'by', license_version: '4.0', category: 'music',
  url: 'https://prod-1.storage.jamendo.com/?trackid=1&format=mp31', foreign_landing_url: 'https://www.jamendo.com/track/1',
  source: 'jamendo', duration: 120_000, filetype: 'mp3', mature: false, ...over,
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vf-music-'));

test('consulta y licencias: solo CC0/CC BY y categoría música', () => {
  const u = new URL(buildOpenverseUrl('upbeat "electronic" <x>'));
  assert.equal(u.hostname, 'api.openverse.org');
  assert.equal(u.searchParams.get('license'), 'cc0,by');
  assert.equal(u.searchParams.get('category'), 'music');
  assert.doesNotMatch(u.searchParams.get('q') || '', /["<>]/);
  assert.equal(licenseLabel('by-sa'), null);
  assert.equal(licenseLabel('by-nc'), null);
  assert.equal(licenseLabel('cc0'), 'CC0 (dominio público)');
  assert.equal(musicQueriesFor('educar').at(-1), 'piano');
  assert.deepEqual(musicQueriesFor('desconocido'), musicQueriesFor('viral'));
});

test('filtro: fuera licencias no comerciales, adultos, duraciones raras y hosts no permitidos', () => {
  const ok = selectCandidates([
    track(),
    track({ id: 'nc', license: 'by-nc' }),
    track({ id: 'm', mature: true }),
    track({ id: 'short', duration: 9_000 }),
    track({ id: 'evil', url: 'https://evil.example.com/a.mp3' }),
    track({ id: 'http', url: 'http://prod-1.storage.jamendo.com/a.mp3' }),
    track({ id: 'sfx', category: 'sound_effect' }),
  ]);
  assert.deepEqual(ok.map((r) => r.id), ['abc-123']);
  assert.match(creditFor(track()), /«Sunrise» de Ana \(CC BY 4\.0\) vía jamendo — https:\/\/www\.jamendo\.com\/track\/1/);
});

test('elige, descarga a la caché y devuelve musiclib:// con su crédito (fetch simulado)', async () => {
  const dir = tmp();
  const f = fakeFetch([track()]);
  const lib = new MusicLibrary({ enabled: true, fetchImpl: f.impl, cacheDir: dir, skipDnsCheck: true });
  const r = await lib.pick('historia');
  assert.ok(r.pick);
  assert.match(r.pick!.url, /^musiclib:\/\/abc-123\.mp3$/);
  assert.match(r.pick!.credit, /Sunrise/);
  assert.equal(fs.statSync(lib.resolveLocal(r.pick!.url)).size, mp3.length);
  assert.match(f.calls[0], /q=inspirational\+cinematic/);
  // segunda vez: sin red, usa la pista guardada
  const lib2 = new MusicLibrary({ enabled: true, fetchImpl: fakeFetch([], { failSearch: true }).impl, cacheDir: dir, skipDnsCheck: true });
  const r2 = await lib2.pick('historia');
  assert.equal(r2.pick?.url, r.pick!.url);
  assert.match(r2.note, /guardada/);
});

test('redirección a un host no permitido se rechaza; sin candidatos → null (el vídeo usa la sintética)', async () => {
  const dir = tmp();
  const bad = new MusicLibrary({ enabled: true, fetchImpl: fakeFetch([track()], { redirectTo: 'https://evil.example.com/final.mp3' }).impl, cacheDir: dir, skipDnsCheck: true });
  const r = await bad.pick('viral');
  assert.equal(r.pick, null);
  assert.match(r.note, /sintética/);
  const good = new MusicLibrary({ enabled: true, fetchImpl: fakeFetch([track()], { redirectTo: 'https://mp3d.jamendo.com/final.mp3' }).impl, cacheDir: tmp(), skipDnsCheck: true });
  assert.ok((await good.pick('viral')).pick);
  const off = new MusicLibrary({ enabled: false, cacheDir: tmp() });
  assert.equal((await off.pick('viral')).pick, null);
  assert.throws(() => good.resolveLocal('musiclib://../../etc/passwd'));
});

test('acepta los MP3 de Jamendo (mp31/mp32) y descarta la música cantada', () => {
  assert.equal(selectCandidates([track({ filetype: 'mp32' }), track({ id: 'x', filetype: 'mid' })]).length, 1);
  assert.equal(instrumentalScore({ tags: [{ name: 'instrumental' }, { name: 'vocal' }] }), 1);
  assert.equal(instrumentalScore({ title: 'Ambient Flight (Electro Vocal Mix)' }), -1);
  assert.equal(instrumentalScore({ genres: ['filmscore'] }), 1);
  assert.equal(instrumentalScore({ title: 'Stuttgart' }), 0);
});

test('si la búsqueda precisa no da nada, amplía; prefiere la instrumental y no elige la cantada', async () => {
  const queries: string[] = [];
  const impl = async (url: string): Promise<Response> => {
    const u = new URL(url);
    if (u.hostname !== 'api.openverse.org') return new Response(mp3, { headers: { 'content-type': 'audio/mpeg' } });
    queries.push(u.searchParams.get('q')!);
    const results = queries.length === 1 ? [] : [
      track({ id: 'cantada', filetype: 'mp32', url: 'https://prod-1.storage.jamendo.com/?trackid=2', tags: [{ name: 'vocal' }] }),
      track({ id: 'dudosa', filetype: 'mp32', url: 'https://prod-1.storage.jamendo.com/?trackid=3' }),
      track({ id: 'buena-1', filetype: 'mp32', url: 'https://prod-1.storage.jamendo.com/?trackid=4', tags: [{ name: 'instrumental' }] }),
    ];
    return new Response(JSON.stringify({ results }), { headers: { 'content-type': 'application/json' } });
  };
  const r = await new MusicLibrary({ enabled: true, fetchImpl: impl, cacheDir: tmp(), skipDnsCheck: true }).pick('dark_moody');
  assert.deepEqual(queries, ['dark ambient', 'ambient']);
  assert.equal(r.pick?.url, 'musiclib://buena-1.mp3');
});

test('sin red, alterna las pistas guardadas en vez de repetir siempre la primera', async () => {
  const dir = tmp();
  const index: Record<string, unknown> = {};
  for (const id of ['pista-a', 'pista-b']) {
    fs.writeFileSync(path.join(dir, id + '.mp3'), mp3);
    index[id] = { file: id + '.mp3', credit: '', title: id, creator: '', license: 'CC0', source: 'x', mood: 'viral', at: 1 };
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  const lib = new MusicLibrary({ enabled: true, fetchImpl: fakeFetch([], { failSearch: true }).impl, cacheDir: dir, skipDnsCheck: true });
  const seen = [(await lib.pick('viral')).pick!.url, (await lib.pick('viral')).pick!.url];
  assert.notEqual(seen[0], seen[1]);
});
