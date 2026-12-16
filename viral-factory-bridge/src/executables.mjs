// Localiza los ejecutables permitidos. Se resuelven a RUTA ABSOLUTA (nunca por shell ni por cwd).
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';

const isWin = () => process.platform === 'win32';
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function searchPath(name, env) {
  const exts = isWin() ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
    const d = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!d || !path.isAbsolute(d)) continue; // ignora entradas relativas (p. ej. ".") para evitar secuestro por cwd
    for (const e of exts) { const f = path.join(d, name + e); if (isFile(f)) return f; }
  }
  return null;
}

function npmCli(which) {
  const nodeDir = path.dirname(process.execPath);
  const cands = [path.join(nodeDir, 'node_modules', 'npm', 'bin', `${which}-cli.js`), path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', `${which}-cli.js`), path.join(nodeDir, '..', 'node_modules', 'npm', 'bin', `${which}-cli.js`)];
  return cands.find(isFile) || null;
}

/** Devuelve { file, prefixArgs } o lanza unavailable. config.executables permite fijar rutas explícitas. */
export function resolveExecutable(name, { config = {}, env = process.env } = {}) {
  const fixed = config.executables?.[name];
  if (fixed) { if (!path.isAbsolute(fixed) || !isFile(fixed)) throw err.unavailable(`Ejecutable configurado no válido para ${name}`); return { file: fixed, prefixArgs: [] }; }
  switch (name) {
    case 'node': return { file: process.execPath, prefixArgs: [] };
    case 'npm': case 'npx': {
      const cli = npmCli(name); if (!cli) throw err.unavailable(`No se encontró ${name}-cli.js junto a Node`);
      return { file: process.execPath, prefixArgs: [cli] };
    }
    case 'ffmpeg': case 'ffprobe': {
      const exe = isWin() ? `${name}.exe` : name;
      if (env.FFMPEG_BIN) {
        const b = env.FFMPEG_BIN.replace(/^"(.*)"$/, '$1');
        const cand = name === 'ffmpeg' ? b : path.join(path.dirname(b), path.basename(b).replace(/ffmpeg/i, 'ffprobe'));
        if (path.isAbsolute(cand) && isFile(cand)) return { file: cand, prefixArgs: [] };
      }
      const f = searchPath(name, env); if (!f) throw err.unavailable(`${exe} no encontrado (configura executables.${name} o FFMPEG_BIN)`);
      return { file: f, prefixArgs: [] };
    }
    case 'git': { const f = searchPath('git', env); if (!f) throw err.unavailable('git no encontrado'); return { file: f, prefixArgs: [] }; }
    case 'powershell': {
      if (isWin()) {
        const f = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        if (isFile(f)) return { file: f, prefixArgs: [] };
      }
      const f = searchPath('pwsh', env); if (!f) throw err.unavailable('PowerShell no disponible'); return { file: f, prefixArgs: [] };
    }
    default: throw err.forbidden(`Ejecutable no permitido: ${name}`);
  }
}
