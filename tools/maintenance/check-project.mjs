#!/usr/bin/env node
// Comprobaciones de integridad de la estructura del proyecto (solo lectura).
// Uso: node tools/maintenance/check-project.mjs [--root <proyecto>] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSecretFileName } from '../guard/secret-rules.mjs';

const REQUIRED = ['package.json', 'vite.config.ts', 'index.html', 'tsconfig.json', 'src/App.tsx', 'src/main.tsx', 'viral-factory-gateway/package.json', 'viral-factory-gateway/src/server.ts', 'viral-factory-gateway/config/engines.json', 'viral-factory-extension/manifest.json', 'viral-factory-userscript/viral-factory-studio-gateway.user.js', 'Encender Viral Factory.bat'];
const JSONS = ['package.json', 'viral-factory-gateway/package.json', 'viral-factory-gateway/config/engines.json', 'viral-factory-extension/manifest.json'];
const MOJIBAKE = /Ã[\u0080-\u00bf¡-¿]|â€|Â[\u00a0-\u00bf]/;
const ACCIDENTAL = ['cd', 'tsc', 'viral-factory-gateway@1.0.0'];

export function checkProject(root) {
  const res = []; const add = (id, ok, detail = '') => res.push({ id, ok, detail });
  const miss = REQUIRED.filter((f) => !fs.existsSync(path.join(root, f)));
  add('archivos_requeridos', miss.length === 0, miss.length ? `faltan: ${miss.join(', ')}` : `${REQUIRED.length} presentes`);
  const badJson = [];
  for (const f of JSONS) { try { JSON.parse(fs.readFileSync(path.join(root, f), 'utf8').replace(/^\ufeff/, '')); } catch (e) { badJson.push(f); } }
  add('json_validos', badJson.length === 0, badJson.length ? `inválidos: ${badJson.join(', ')}` : `${JSONS.length} válidos`);
  const bats = []; const scan = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', 'dist', '.git', '_respaldos'].includes(e.name)) continue; const f = path.join(d, e.name); if (e.isDirectory()) scan(f); else if (/\.(bat|cmd)$/i.test(e.name)) bats.push(f); } };
  scan(root);
  const fenced = bats.filter((f) => /^\s*`{3}/m.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
  add('bat_sin_marcas_markdown', fenced.length === 0, fenced.length ? `con marcas \`\`\`: ${fenced.join(', ')}` : `${bats.length} scripts revisados`);
  const encBad = [];
  for (const f of ['.env.example', 'viral-factory-gateway/.env.example']) { const p = path.join(root, f); if (!fs.existsSync(p)) continue; const b = fs.readFileSync(p); const t = b.toString('utf8'); if (b.slice(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) encBad.push(`${f} (BOM)`); if (MOJIBAKE.test(t)) encBad.push(`${f} (texto corrupto)`); }
  add('env_example_codificacion', encBad.length === 0, encBad.join(', ') || 'UTF-8 limpio');
  const exposed = [];
  for (const top of ['public', 'dist']) { const base = path.join(root, top); if (!fs.existsSync(base)) continue; const rec = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = `${rel}/${e.name}`; if (e.isDirectory()) rec(path.join(d, e.name), r); else if (isSecretFileName(e.name)) exposed.push(r); } }; rec(base, top); }
  add('sin_credenciales_servibles', exposed.length === 0, exposed.length ? `expuestas: ${exposed.join(', ')}` : 'ninguna en public/ ni dist/');
  const acc = ACCIDENTAL.filter((n) => { try { return fs.lstatSync(path.join(root, 'viral-factory-gateway', n)).size === 0; } catch { return false; } });
  add('sin_archivos_accidentales', acc.length === 0, acc.length ? `vacíos: ${acc.join(', ')}` : 'ninguno');
  let gi = ''; try { gi = fs.readFileSync(path.join(root, '.gitignore'), 'utf8'); } catch { /* */ }
  add('gitignore_protege_env', /^\.env\*\s*$/m.test(gi) && /^!\.env\.example\s*$/m.test(gi), '.env* ignorado y .env.example permitido');
  return { ok: res.every((r) => r.ok), checks: res };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--root');
  const root = i >= 0 ? path.resolve(process.argv[i + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const r = checkProject(root);
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2)); else { for (const c of r.checks) console.log(`${c.ok ? '[OK]   ' : '[FALLA]'} ${c.id}: ${c.detail}`); console.log(r.ok ? 'RESULTADO: correcto' : 'RESULTADO: hay problemas'); }
  process.exit(r.ok ? 0 : 1);
}
