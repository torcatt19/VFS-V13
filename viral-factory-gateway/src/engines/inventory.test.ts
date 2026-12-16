import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGatewayConfig } from '../core/config.js';
import { KeyPoolManager } from '../core/key-pool.js';
import { buildInventory } from './inventory.js';

function setup(env: Record<string, string>) {
  const config = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: 'TokFicticio123:pro:10', ...env } as NodeJS.ProcessEnv);
  const keyPool = new KeyPoolManager(config.providerKeys as never);
  const render = { isVideoProviderReady: (p: string) => p === 'ffmpeg_local' || keyPool.hasKeys(p as never), registeredVideoProviders: () => ['ffmpeg_local', 'json2video', 'apiframe', 'replicate', 'huggingface', 'kling'] };
  return { config, keyPool, render };
}

test('Inventario: estados honestos, gasto bloqueado y nunca valores de claves', async () => {
  const secret = 'gsk_FICTICIA_NO_REAL_0123456789';
  const { config, keyPool, render } = setup({ GROQ_API_KEYS: `${secret},otra_FICTICIA_987654`, JSON2VIDEO_API_KEYS: 'j2v_FICTICIA_555', OPENAI_API_KEYS: 'sk-FICTICIA-111', KLING_API_KEYS: 'kling_FICTICIA', VF_ALLOW_PAID_VIDEO_ENGINES: '0' });
  const inv = await buildInventory({ config, keyPool: keyPool as never, render, ffmpegReady: true, persistenceMode: 'json', probeLocal: async (u) => u.includes(':3000') });
  const all = inv.groups.flatMap((g) => g.items);
  const get = (id: string) => all.find((i) => i.id === id)!;
  assert.equal(JSON.stringify(inv).includes('FICTICIA'), false, 'jamás se devuelve el valor de una clave');
  assert.equal(get('text_groq').state, 'configurado');
  assert.equal(get('text_groq').keys, 2);
  assert.equal(get('text_gemini').state, 'falta_configurar');
  assert.equal(get('video_json2video').state, 'bloqueado_gasto');
  assert.equal(get('video_ffmpeg').state, 'activo');
  assert.equal(get('text_openai').unguardedSpend, true, 'avisa de las rutas de pago sin control de gasto');
  assert.equal(get('direct_kling').state, 'bloqueado_gasto', 'adaptador directo registrado pero de pago y bloqueado');
  assert.equal(get('studio').state, 'activo');
  assert.equal(get('bridge').state, 'apagado');
  assert.equal(get('media_archive').state, 'disponible');
  assert.equal(new Set(all.map((i) => i.id)).size, all.length, 'ids únicos');
  assert.equal(inv.budget.allowPaid, false);
});
