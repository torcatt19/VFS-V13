// Pruebas del validador de entorno (solo lectura). Se ejecuta con: node --test tools/maintenance/windows-validate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envDefined, probePort, validate } from './windows-validate.mjs';

// Valores FALSOS de prueba.
const FAKE_SECRET = 'valor-falso-que-no-debe-aparecer-9f3a';

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vfs-wv-'));
  fs.mkdirSync(path.join(root, 'viral-factory-gateway'), { recursive: true });
  fs.writeFileSync(path.join(root, 'viral-factory-gateway', '.env'), `LICENSE_TOKENS=${FAKE_SECRET}\nDATABASE_URL=\n# ADMIN_API_KEY=${FAKE_SECRET}\nFFMPEG_BIN="C:\\ruta\\ffmpeg.exe"\n`);
  return root;
}

test('envDefined: dice si/no y NUNCA devuelve valores', () => {
  const root = tmpRoot();
  const r = envDefined(path.join(root, 'viral-factory-gateway', '.env'));
  assert.equal(r.archivo, true);
  assert.deepEqual(r.variables, { DATABASE_URL: false, LICENSE_TOKENS: true, FFMPEG_BIN: true, ADMIN_API_KEY: false });
  assert.ok(!JSON.stringify(r).includes(FAKE_SECRET));
});

test('envDefined: sin archivo no falla', () => {
  assert.equal(envDefined(path.join(os.tmpdir(), 'no-existe-xyz', '.env')).archivo, false);
});

test('validate: no escribe nada, no filtra valores del .env y señala lo que falta', async () => {
  const root = tmpRoot();
  const antes = fs.readdirSync(root, { recursive: true }).sort().join('|');
  const rep = await validate({ root });
  const despues = fs.readdirSync(root, { recursive: true }).sort().join('|');
  assert.equal(despues, antes, 'no debe crear ni borrar archivos');
  assert.ok(!JSON.stringify(rep).includes(FAKE_SECRET), 'el informe no contiene valores del .env');
  assert.ok(rep.bloqueantes.includes('deps_gateway_pg'), 'sin node_modules\\pg debe marcarse como bloqueante');
  assert.equal(rep.ok, false);
  assert.ok(Array.isArray(rep.gpu));
});

test('probePort: un puerto abierto se reporta en_uso y uno cerrado libre', async () => {
  const net = await import('node:net');
  const srv = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  try {
    assert.equal(await probePort(srv.address().port), 'en_uso');
  } finally {
    await new Promise((r) => srv.close(r));
  }
  assert.equal(await probePort(1), 'libre');
});
