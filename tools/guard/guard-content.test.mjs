import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { textHasSecret, fileHasSecret, publicFileFor, findFilesWithSecrets } from './secret-content.mjs';
import { createSecretGuardMiddleware } from './secret-guard.mjs';
import { secretGuardBuildPlugin } from './vite-plugin.mjs';

// Claves FALSAS construidas en tiempo de ejecución (no hay ninguna real en este archivo).
const fakeGroq = 'gsk' + '_' + 'A'.repeat(40);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vfgc-'));
const mk = (root, rel, content) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); return f; };

test('detecta claves incrustadas y no da falsos positivos con texto normal', () => {
  assert.equal(textHasSecret(`const k = "${fakeGroq}";`), true);
  assert.equal(textHasSecret('const sk = "sk-short"; // gsk_ corto'), false);
  assert.equal(textHasSecret('function ask_user() { return "hf_" }'), false);
});

test('middleware: 404 a un archivo de public/ con clave aunque su nombre sea inocente; deja pasar el resto', () => {
  const root = tmp();
  const pub = path.join(root, 'public');
  mk(pub, 'assets/aistudio/script.user.js', `// userscript\nconst key="${fakeGroq}";`);
  mk(pub, 'assets/ok.js', 'console.log(1)');
  const mw = createSecretGuardMiddleware({ publicDir: pub });
  const call = (url) => { const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end() { this.ended = true; } }; let passed = false; mw({ url }, res, () => { passed = true; }); return passed ? 'pasa' : res.statusCode; };
  assert.equal(call('/assets/aistudio/script.user.js'), 404);
  assert.equal(call('/assets/aistudio/script.user.js?v=2'), 404);
  assert.equal(call('/assets/%61istudio/script.user.js'), 404);
  assert.equal(call('/assets/ok.js'), 'pasa');
  assert.equal(call('/../package.json'), 'pasa', 'fuera de public/: lo decide Vite, no este control');
  assert.ok(String(publicFileFor(pub, '/../../etc/passwd')).startsWith(pub + path.sep), 'los .. no salen de public/');
  assert.deepEqual(findFilesWithSecrets(pub), ['assets/aistudio/script.user.js']);
  assert.equal(fileHasSecret(path.join(pub, 'assets/ok.js')), false);
});

test('build: quita de dist/ las copias de public/ que llevan claves; el original queda intacto', () => {
  const root = tmp();
  mk(root, 'package.json', '{}');
  const orig = mk(root, 'public/assets/s.user.js', `x="${fakeGroq}"`);
  mk(root, 'dist/assets/s.user.js', `x="${fakeGroq}"`);
  mk(root, 'dist/index.html', '<html></html>');
  const warns = [];
  secretGuardBuildPlugin({ root, log: { warn: (m) => warns.push(m) } }).closeBundle();
  assert.equal(fs.existsSync(path.join(root, 'dist/assets/s.user.js')), false);
  assert.equal(fs.existsSync(orig), true);
  assert.equal(fs.existsSync(path.join(root, 'dist/index.html')), true);
  assert.match(warns.join('\n'), /clave incrustada/);
  assert.doesNotMatch(warns.join('\n'), /AAAAAAAAAAAA/, 'nunca imprime la clave');
});
