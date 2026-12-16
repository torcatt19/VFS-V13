import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MusicLibrary, buildOpenverseUrl, creditFor, licenseLabel, musicQueryFor, selectCandidates } from './music-library.js';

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
  assert.equal(musicQueryFor('educar'), 'calm ambient piano');
  assert.equal(musicQueryFor('desconocido'), musicQueryFor('viral'));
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
