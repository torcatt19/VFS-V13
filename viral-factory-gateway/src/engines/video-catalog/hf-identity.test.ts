// Los Spaces de Hugging Face dan mucho más cupo a una cuenta identificada: la petición nunca debe salir anónima teniendo clave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGatewayConfig } from '../../core/config.js';
import { KeyPoolManager } from '../../core/key-pool.js';
import { registerCatalogVideoAdapters } from './registry.js';

test('vídeo en Hugging Face: se identifica con la clave aunque esté en descanso por un fallo de otro servicio', () => {
  const config = loadGatewayConfig({ NODE_ENV: 'development', HUGGINGFACE_API_KEYS: 'hf_clave_de_prueba' } as NodeJS.ProcessEnv);
  const pool = new KeyPoolManager(config.providerKeys);
  const adapters: Array<{ getToken?: () => string | undefined; constructor: { name: string } }> = [];
  registerCatalogVideoAdapters({ registerVideoAdapter: (a: never) => { adapters.push(a); }, getVideoAdapter: () => undefined } as never, config, pool);
  const hf = adapters.find((a) => a.constructor.name === 'HfSpaceVideoAdapter');
  assert.ok(hf, 'el adaptador se registra');
  assert.equal(hf.getToken?.(), 'hf_clave_de_prueba');
  for (let i = 0; i < 6; i++) pool.recordFailure('huggingface', 0, 429);
  assert.equal(pool.acquire('huggingface'), null, 'para el resto, la clave descansa como siempre');
  assert.equal(hf.getToken?.(), 'hf_clave_de_prueba', 'pero el vídeo sigue identificado');
});

test('sin clave configurada, la petición sigue siendo anónima', () => {
  const pool = new KeyPoolManager(loadGatewayConfig({ NODE_ENV: 'development' } as NodeJS.ProcessEnv).providerKeys);
  assert.equal(pool.identity('huggingface'), undefined);
});
