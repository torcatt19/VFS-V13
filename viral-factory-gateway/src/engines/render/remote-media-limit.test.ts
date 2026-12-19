import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';

test('exportar: un clip remoto de 45 MB entra; más de 150 MB, cortado a medias o vacío da error y no deja restos', async () => {
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: 'vf_limit_tok:pro:100' }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_lim_'));
  const realFetch = globalThis.fetch;
  const MB = 1024 * 1024;
  const body = (mb: number) => new ReadableStream<Uint8Array>({ pull(c) { if (mb-- > 0) c.enqueue(new Uint8Array(MB)); else c.close(); } });
  const get = (res: () => Response, name: string) => { globalThis.fetch = (async () => res()) as typeof fetch; return (ctx.renderEngine as unknown as { resolveMediaUrlToWorkFile(u: string, d: string, p: string): Promise<string> }).resolveMediaUrlToWorkFile('https://videos.pexels.com/a.mp4', dir, name); };
  const mp4 = { 'content-type': 'video/mp4' };
  try {
    const ok = await get(() => new Response(body(45), { headers: mp4 }), 'ok');
    assert.equal(path.basename(ok), 'ok.mp4');
    assert.equal(fs.statSync(ok).size, 45 * MB);
    await assert.rejects(() => get(() => new Response(body(1), { headers: { ...mp4, 'content-length': String(151 * MB) } }), 'declarado'), /150 MB/);
    await assert.rejects(() => get(() => new Response(body(151), { headers: mp4 }), 'real'), /150 MB/);
    await assert.rejects(() => get(() => new Response(body(0), { headers: mp4 }), 'vacio'), /vacío/);
    assert.ok(!fs.existsSync(path.join(dir, 'real.mp4')));
    assert.ok(!fs.existsSync(path.join(dir, 'vacio.mp4')));
  } finally { globalThis.fetch = realFetch; await app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
