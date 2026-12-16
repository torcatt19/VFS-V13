import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkPathString, resolveInProject, isInside, forbiddenGrantReason } from '../src/pathguard.mjs';
import { tmp, rm, w } from './helpers.mjs';

const bad = (s) => { try { checkPathString(s); return null; } catch (e) { return e.code; } };

test('rutas inválidas de Windows se rechazan (UNC, dispositivos, ADS, reservados, 8.3, .., comodines, control)', () => {
  const casos = ['\\\\servidor\\share\\x', '//servidor/x', '\\\\?\\C:\\x', '\\\\.\\PhysicalDrive0', 'a.txt:secreto', 'C:archivo', 'a/../b', '..\\x', 'CON', 'nul.txt', 'COM1', 'lpt9.log', 'aux/x.js', 'PROGRA~1/x', 'carpeta./x', 'carpeta /x', 'a*b', 'a?b', 'a|b', 'a<b', 'a"b', 'a\u0000b', 'a\nb', '', 'x'.repeat(1100)];
  for (const c of casos) assert.equal(bad(c), 'path_invalid', JSON.stringify(c).slice(0, 40));
  assert.equal(bad(undefined), 'path_invalid'); assert.equal(bad(42), 'path_invalid');
});

test('rutas válidas se aceptan (relativas, con espacios y acentos, con unidad absoluta bien formada)', () => {
  for (const ok of ['src/app.ts', 'src\\studio\\validators.test.ts', 'Nueva carpeta (3)/Viral Studio Factory/a.txt', 'documentación/ñandú.md', 'C:\\Proyectos\\VSF\\a.txt', './x/./y', '.env.example', 'console.log.txt']) assert.equal(bad(ok), null, ok);
});

test('contención: dentro del proyecto sí; fuera, "..", absolutas ajenas y prefijos parecidos no', () => {
  const base = tmp(); const root = path.join(base, 'proy'); fs.mkdirSync(root); fs.mkdirSync(path.join(base, 'proy-otro')); w(root, 'src/a.txt'); w(base, 'secreto-fuera.txt', 'x');
  const P = { root: fs.realpathSync.native(root) };
  assert.equal(resolveInProject(P, 'src/a.txt').rel, 'src/a.txt');
  assert.equal(resolveInProject(P, path.join(P.root, 'src', 'a.txt')).rel, 'src/a.txt', 'absoluta dentro');
  assert.equal(resolveInProject(P, 'nuevo/archivo.txt', { mode: 'write' }).rel, 'nuevo/archivo.txt', 'ruta inexistente dentro');
  for (const fuera of ['../secreto-fuera.txt', path.join(base, 'secreto-fuera.txt'), path.join(base, 'proy-otro', 'x'), '/etc/passwd']) {
    let c = null; try { resolveInProject(P, fuera); } catch (e) { c = e.code; }
    assert.ok(['path_outside_project', 'path_invalid'].includes(c), `${fuera} -> ${c}`);
  }
  assert.equal(isInside('/a/proy', '/a/proy-otro'), false); assert.equal(isInside('/a/proy', '/a/proy/x'), true); assert.equal(isInside('/a/proy', '/a/proy'), true);
  rm(base);
});

test('semántica Windows: contención insensible a mayúsculas y unidades distintas', () => {
  const win = path.win32;
  assert.equal(isInside('C:\\Proy\\VSF', 'c:\\proy\\vsf\\src\\a.ts', win), true);
  assert.equal(isInside('C:\\Proy\\VSF', 'C:\\Proy\\VSF-otro', win), false);
  assert.equal(isInside('C:\\Proy\\VSF', 'D:\\Proy\\VSF\\a', win), false);
  assert.equal(isInside('C:\\Proy\\VSF', 'C:\\Proy\\VSF\\..\\Otro', win), false);
});

test('credenciales y metadatos protegidos: .env*, claves, .git, carpetas privadas, node_modules (escritura)', () => {
  const root = tmp(); const P = { root, deny: ['privado/**'] };
  for (const f of ['.env', '.env.local', 'viral-factory-gateway/.env', 'public/assets/.env_34a39447', 'certs/server.pem', 'x/id_rsa', '.npmrc', 'secrets/a.txt', '.ssh/config', '.aws/credentials', 'viral-factory-gateway/data/gateway-state.json', 'viral-factory-bridge/data/bridge.secret', '.aistudio/log.txt', '.git/config', 'privado/nota.md']) {
    let c = null; try { resolveInProject(P, f); } catch (e) { c = e.code; }
    assert.equal(c, 'path_denied', f);
  }
  assert.equal(resolveInProject(P, '.env.example').rel, '.env.example', 'las plantillas sí se pueden leer');
  let c = null; try { resolveInProject(P, 'node_modules/x/index.js', { mode: 'write' }); } catch (e) { c = e.code; } assert.equal(c, 'path_denied');
  assert.equal(resolveInProject(P, 'node_modules/x/index.js').rel, 'node_modules/x/index.js', 'node_modules se puede leer');
  assert.equal(resolveInProject(P, '.git/config', { allowGit: true }).rel, '.git/config');
  rm(root);
});

test('enlaces simbólicos/junctions que escapan del proyecto o apuntan a protegidos se bloquean', (t) => {
  const base = tmp(); const root = path.join(base, 'p'); fs.mkdirSync(root); w(base, 'fuera/dato.txt', 'x'); w(root, '.env', 'S=1');
  try { fs.symlinkSync(path.join(base, 'fuera'), path.join(root, 'salida'), 'dir'); fs.symlinkSync(path.join(root, '.env'), path.join(root, 'alias.txt')); } catch { t.skip('sin permisos de symlink'); rm(base); return; }
  const P = { root: fs.realpathSync.native(root) };
  const code = (f, o) => { try { resolveInProject(P, f, o); return null; } catch (e) { return e.code; } };
  assert.equal(code('salida/dato.txt'), 'path_outside_project');
  assert.equal(code('salida/nuevo.txt', { mode: 'write' }), 'path_outside_project', 'escritura vía enlace a una carpeta externa');
  assert.equal(code('alias.txt'), 'path_denied', 'un alias a .env sigue siendo credencial');
  rm(base);
});

test('raíces que no se pueden autorizar (Windows y POSIX)', () => {
  const W = { platform: 'win32', home: 'C:\\Users\\LIDER2' }; const X = { platform: 'posix', home: '/home/u' };
  for (const p of ['C:\\', 'C:\\Windows\\System32', 'C:\\Program Files\\x', 'C:\\Program Files (x86)\\x', 'C:\\ProgramData\\x', 'C:\\Users', 'C:\\Users\\LIDER2', 'C:\\Users\\LIDER2\\Desktop', 'C:\\Users\\LIDER2\\Documents', 'C:\\Users\\LIDER2\\AppData\\Roaming\\x', 'C:\\Users\\LIDER2\\.ssh', 'relativa']) assert.ok(forbiddenGrantReason(p, W), p);
  for (const p of ['/', '/etc', '/usr/lib', '/var/x', '/root', '/home', '/home/u', '/home/u/.aws']) assert.ok(forbiddenGrantReason(p, X), p);
  for (const p of ['C:\\Users\\LIDER2\\Desktop\\Nueva carpeta (3)\\Viral Studio Factory', 'D:\\Proyectos\\VSF', 'c:\\users\\lider2\\desktop\\proyecto']) assert.equal(forbiddenGrantReason(p, W), null, p);
  assert.equal(forbiddenGrantReason('/home/u/proyectos/vsf', X), null);
});
