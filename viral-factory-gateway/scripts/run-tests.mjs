// Ejecuta las pruebas con una carpeta temporal propia y la borra al terminar: los renders y subidas de prueba
// usan os.tmpdir(), y en la carpeta compartida llegaron a llenar el disco.
// Uso: node scripts/run-tests.mjs [opciones de node --test] <archivos…>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-tests-'));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const child = spawn(process.execPath, ['--import', tsx, '--test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  // El archivo de vídeos terminados también va aparte: si no, las pruebas dejan copias entre los vídeos del usuario.
  env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, VF_VIDEO_ARCHIVE_DIR: path.join(tmp, 'videos') },
});
const clean = () => {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
  catch (err) { console.warn(`No se pudo borrar ${tmp}: ${err instanceof Error ? err.message : err}`); }
};
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
child.on('error', (err) => { console.error(err); clean(); process.exit(1); });
child.on('exit', (code) => { clean(); process.exit(code ?? 1); });
