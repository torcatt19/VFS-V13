import test from 'node:test';
import assert from 'node:assert/strict';
import { directorFinish, produceAutoM4, startStudioExportJob } from './gatewayClient.ts';
import type { StudioProject } from './types.ts';

const store = new Map<string, string>();
const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { localStorage }) });

test('Modo director: acabado para redes solo en vertical y con la casilla compartida activa', () => {
  store.clear();
  assert.deepEqual(directorFinish({ aspect: '9:16' }), { finishPreset: 'social_pro' });
  assert.deepEqual(directorFinish({ aspect: '16:9' }), {});
  store.set('vf_create_script_prefs', JSON.stringify({ socialFinish: false }));
  assert.deepEqual(directorFinish({ aspect: '9:16' }), {});
  store.clear();
});

test('Modo director: las dos formas de producir lo envían al Gateway', async () => {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: { body?: string }) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify({ ok: true, job: { id: 'j', status: 'queued' }, concept: {}, voice: {}, scenes: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const project = { id: 'p', title: 'Café', aspect: '9:16', subtitleStyle: 'hormozi', scenes: [], audio: {}, watermark: {} } as unknown as StudioProject;
  try {
    const cfg = { baseUrl: 'http://127.0.0.1:1', token: 't' };
    await startStudioExportJob(cfg, project, 'ffmpeg_local' as never);
    await produceAutoM4(cfg, project);
    await startStudioExportJob(cfg, { ...project, aspect: '16:9' }, 'ffmpeg_local' as never);
  } finally { globalThis.fetch = realFetch; }
  const byPath = sent.filter((x) => /\/v1\/render\//.test(x.url)).map((x) => [new URL(x.url).pathname, x.body.finishPreset]);
  assert.deepEqual(byPath, [['/v1/render/export', 'social_pro'], ['/v1/render/produce-auto', 'social_pro'], ['/v1/render/export', undefined]]);
});
