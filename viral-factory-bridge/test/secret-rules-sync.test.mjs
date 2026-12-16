import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as local from '../src/secret-rules.mjs';

const guard = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools', 'guard', 'secret-rules.mjs');

test('la copia de secret-rules del puente decide igual que tools/guard', { skip: !fs.existsSync(guard) && 'tools/guard no está junto al puente' }, async () => {
  // En Windows una ruta absoluta (C:\...) no es un especificador ESM válido: hay que importarla como URL file://.
  const ref = await import(pathToFileURL(guard).href);
  const nombres = ['.env', '.env.local', '.env.example', '.env_34a39447', 'a.pem', 'b.key', 'c.secret', 'bridge.secret', 'bridge.config.json', 'tokens.json', 'id_rsa', '.npmrc', 'gateway-state.json', 'README.md', 'notas.secretaria.txt', 'package.json', 'credentials.json'];
  for (const n of nombres) for (const fn of ['isCredentialFileName', 'isSecretFileName', 'isSafeExampleName', 'isCredentialDirName']) assert.equal(local[fn](n), ref[fn](n), `${fn}(${n})`);
  const rutas = ['viral-factory-gateway/data/x.json', 'viral-factory-bridge/data/audit.jsonl', 'src/a.ts', '.aistudio/x', 'a/_respaldos/b', 'public/.env_x'];
  for (const r of rutas) assert.equal(local.isPublishBlockedPath(r), ref.isPublishBlockedPath(r), r);
  assert.deepEqual([...local.CREDENTIAL_DIR_NAMES], [...ref.CREDENTIAL_DIR_NAMES]);
});
