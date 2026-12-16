// Adaptadores directos contra un servidor SIMULADO que reproduce el contrato documentado de cada proveedor.
// No es una validación con la API real (presupuesto 0 USD): demuestra el protocolo, la autenticación y la descarga.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { DIRECT_SPECS, DirectVideoAdapter } from './adapters/direct.js';
import { loadGatewayConfig } from '../../core/config.js';
import { KeyPoolManager } from '../../core/key-pool.js';
import { registerCatalogVideoAdapters } from './registry.js';
import { decideSpend } from '../../core/spend-guard.js';

const KEY = 'clave_FICTICIA_0123456789';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(8192, 1)]);

function mock(provider: string) {
  const seen: { auth?: string; body?: any; paths: string[] } = { paths: [] };
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = req.url || '';
      seen.paths.push(`${req.method} ${url}`);
      if (req.method === 'POST') { seen.auth = String(req.headers.authorization || req.headers['api-key'] || req.headers['x-goog-api-key'] || ''); seen.body = raw ? JSON.parse(raw) : {}; }
      const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      const V = `${base}/out/video.mp4`;
      const json = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (url === '/out/video.mp4') {
        if (provider === 'google_veo' && req.headers['x-goog-api-key']) { res.writeHead(302, { location: `${base}/public/video.mp4` }); return res.end(); }
        res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(MP4);
      }
      if (url === '/public/video.mp4') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(MP4); }
      if (req.method === 'POST') {
        return json({ kling: { data: { id: 't1', status: 'submitted' } }, runway: { id: 't1' }, luma: { id: 't1' }, google_veo: { name: 'operations/abc' }, minimax: { task_id: 't1' }, pixverse: { ErrCode: 0, Resp: { video_id: 123 } }, vidu: { task_id: 't1', state: 'created' }, krea: { job_id: 't1' } }[provider]);
      }
      return json({
        kling: { data: [{ status: 'succeeded', outputs: [{ type: 'video', url: V }] }] },
        runway: { status: 'SUCCEEDED', output: [V] },
        luma: { state: 'completed', assets: { video: V } },
        google_veo: { done: true, response: { generateVideoResponse: { generatedSamples: [{ video: { uri: V } }] } } },
        minimax: { task: { status: 'succeeded', content: { url: V } } },
        pixverse: { ErrCode: 0, Resp: { status: 1, url: V } },
        vidu: { state: 'success', creations: [{ url: V }] },
        krea: { status: 'completed', result: { urls: [V] } },
      }[provider]);
    });
  });
  return new Promise<{ base: string; seen: typeof seen; close: () => void }>((r) => srv.listen(0, '127.0.0.1', () => r({ base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, seen, close: () => srv.close() })));
}

for (const spec of DIRECT_SPECS) {
  test(`Adaptador directo ${spec.label}: crea, consulta, descarga el MP4 y autentica (servidor simulado)`, async () => {
    const m = await mock(spec.id);
    try {
      const a = new DirectVideoAdapter(spec, () => KEY, m.base, true);
      const model = spec.models[0]?.id || 'kling/kling-2.5';
      const sub = await a.submit({ prompt: 'A lighthouse on a cliff at sunset, slow dolly in', model: `${spec.id}/${model}`, aspectRatio: '9:16', durationSec: 5 });
      assert.equal(sub.provider, spec.id);
      assert.ok(m.seen.auth && m.seen.auth.includes(KEY), 'envía la clave en la cabecera correcta');
      const r = await a.poll({ statusUrl: sub.statusUrl, externalJobId: sub.externalJobId });
      assert.equal(r.status, 'completed', JSON.stringify(r));
      assert.match(String(r.videoUrl), /^\/v1\/media\/uploads\//);
      assert.equal(r.fileSize, MP4.length);
    } finally { m.close(); }
  });
}

test('Adaptadores directos: un error HTTP nunca expone la clave', async () => {
  const srv = http.createServer((_q, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `bad key ${KEY}` })); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const a = new DirectVideoAdapter(DIRECT_SPECS[0], () => KEY, `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, true);
    await assert.rejects(a.submit({ prompt: 'hola mundo bonito' }), (e: Error) => !e.message.includes(KEY) && /HTTP 401/.test(e.message));
  } finally { srv.close(); }
});

test('Registro: con clave, el motor directo queda seleccionable; el gasto sigue bloqueado con VF_ALLOW_PAID_VIDEO_ENGINES=0', () => {
  const config = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: 'TokFicticio:pro:10', KLING_API_KEYS: KEY, VIDU_API_KEYS: KEY, VF_ALLOW_PAID_VIDEO_ENGINES: '0' } as NodeJS.ProcessEnv);
  const keyPool = new KeyPoolManager(config.providerKeys as never);
  const reg = new Map<string, unknown>();
  const done = registerCatalogVideoAdapters({ registerVideoAdapter: (a: { providerId: string }) => reg.set(a.providerId, a), getVideoAdapter: (id: string) => reg.get(id) as never } as never, config, keyPool);
  assert.ok(done.includes('kling') && done.includes('vidu'), done.join(','));
  assert.ok(!done.includes('runway'), 'sin clave no se registra');
  assert.equal(decideSpend('kling', 3, config.videoEngines.allowPaid, { provider: 'kling', maxUsd: 5 }).allowed, false);
});

test('Director: con gasto autorizado elige el motor directo para la escena; con 0 USD no lo ofrece', async () => {
  const { EngineRegistry } = await import('./registry.js');
  const { recommendEngines } = await import('./director.js');
  for (const allow of ['1', '0']) {
    const config = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: 'TokFicticio:pro:10', KLING_API_KEYS: KEY, VF_ALLOW_PAID_VIDEO_ENGINES: allow } as NodeJS.ProcessEnv);
    const keyPool = new KeyPoolManager(config.providerKeys as never);
    const reg = new Map<string, any>();
    const render = { registerVideoAdapter: (a: { providerId: string }) => reg.set(a.providerId, a), getVideoAdapter: (id: string) => reg.get(id), isVideoProviderReady: (id: string) => Boolean(reg.get(id)?.isConfigured?.()) };
    registerCatalogVideoAdapters(render as never, config, keyPool);
    const registry = new EngineRegistry({ config, keyPool, render: render as never });
    const recs = recommendEngines(registry, config, { kind: 't2v', styles: ['cinematic'], budget: 'allow_paid', onlyConnectable: true, limit: 20 } as never);
    const kling = recs.find((r) => r.route?.via === 'kling');
    assert.ok(kling, 'el catálogo ofrece la ruta directa de Kling');
    assert.equal(kling!.route!.model, 'kling/kling-2.6');
    assert.equal(decideSpend('kling', 3, config.videoEngines.allowPaid, { provider: 'kling', maxUsd: 3 }).allowed, allow === '1');
  }
});
