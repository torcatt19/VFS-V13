import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeEnv, thrown, w } from './helpers.mjs';
import { resolveExecutable } from '../src/executables.mjs';

const code = async (fn) => (await thrown(fn))?.code ?? null;
const have = (n) => { try { resolveExecutable(n); return true; } catch { return false; } };
const AUTO = ['node:script', 'node:test', 'npm:run:*', 'ffmpeg', 'ffprobe'];
const env = (opts = {}) => makeEnv({ projectOpts: { autoApprove: AUTO }, ...opts });
const until = async (fn, ms = 5000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout esperando condición'); await new Promise((r) => setTimeout(r, 50)); } };

test('ejecutar código del proyecto pide aprobación por defecto; con aprobación se ejecuta una vez', async () => {
  const E = makeEnv(); w(E.alpha, 'src/hola.js', 'console.log("hola desde el puente")'); const dev = E.as('developer');
  const e = await thrown(() => dev.call('proc.run', { exe: 'node', args: ['src/hola.js'] })); assert.equal(e.code, 'approval_required'); assert.match(e.details.reason, /script Node/);
  E.bridge.decideApproval('owner', e.details.approvalId, { decision: 'approve' });
  const r = await dev.call('proc.run', { exe: 'node', args: ['src/hola.js'] }, { approvalId: e.details.approvalId });
  assert.equal(r.status, 'ok'); assert.equal(r.exitCode, 0); assert.match(r.stdout, /hola desde el puente/);
  assert.equal(await code(() => dev.call('proc.run', { exe: 'node', args: ['src/hola.js'] }, { approvalId: e.details.approvalId })), 'forbidden', 'la aprobación no se reutiliza');
  E.cleanup();
});

test('el propietario puede autorizar clases de ejecución por proyecto; instalar NUNCA se autoriza así', async () => {
  const E = env(); w(E.alpha, 'src/hola.js', 'console.log("ok")'); const dev = E.as('developer');
  assert.equal((await dev.call('proc.run', { exe: 'node', args: ['src/hola.js'] })).status, 'ok');
  E.bridge.updateProject('owner', 'alpha', { autoApprove: [...AUTO, 'npm:install', 'npx'] });
  assert.equal(await code(() => dev.call('proc.run', { exe: 'npm', args: ['install', 'left-pad'] })), 'approval_required', 'instalación siempre pide aprobación');
  assert.equal(await code(() => dev.call('proc.run', { exe: 'npx', args: ['cowsay'] })), 'approval_required');
  assert.equal(await code(() => E.as('architect').call('proc.run', { exe: 'npm', args: ['install', 'x'] })), 'forbidden');
  assert.equal(await code(() => E.as('qa').call('proc.run', { exe: 'npm', args: ['install', 'x'] })), 'forbidden');
  E.cleanup();
});

test('proyecto sin escritura autorizada: no se ejecutan scripts (solo lectura)', async () => {
  const E = env({ writeAlpha: false }); w(E.alpha, 'src/hola.js', 'console.log(1)');
  assert.equal(await code(() => E.as('developer').call('proc.run', { exe: 'node', args: ['src/hola.js'] })), 'forbidden');
  E.cleanup();
});

test('el proceso hijo NO hereda claves/tokens del entorno del puente', async () => {
  const E = env(); w(E.alpha, 'src/env.js', 'console.log(JSON.stringify(Object.keys(process.env)))');
  process.env.MI_API_KEY_DE_PRUEBA = 'valor-secreto-de-prueba-123'; process.env.OTRA_VARIABLE_CUALQUIERA = '1';
  try {
    const r = await E.as('developer').call('proc.run', { exe: 'node', args: ['src/env.js'] }); const keys = JSON.parse(r.stdout);
    assert.ok(!keys.includes('MI_API_KEY_DE_PRUEBA') && !keys.includes('OTRA_VARIABLE_CUALQUIERA')); assert.ok(keys.includes('PATH'));
  } finally { delete process.env.MI_API_KEY_DE_PRUEBA; delete process.env.OTRA_VARIABLE_CUALQUIERA; E.cleanup(); }
});

test('tiempo límite: el proceso se mata y se informa; el puente sigue operativo', async () => {
  const E = env(); w(E.alpha, 'src/cuelga.js', 'setInterval(() => {}, 1000)'); w(E.alpha, 'src/ok.js', 'console.log(1)'); const dev = E.as('developer');
  const t0 = Date.now(); const r = await dev.call('proc.run', { exe: 'node', args: ['src/cuelga.js'], timeoutSec: 1 });
  assert.equal(r.status, 'timeout'); assert.equal(r.timedOut, true); assert.ok(Date.now() - t0 < 6000);
  assert.equal((await dev.call('proc.run', { exe: 'node', args: ['src/ok.js'] })).status, 'ok', 'recuperación tras el timeout');
  E.cleanup();
});

test('cancelación: solo el rol que lo lanzó; el proceso termina como cancelled', async () => {
  const E = env(); w(E.alpha, 'src/cuelga.js', 'setInterval(() => {}, 1000)'); const dev = E.as('developer'); const qa = E.as('qa');
  const { runId } = await dev.call('proc.run', { exe: 'node', args: ['src/cuelga.js'], background: true });
  assert.equal((await dev.call('proc.list', {})).processes[0].status, 'running');
  assert.equal(await code(() => qa.call('proc.cancel', { runId })), 'forbidden', 'otro rol no cancela');
  await dev.call('proc.cancel', { runId });
  const fin = await until(async () => { const o = await dev.call('proc.output', { runId }); return o.status !== 'running' ? o : null; });
  assert.equal(fin.status, 'cancelled'); assert.equal(await code(() => dev.call('proc.cancel', { runId })), 'conflict', 'ya terminó');
  assert.equal(await code(() => dev.call('proc.output', { runId: 'abcdefabcdef' })), 'not_found');
  E.cleanup();
});

test('salida limitada y redactada; códigos de salida distintos de 0 se reportan', async () => {
  const E = env(); const dev = E.as('developer');
  w(E.alpha, 'src/mucho.js', 'process.stdout.write("x".repeat(2*1024*1024))');
  w(E.alpha, 'src/clave.js', 'console.log("clave: " + ["gsk","_","Zq8Lm2Xp7Vb4Nc1Rt6Yh3Jk9Wd5"].join("") + " y GROQ_API_KEYS=abcd1234efgh")');
  w(E.alpha, 'src/falla.js', 'console.error("boom"); process.exit(3)');
  const big = await dev.call('proc.run', { exe: 'node', args: ['src/mucho.js'] }); assert.equal(big.truncated, true); assert.ok(big.stdout.length <= 256 * 1024);
  const k = await dev.call('proc.run', { exe: 'node', args: ['src/clave.js'] }); assert.ok(!k.stdout.includes('Zq8Lm2Xp7') && !k.stdout.includes('abcd1234efgh')); assert.ok(k.stdout.includes('[REDACTADO]'));
  const f = await dev.call('proc.run', { exe: 'node', args: ['src/falla.js'] }); assert.equal(f.status, 'failed'); assert.equal(f.exitCode, 3); assert.match(f.stderr, /boom/);
  assert.equal((await dev.call('proc.run', { exe: 'node', args: ['src/mucho.js'] })).status, 'ok', 'sigue funcionando');
  E.cleanup();
});

test('límite de procesos simultáneos', async () => {
  const E = env({ config: { limits: { maxConcurrentProcesses: 1, maxProcessesPerRole: 1 } } }); w(E.alpha, 'src/cuelga.js', 'setInterval(() => {}, 1000)'); const dev = E.as('developer');
  const { runId } = await dev.call('proc.run', { exe: 'node', args: ['src/cuelga.js'], background: true });
  assert.equal(await code(() => dev.call('proc.run', { exe: 'node', args: ['src/cuelga.js'], background: true })), 'busy');
  await dev.call('proc.cancel', { runId }); await until(async () => (await dev.call('proc.output', { runId })).status !== 'running');
  const r2 = await dev.call('proc.run', { exe: 'node', args: ['src/cuelga.js'], background: true }); await dev.call('proc.cancel', { runId: r2.runId }); await until(async () => (await dev.call('proc.output', { runId: r2.runId })).status !== 'running');
  E.cleanup();
});

test('npm run: no ejecuta lifecycle hooks y respeta los scripts permitidos', { skip: !have('npm') && 'npm no disponible junto a Node' }, async () => {
  const E = env();
  w(E.alpha, 'src/a.test.js', "import test from 'node:test'; test('ok', () => {});");
  w(E.alpha, 'package.json', JSON.stringify({
    name: 'alpha',
    scripts: {
      pretest: 'node -e "console.log(987654321)"',
      test: 'node --test',
      posttest: 'node -e "console.log(987654322)"',
      deploy: 'node -e 0',
      hola: 'node -e "console.log(123)"'
    }
  }));

  const qa = E.as('qa');
  const r = await qa.call('proc.run', { exe: 'npm', args: ['run', 'test'] });

  assert.equal(r.status, 'ok', r.stderr);
  assert.match(r.stdout, /pass 1|tests 1/);
  assert.ok(!r.stdout.includes('987654321'), 'no debe ejecutar pretest');
  assert.ok(!r.stdout.includes('987654322'), 'no debe ejecutar posttest');

  assert.equal(await code(() => qa.call('proc.run', { exe: 'npm', args: ['run', 'deploy'] })), 'forbidden');
  assert.match((await E.as('developer').call('proc.run', { exe: 'npm', args: ['run', 'hola'] })).stdout, /123/);
  E.cleanup();
});

test('npm run: una aprobaci?n queda invalidada si cambia package.json', { skip: !have('npm') && 'npm no disponible junto a Node' }, async () => {
  const E = makeEnv();
  w(E.alpha, 'package.json', JSON.stringify({
    name: 'alpha',
    scripts: { test: 'node -e "console.log(111111)"' }
  }));

  const qa = E.as('qa');
  const first = await thrown(() => qa.call('proc.run', { exe: 'npm', args: ['run', 'test'] }));

  assert.equal(first.code, 'approval_required');
  E.bridge.decideApproval('owner', first.details.approvalId, { decision: 'approve' });

  w(E.alpha, 'package.json', JSON.stringify({
    name: 'alpha',
    scripts: { test: 'node -e "console.log(222222)"' }
  }));

  const rejected = await thrown(() =>
    qa.call('proc.run', { exe: 'npm', args: ['run', 'test'] }, { approvalId: first.details.approvalId })
  );

  assert.ok(rejected, 'la aprobaci?n antigua debe rechazarse');
  assert.ok(['forbidden', 'conflict'].includes(rejected.code), 'c?digo: ' + rejected.code);
  E.cleanup();
});

test('la ruta de un script no puede salir del proyecto ni apuntar a credenciales', async () => {
  const E = env(); w(E.alpha, '.env', 'X=1'); const dev = E.as('developer');
  assert.equal(await code(() => dev.call('proc.run', { exe: 'node', args: ['../beta/src/b.js'] })), 'path_invalid'); assert.equal(await code(() => dev.call('proc.run', { exe: 'node', args: ['.env'] })), 'path_denied');
  assert.equal(await code(() => dev.call('proc.run', { exe: 'node', args: ['-e', 'require("fs")'] })), 'forbidden'); assert.equal(await code(() => dev.call('proc.run', { exe: 'node', args: ['src/app.js'], cwd: '../beta' })), 'path_invalid');
  E.cleanup();
});

test('ffmpeg/ffprobe reales: genera un vídeo dentro del proyecto, lo inspecciona y respalda al sobrescribir', { skip: !(have('ffmpeg') && have('ffprobe')) && 'ffmpeg/ffprobe no disponibles' }, async () => {
  const E = env(); w(E.alpha, 'out/.keep', ''); const dev = E.as('developer');
  const a = ['-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x64:rate=10', '-pix_fmt', 'yuv420p', '-y', 'out/t.mp4'];
  const r = await dev.call('proc.run', { exe: 'ffmpeg', args: a, timeoutSec: 60 }); assert.equal(r.status, 'ok', r.stderr.slice(-300)); assert.ok(fs.statSync(path.join(E.alpha, 'out/t.mp4')).size > 500);
  const p = await E.as('qa').call('proc.run', { exe: 'ffprobe', args: ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', 'out/t.mp4'] }); assert.ok(Math.abs(parseFloat(p.stdout) - 1) < 0.3, p.stdout);
  await dev.call('proc.run', { exe: 'ffmpeg', args: a, timeoutSec: 60 });
  const bk = path.join(E.dataDir, 'projects', 'alpha', 'backups'); assert.ok(fs.existsSync(bk) && fs.readdirSync(bk).length >= 1, 'copia previa al sobrescribir');
  assert.equal(await code(() => dev.call('proc.run', { exe: 'ffmpeg', args: ['-i', 'out/t.mp4', '../fuera.mp4'] })), 'path_invalid'); assert.equal(await code(() => dev.call('proc.run', { exe: 'ffmpeg', args: ['-i', 'http://x/a.mp4', 'out/o.mp4'] })), 'forbidden');
  assert.equal(await code(() => E.as('qa').call('proc.run', { exe: 'ffmpeg', args: ['-i', 'out/t.mp4', 'out/q.mp4'] })), 'forbidden', 'qa no escribe fuera de sus rutas');
  E.cleanup();
});

test('fallo al iniciar un ejecutable configurado: error claro y el puente sigue vivo', async () => {
  const E = env({ config: { executables: { ffprobe: '/no/existe/ffprobe' } } });
  assert.equal(await code(() => E.as('qa').call('proc.run', { exe: 'ffprobe', args: ['-version'] })), 'unavailable');
  assert.equal((await E.as('qa').call('fs.read', { path: 'README.md' })).path, 'README.md'); E.cleanup();
});

test('sys.info y sys.processes: solo inspección, sin entorno ni líneas de comandos', async () => {
  const E = env(); const dev = E.as('developer'); const i = await dev.call('sys.info', {});
  assert.equal(i.platform, process.platform); assert.ok(i.cpuCount >= 1 && i.totalMemMB > 0); assert.ok(!JSON.stringify(i).includes(process.env.PATH || '@@'));
  assert.equal(await code(() => E.as('production_director').call('sys.info', {})), 'forbidden', 'rol sin sys.inspect');
  if (process.platform !== 'win32' && !have('ps')) { E.cleanup(); return; }
  const p = await dev.call('sys.processes', {}); assert.ok(p.count >= 1); assert.ok(p.processes.every((x) => Object.keys(x).sort().join() === 'name,pid')); E.cleanup();
});
