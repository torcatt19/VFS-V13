import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { planExec, verifyExecPlan } from '../src/exec-policy.mjs';
import { buildRoles } from '../src/roles.mjs';
import { tmp, rm, w } from './helpers.mjs';

const roles = buildRoles();
function setup(write = true) {
  const root = tmp();
  w(root, 'package.json', JSON.stringify({ scripts: { test: 'node --test', lint: 'x', build: 'x', deploy: 'x', 'check:project': 'x' } }));
  w(root, 'src/app.js'); w(root, 'in.mp4'); w(root, 'scripts/a.ps1'); w(root, 'notas.txt'); w(root, '.env', 'S=1');
  return { root, project: { root, write, deny: [], autoApprove: [] } };
}
const plan = (S, role, exe, args, cwd = '.') => planExec({ exe, args, cwd }, { project: S.project, role: roles.get(role), can: (p) => roles.can(role, p) });
const code = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

test('node: solo opciones de la lista blanca; nada de -e/--eval/--require/--import/--inspect', () => {
  const S = setup();
  for (const bad of [['-e', 'process.exit()'], ['--eval=1'], ['-p', '1'], ['--print', '1'], ['-r', 'x'], ['--require', 'x'], ['--import', 'x'], ['--inspect'], ['--input-type=module'], ['--env-file=.env'], ['--loader', 'x'], ['-i']]) assert.equal(code(() => plan(S, 'developer', 'node', bad)), 'forbidden', bad.join(' '));
  const p = plan(S, 'developer', 'node', ['src/app.js', '--flag']);
  assert.equal(p.cls, 'node:script'); assert.equal(p.args[0], path.join(S.root, 'src', 'app.js')); assert.ok(p.approvalReason);
  assert.equal(plan(S, 'developer', 'node', ['--test']).cls, 'node:test');
  assert.equal(code(() => plan(S, 'developer', 'node', ['../fuera.js'])), 'path_invalid');
  assert.equal(code(() => plan(S, 'developer', 'node', ['.env'])), 'path_denied');
  assert.equal(code(() => plan(S, 'developer', 'node', ['src/no-existe.js'])), 'not_found');
  rm(S.root);
});

test('roles: QA solo puede node --test; arquitecto y director no ejecutan nada', () => {
  const S = setup();
  assert.equal(plan(S, 'qa', 'node', ['--test']).cls, 'node:test');
  assert.equal(code(() => plan(S, 'qa', 'node', ['src/app.js'])), 'forbidden');
  for (const r of ['architect', 'production_director']) assert.equal(code(() => plan(S, r, 'node', ['--test'])), 'forbidden', r);
  assert.equal(code(() => plan(S, 'developer', 'bash', ['-c', 'ls'])), 'forbidden'); assert.equal(code(() => plan(S, 'developer', 'cmd', ['/c', 'dir'])), 'forbidden');
  rm(S.root);
});

test('npm: scripts existentes y permitidos al rol; instalar es clase install; el resto se deniega', () => {
  const S = setup();
  const npmPlan = plan(S, 'developer', 'npm', ['run', 'test']);
  assert.equal(npmPlan.cls, 'npm:run:test');
  assert.deepEqual(npmPlan.args, ['--ignore-scripts', 'run', 'test']);
  assert.equal(npmPlan.integrity.sha256.length, 64);
  assert.doesNotThrow(() => verifyExecPlan(npmPlan));
  assert.deepEqual(plan(S, 'developer', 'npm', ['test', 'x']).args, ['--ignore-scripts', 'run', 'test', '--', 'x']);
  assert.equal(plan(S, 'qa', 'npm', ['run', 'lint']).cls, 'npm:run:lint'); assert.equal(plan(S, 'qa', 'npm', ['run', 'check:project']).cls, 'npm:run:check:project');
  assert.equal(code(() => plan(S, 'qa', 'npm', ['run', 'deploy'])), 'forbidden', 'qa no ejecuta deploy');
  assert.equal(code(() => plan(S, 'developer', 'npm', ['run', 'inexistente'])), 'not_found');
  const inst = plan(S, 'developer', 'npm', ['install', 'left-pad']);
  assert.equal(inst.kind, 'install'); assert.ok(inst.args.includes('--ignore-scripts'), 'instalación sin scripts de ciclo de vida');
  assert.equal(code(() => plan(S, 'qa', 'npm', ['install', 'x'])), 'forbidden');
  for (const bad of [['publish'], ['login'], ['config', 'set', 'a', 'b'], ['exec', 'x'], ['token', 'list'], ['install', '-g', 'x'], ['install', '--registry=http://evil'], ['run', 'test', '--prefix=/'], ['cache', 'clean']]) assert.equal(code(() => plan(S, 'developer', 'npm', bad)), 'forbidden', bad.join(' '));
  assert.equal(plan(S, 'developer', 'npm', ['ls']).approvalReason, null, 'npm ls es solo lectura');
  rm(S.root);
});

test('npm: detecta cambios en package.json y rechaza manifiestos inv?lidos', () => {
  const S = setup();
  const p = plan(S, 'developer', 'npm', ['run', 'test']);

  w(S.root, 'package.json', JSON.stringify({ scripts: { test: 'comando modificado' } }));
  assert.equal(code(() => verifyExecPlan(p)), 'conflict');

  w(S.root, 'package.json', '{ JSON inv?lido');
  assert.equal(code(() => plan(S, 'developer', 'npm', ['run', 'test'])), 'invalid_args');

  rm(S.root);
});

test('npx: descarga y ejecuta código → clase install; solo con permiso install', () => {
  const S = setup();
  const p = plan(S, 'developer', 'npx', ['cowsay', 'hola']); assert.equal(p.kind, 'install'); assert.equal(p.args[0], '--no-install');
  assert.equal(code(() => plan(S, 'developer', 'npx', ['-c', 'x'])), 'invalid_args'); assert.equal(code(() => plan(S, 'qa', 'npx', ['x'])), 'forbidden');
  rm(S.root);
});

test('ffmpeg: entradas/salidas validadas, sin protocolos ni lectura de archivos arbitrarios', () => {
  const S = setup(); const ff = (a, role = 'developer') => plan(S, role, 'ffmpeg', a);
  const ok = ff(['-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x64:rate=10', '-y', 'out/t.mp4']);
  assert.equal(ok.writes[0].rel, 'out/t.mp4'); assert.ok(ok.args.includes(path.join(S.root, 'out', 't.mp4'))); assert.deepEqual(ok.args.slice(0, 2), ['-hide_banner', '-nostdin']); assert.equal(ok.approvalReason, null);
  const frac = ff(['-i', 'in.mp4', '-r', '30000/1001', '-aspect', '16/9', 'o.mp4']); assert.deepEqual(frac.writes.map((x) => x.rel), ['o.mp4'], 'las fracciones no son rutas');
  assert.deepEqual(ff(['-i', 'in.mp4', 'o1.mp4', 'o2.mp4']).writes.map((x) => x.rel), ['o1.mp4', 'o2.mp4'], 'TODAS las salidas se validan');
  const bad = { 'URL http': ['-i', 'http://x/y.mp4', 'o.mp4'], 'file:': ['-i', 'file:/etc/passwd', 'o.mp4'], 'pipe:': ['-i', 'in.mp4', '-f', 'mp4', 'pipe:1'], 'tcp': ['-i', 'in.mp4', '-f', 'mpegts', 'tcp://1.2.3.4:5'], 'concat demuxer': ['-f', 'concat', '-i', 'notas.txt', 'o.mp4'], '-safe': ['-safe', '0', '-i', 'in.mp4', 'o.mp4'], 'protocol_whitelist': ['-protocol_whitelist', 'file', '-i', 'in.mp4', 'o.mp4'], 'movie=': ['-i', 'in.mp4', '-vf', 'movie=/etc/passwd', 'o.mp4'], 'subtitles=': ['-i', 'in.mp4', '-vf', 'subtitles=notas.txt', 'o.mp4'], 'filter_script:v (con especificador de flujo)': ['-i', 'in.mp4', '-filter_script:v', 'x', 'o.mp4'], 'filter_complex_script': ['-i', 'in.mp4', '-filter_complex_script', 'x', 'o.mp4'], 'passlogfile': ['-i', 'in.mp4', '-passlogfile', 'x', 'o.mp4'], '-progress': ['-i', 'in.mp4', '-progress', 'x', 'o.mp4'], '-/': ['-/vf', 'x', '-i', 'in.mp4', 'o.mp4'], 'nombre con "=" y extensión': ['-i', 'in.mp4', 'x=y.mp4'], 'ruta absoluta tras =': ['-i', 'in.mp4', '-metadata', 'a=/etc/passwd', 'o.mp4'], '.. tras =': ['-i', 'in.mp4', '-metadata', 'a=../../x', 'o.mp4'] };
  for (const [n, a] of Object.entries(bad)) assert.equal(code(() => ff(a)), 'forbidden', n);
  assert.equal(code(() => ff(['-i', '../in.mp4', 'o.mp4'])), 'path_invalid'); assert.equal(code(() => ff(['-i', '/etc/passwd', 'o.mp4'])), 'path_outside_project');
  assert.equal(code(() => ff(['-i', 'in.mp4', '.git/x.mp4'])), 'path_denied'); assert.equal(code(() => ff(['-i', 'in.mp4', 'out/.env_x'])), 'path_denied');
  assert.equal(code(() => ff(['-i', 'in.mp4', 'src/o.mp4'], 'qa')), 'forbidden', 'qa solo escribe en sus rutas');
  const RO = setup(false); assert.equal(code(() => plan(RO, 'developer', 'ffmpeg', ['-i', 'in.mp4', 'o.mp4'])), 'forbidden', 'proyecto sin escritura'); rm(RO.root);
  rm(S.root);
});

test('ffprobe: solo lectura de archivos del proyecto', () => {
  const S = setup();
  const p = plan(S, 'qa', 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', 'in.mp4']);
  assert.equal(p.writes.length, 0); assert.ok(p.args.includes(path.join(S.root, 'in.mp4'))); assert.ok(p.args.includes('format=duration'));
  assert.equal(code(() => plan(S, 'qa', 'ffprobe', ['/etc/passwd'])), 'path_outside_project'); assert.equal(code(() => plan(S, 'qa', 'ffprobe', ['http://x/a.mp4'])), 'forbidden');
  rm(S.root);
});

test('powershell: solo -File de un .ps1 del proyecto; sin -Command ni cambios de política', () => {
  const S = setup();
  const p = plan(S, 'integrator', 'powershell', ['-File', 'scripts/a.ps1', 'arg1']);
  assert.deepEqual(p.args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned']); assert.equal(p.args[4], '-File'); assert.equal(p.args[5], path.join(S.root, 'scripts', 'a.ps1')); assert.ok(p.approvalReason);
  for (const bad of [['-Command', 'ls'], ['-EncodedCommand', 'AAA'], ['-File', 'notas.txt'], ['-NoProfile', '-File', 'scripts/a.ps1'], ['-File', 'scripts/a.ps1', '-Command', 'x'], ['-File', 'scripts/a.ps1', '-ExecutionPolicy', 'Bypass']]) assert.equal(code(() => plan(S, 'integrator', 'powershell', bad)), 'forbidden', bad.join(' '));
  assert.equal(code(() => plan(S, 'developer', 'powershell', ['-File', 'scripts/a.ps1'])), 'forbidden');
  rm(S.root);
});

test('validación de args y cwd', () => {
  const S = setup();
  assert.equal(code(() => plan(S, 'developer', 'node', 'x')), 'invalid_args'); assert.equal(code(() => plan(S, 'developer', 'node', ['a\0b'])), 'invalid_args');
  assert.equal(code(() => plan(S, 'developer', 'node', ['--test'], '../fuera')), 'path_invalid'); assert.equal(code(() => plan(S, 'developer', 'node', ['--test'], 'notas.txt')), 'invalid_args');
  assert.equal(plan(S, 'developer', 'node', ['--test'], 'src').cwdAbs, path.join(S.root, 'src'));
  rm(S.root);
});
