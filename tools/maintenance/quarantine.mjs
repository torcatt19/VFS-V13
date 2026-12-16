#!/usr/bin/env node
// Mueve (nunca borra) credenciales servibles y archivos vacíos accidentales a una cuarentena FUERA del proyecto.
// Por defecto SOLO SIMULA. Uso: node tools/maintenance/quarantine.mjs [--root <proyecto>] [--apply] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSecretFileName } from '../guard/secret-rules.mjs';
import { hashFile } from '../backup/lib.mjs';

const ACCIDENTAL = ['cd', 'tsc', 'viral-factory-gateway@1.0.0'];

export function planQuarantine(root) {
  const items = [];
  for (const top of ['public', 'dist']) {
    const base = path.join(root, top); if (!fs.existsSync(base)) continue;
    const rec = (dir, rel) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = `${rel}/${e.name}`; const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) rec(full, r); else if (e.isFile() && isSecretFileName(e.name)) items.push({ rel: r, kind: 'credencial servible', size: fs.statSync(full).size }); } };
    rec(base, top);
  }
  const gw = path.join(root, 'viral-factory-gateway');
  for (const n of ACCIDENTAL) { const f = path.join(gw, n); try { const st = fs.lstatSync(f); if (st.isFile() && st.size === 0) items.push({ rel: `viral-factory-gateway/${n}`, kind: 'archivo vacío accidental', size: 0 }); } catch { /* no existe */ } }
  return items;
}

export function applyQuarantine(root, items, { stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '_') } = {}) {
  const realRoot = fs.realpathSync.native(root);
  const destRoot = path.join(path.dirname(realRoot), '_cuarentena_credenciales', stamp);
  const moved = []; const failed = [];
  for (const it of items) {
    const from = path.join(realRoot, ...it.rel.split('/'));
    try {
      const real = fs.realpathSync.native(from);
      const relReal = path.relative(realRoot, real);
      if (relReal.startsWith('..') || path.isAbsolute(relReal)) throw new Error('resuelve fuera del proyecto');
      if (fs.lstatSync(from).isSymbolicLink()) throw new Error('es un enlace simbólico');
      const to = path.join(destRoot, ...it.rel.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true });
      const h = hashFile(from); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      if (hashFile(to) !== h) throw new Error('la copia no coincide; el original se conserva');
      fs.unlinkSync(from); moved.push(it.rel);
    } catch (e) { failed.push({ rel: it.rel, error: e.message }); }
  }
  if (moved.length) fs.writeFileSync(path.join(destRoot, 'REGISTRO.json'), JSON.stringify({ movedAt: new Date().toISOString(), moved }, null, 2));
  return { destRoot, moved, failed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--root');
  const root = i >= 0 ? path.resolve(process.argv[i + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const plan = planQuarantine(root); const apply = process.argv.includes('--apply');
  if (!plan.length) { console.log('Nada que poner en cuarentena.'); process.exit(0); }
  console.log(apply ? 'Moviendo a cuarentena (se conserva copia verificada):' : 'SIMULACIÓN (usa --apply para mover):');
  for (const it of plan) console.log(`  - ${it.rel}  [${it.kind}, ${it.size} bytes]`);
  if (apply) { const r = applyQuarantine(root, plan); console.log(`Movidos: ${r.moved.length} · Fallidos: ${r.failed.length}\nCuarentena: ${r.destRoot}`); for (const f of r.failed) console.log(`  ! ${f.rel}: ${f.error}`); process.exit(r.failed.length ? 1 : 0); }
}
