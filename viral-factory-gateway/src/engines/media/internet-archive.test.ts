import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArchiveSearchUrl, commercialLicenseLabel, pickArchiveMp4, archiveDownloadUrl } from './internet-archive.js';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';

test('licencias: solo dominio público / CC0 / CC BY / CC BY-SA (uso comercial)', () => {
  assert.equal(commercialLicenseLabel('http://creativecommons.org/publicdomain/zero/1.0/'), 'CC0 (dominio público)');
  assert.equal(commercialLicenseLabel('https://creativecommons.org/publicdomain/mark/1.0/'), 'Dominio público');
  assert.equal(commercialLicenseLabel('http://creativecommons.org/licenses/by/4.0/'), 'CC BY (atribución)');
  assert.equal(commercialLicenseLabel('http://creativecommons.org/licenses/by-sa/3.0/'), 'CC BY-SA (atribución, compartir igual)');
  assert.equal(commercialLicenseLabel('http://creativecommons.org/licenses/by-nc/3.0/'), null);
  assert.equal(commercialLicenseLabel('http://creativecommons.org/licenses/by-nd/4.0/'), null);
  assert.equal(commercialLicenseLabel(''), null);
});

test('búsqueda y archivos: URL bien formada, MP4 elegido y descarga segura', () => {
  const u = new URL(buildArchiveSearchUrl('ocean "waves" (sunset)'));
  assert.equal(u.hostname, 'archive.org');
  assert.match(u.searchParams.get('q') || '', /mediatype:\(movies\)/);
  assert.doesNotMatch(u.searchParams.get('q') || '', /"/);
  const f = pickArchiveMp4([{ name: 'a.ogv', size: '10' }, { name: 'b_512kb.mp4', size: '1000', height: '240' }, { name: 'c.mp4', size: '5000', height: '720' }]);
  assert.equal(f?.name, 'c.mp4');
  assert.equal(pickArchiveMp4([{ name: 'x.mp4', size: String(500 * 1024 * 1024) }]), null);
  assert.equal(archiveDownloadUrl('mi item', 'dir/vídeo 1.mp4'), 'https://archive.org/download/mi%20item/dir/v%C3%ADdeo%201.mp4');
});

test('buscador de medios: Internet Archive entra como vídeo real con su licencia (fetch simulado)', async () => {
  const cfg = loadGatewayConfig({ NODE_ENV: 'test', PORT: '8787', LICENSE_TOKENS: 'vf_ia_tok:pro:100' });
  const { app } = await buildGatewayApp(cfg);
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://archive.org/advancedsearch.php')) return new Response(JSON.stringify({ response: { docs: [
      { identifier: 'ocean_pd', title: 'Ocean waves', licenseurl: 'http://creativecommons.org/publicdomain/zero/1.0/', creator: 'Autor A' },
      { identifier: 'ocean_nc', title: 'Ocean NC', licenseurl: 'http://creativecommons.org/licenses/by-nc/3.0/' } ] } }), { headers: { 'content-type': 'application/json' } });
    if (url.startsWith('https://archive.org/metadata/ocean_pd')) return new Response(JSON.stringify({ files: [{ name: 'ocean.mp4', size: '2000000', height: '1080', width: '1920', length: '12.5' }] }), { headers: { 'content-type': 'application/json' } });
    if (url.startsWith('https://archive.org/metadata/')) throw new Error('no debería pedir metadatos de un ítem NC');
    return new Response(JSON.stringify({}), { status: 404 });
  }) as typeof fetch;
  try {
    const r = await app.inject({ method: 'GET', url: '/v1/media/search?q=ocean&type=video&sources=archive', headers: { authorization: 'Bearer vf_ia_tok' } });
    const items = (r.json().items || r.json().data?.items || []) as Array<{ source: string; license: string; downloadUrl: string }>;
    const ia = items.filter((i) => i.source === 'internet_archive');
    assert.equal(ia.length, 1, JSON.stringify(r.json()).slice(0, 300));
    assert.equal(ia[0].license, 'CC0 (dominio público)');
    assert.equal(ia[0].downloadUrl, 'https://archive.org/download/ocean_pd/ocean.mp4');
  } finally { globalThis.fetch = real; await app.close(); }
});
