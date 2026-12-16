#!/usr/bin/env node
// CLI de respaldo verificable. Uso:
//   node tools/backup/vf-backup.mjs create [--source <dir>] [--dest <dir>] [--include-secrets] [--include-git] [--json]
//   node tools/backup/vf-backup.mjs verify <respaldo> [--source <dir>] [--json]
//   node tools/backup/vf-backup.mjs restore-test <respaldo> [--target <dir>] [--keep] [--json]
// Códigos de salida: 0 correcto · 1 verificación fallida · 2 uso incorrecto.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackup, verifyBackup, restoreTest } from './lib.mjs';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const positional = args.slice(1).filter((a, i, arr) => !a.startsWith('--') && !(i > 0 && ['--source', '--dest', '--target'].includes(arr[i - 1])));
const json = flag('--json');
const defaultSource = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = (o, text) => console.log(json ? JSON.stringify(o, null, 2) : text);
const usage = () => { console.error('Uso: vf-backup.mjs create|verify|restore-test (ver encabezado del archivo)'); process.exit(2); };

function summary(r) {
  const L = [`Estado: ${r.ok ? 'CORRECTO' : 'FALLA'}`, `Archivos esperados: ${r.counts.expected} · verificados: ${r.counts.verified}`];
  if (r.manifestProblems.length) L.push('Manifiesto: ' + r.manifestProblems.join('; '));
  if (r.unsafeEntries.length) L.push(`Entradas inseguras en el manifiesto: ${r.unsafeEntries.map((u) => `${u.path} (${u.reason})`).join('; ')}`);
  if (r.missing.length) L.push(`Faltan (${r.missing.length}): ${r.missing.slice(0, 20).join(', ')}`);
  if (r.corrupt.length) L.push(`Hash incorrecto (${r.corrupt.length}): ${r.corrupt.slice(0, 20).map((c) => c.path).join(', ')}`);
  if (r.sizeMismatch.length) L.push(`Tamaño distinto (${r.sizeMismatch.length}): ${r.sizeMismatch.slice(0, 20).map((c) => c.path).join(', ')}`);
  if (r.extra.length) L.push(`Adicionales inesperados (${r.extra.length}): ${r.extra.slice(0, 20).join(', ')}`);
  if (r.drift) L.push(`Deriva respecto al origen (informativo): cambiados ${r.drift.changed.length}, eliminados ${r.drift.removed.length}, nuevos ${r.drift.added.length}`);
  return L.join('\n');
}
function saveReport(dir, kind, report) {
  try { const d = path.join(dir, 'informes'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}.json`), JSON.stringify(report, null, 2)); } catch { /* informativo */ }
}

try {
  if (cmd === 'create') {
    const r = createBackup({ source: opt('--source') || defaultSource, destRoot: opt('--dest'), includeSecrets: flag('--include-secrets'), includeGit: flag('--include-git') });
    saveReport(r.dir, 'create-verify', r.verification);
    out({ dir: r.dir, totals: r.manifest.totals, excluded: r.manifest.excluded, verification: r.verification },
      `Respaldo: ${r.dir}\nArchivos: ${r.manifest.totals.files} · ${r.manifest.totals.bytes} bytes\nCredenciales excluidas: ${r.manifest.excluded.secrets.length} (${flag('--include-secrets') ? 'copiadas aparte en PRIVADO/' : 'no copiadas'})\n${summary(r.verification)}`);
    process.exit(r.verification.ok ? 0 : 1);
  } else if (cmd === 'verify') {
    if (!positional[0]) usage();
    const r = verifyBackup(path.resolve(positional[0]), { source: opt('--source') });
    saveReport(path.resolve(positional[0]), 'verify', r); out(r, summary(r)); process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'restore-test') {
    if (!positional[0]) usage();
    const r = restoreTest(path.resolve(positional[0]), { target: opt('--target'), keep: flag('--keep') });
    saveReport(path.resolve(positional[0]), 'restore-test', r);
    out(r, `Restauración de prueba: ${r.ok ? 'CORRECTA' : 'FALLA'}${r.reason ? ' · ' + r.reason : ''}${r.restored ? `\nArchivos restaurados: ${r.restored.files} · problemas: ${r.restored.problems.length} · adicionales: ${r.restored.extra.length}` : ''}${r.kept && r.target ? `\nConservada en: ${r.target}` : ''}`);
    process.exit(r.ok ? 0 : 1);
  } else usage();
} catch (e) { console.error('ERROR:', e.message); process.exit(1); }
