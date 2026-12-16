// Hallazgo 4 del cierre de 4b: los recursos de prueba (apps, almacenes, workers, pools) se cierran AUNQUE una asercion falle.
// Se demuestra con un proceso hijo cuyo test falla a proposito con una app, un worker y un pool abiertos.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SKIP, TEST_DB_URL } from './helpers.js';

function runFixture(extraEnv: Record<string, string>) {
  const tsx = path.resolve('node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
  const fixture = path.resolve('test', 'db', 'fixtures', 'cleanup-fixture.ts');
  const r = spawnSync(tsx, ['--test', fixture], {
    env: { PATH: process.env.PATH ?? '', VF_TEST_DATABASE_URL: TEST_DB_URL, ...extraEnv },
    encoding: 'utf8',
    timeout: 90_000,
    shell: process.platform === 'win32',
  });
  const m = /LEAKED=(\d+)/.exec(r.stdout);
  return { status: r.status, leaked: m ? Number(m[1]) : null, out: r.stdout + r.stderr };
}

test('H4 tras una asercion fallida NO queda ninguna conexion abierta (app, worker y pool cerrados por afterEach)', { skip: SKIP }, () => {
  const r = runFixture({});
  assert.equal(r.status, 1, `el fixture debe FALLAR (su prueba falla a proposito). Salida:\n${r.out.slice(-800)}`);
  assert.match(r.out, /FALLO INTENCIONADO/);
  assert.equal(r.leaked, 0, `conexiones filtradas: ${r.leaked}\n${r.out.slice(-800)}`);
});

test('H4 sensibilidad: SIN registrar los recursos el mismo fixture SI deja conexiones abiertas (el detector funciona)', { skip: SKIP }, () => {
  const r = runFixture({ VF_FX_TRACK: '0', VF_FX_EXIT: '1' });
  assert.ok(r.leaked !== null && r.leaked > 0, `esperaba conexiones filtradas y hubo ${r.leaked}\n${r.out.slice(-800)}`);
});
