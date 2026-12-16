#!/usr/bin/env node
// Herramientas del .env del Gateway. NUNCA imprime valores: solo nombres, recuentos y estados.
//   node tools/maintenance/env-tools.mjs check              -> revisa viral-factory-gateway/.env
//   node tools/maintenance/env-tools.mjs apply --confirmo   -> copia de seguridad + fusión con ENV_DEFINITIVO_PROPUESTO.txt
// La fusión conserva TODO valor no vacío que ya tenga tu .env (no pisa claves) y nunca borra variables:
// las que no estén en la propuesta se mantienen al final. Única excepción: las 3 variables de gasto se fijan
// a 0 / false / true, como exige el presupuesto de 0 USD.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GW = path.join(ROOT, 'viral-factory-gateway');
const ENV = path.join(GW, '.env');
const PROPOSAL = path.join(GW, 'ENV_DEFINITIVO_PROPUESTO.txt');
const FORCED = { VF_ALLOW_PAID_VIDEO_ENGINES: '0', VFS_VIDEO_ALLOW_PROVIDER_FALLBACK: 'false', VFS_VIDEO_REQUIRE_COST_CHECK: 'true' };
const LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function parse(text) {
  const vals = new Map(); const order = []; const problems = [];
  text.replace(/^﻿/, '').split(/\r?\n/).forEach((l, i) => {
    const s = l.trim();
    if (!s || s.startsWith('#')) return;
    const m = LINE.exec(l);
    if (!m) { problems.push(`línea ${i + 1}: no tiene la forma NOMBRE=valor (¿clave partida en dos líneas o pegada sin nombre?)`); return; }
    const name = m[1]; const v = m[2].trim();
    if (vals.has(name)) problems.push(`${name} aparece más de una vez (el Gateway usa la ÚLTIMA)`); else order.push(name);
    vals.set(name, v);
    if (v && /\s/.test(v) && !/^["']/.test(v)) problems.push(`${name}: el valor contiene espacios`);
    if (/^["']/.test(v)) problems.push(`${name}: el valor va entre comillas (funciona, pero mejor sin ellas)`);
  });
  return { vals, order, problems };
}
const filled = (v) => Boolean((v || '').replace(/^["']|["']$/g, '').trim());

function check() {
  if (!fs.existsSync(ENV)) { console.log('[ERROR] No existe viral-factory-gateway\\.env'); return 1; }
  const { vals, problems } = parse(fs.readFileSync(ENV, 'utf8'));
  const n = [...vals.values()].filter(filled).length;
  console.log(`\n=== viral-factory-gateway\\.env (no se muestra ningún valor) ===\nVariables: ${vals.size} · con valor: ${n} · vacías: ${vals.size - n}\n`);
  const st = (k) => (filled(vals.get(k)) ? '[OK]    ' : '[VACÍA] ');
  const any = (ks) => ks.some((k) => filled(vals.get(k)));
  const lic = (vals.get('LICENSE_TOKENS') || '').split(',').map((s) => s.trim()).filter(Boolean);
  console.log('Conexión del Studio y la extensión:');
  console.log(`  ${st('LICENSE_TOKENS')}LICENSE_TOKENS ${lic.length ? `(${lic.length} token/s)` : '-> SIN ESTO TODO DA 401'}`);
  if (lic.length && !lic.every((t) => /^[^:\s]{8,}:[a-z]+:\d+$/.test(t))) problems.push('LICENSE_TOKENS: formato token:plan:créditos y token de 8+ caracteres');
  console.log(`  ${vals.get('HOST') === '127.0.0.1' ? '[OK]    ' : '[REVISA]'}HOST local`);
  console.log('\nFunciones gratuitas:');
  console.log(`  ${any(['GROQ_API_KEYS', 'SAMBANOVA_API_KEYS', 'NVIDIA_API_KEYS', 'HUGGINGFACE_API_KEYS', 'OPENROUTER_API_KEYS', 'GEMINI_API_KEYS', 'CEREBRAS_API_KEYS']) ? '[OK]    ' : '[VACÍA] '}IA de texto gratuita (guion M2): al menos una de GROQ/SAMBANOVA/NVIDIA/HUGGINGFACE/OPENROUTER/GEMINI/CEREBRAS`);
  console.log(`  ${filled(vals.get('CLOUDFLARE_ACCOUNT_ID')) && filled(vals.get('CLOUDFLARE_API_TOKEN')) ? '[OK]    ' : '[VACÍA] '}Cloudflare (imágenes FLUX y texto): CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN`);
  console.log(`  ${any(['PEXELS_API_KEYS', 'PIXABAY_API_KEYS', 'UNSPLASH_ACCESS_KEYS', 'COVERR_API_KEYS']) ? '[OK]    ' : '[VACÍA] '}Stock (vídeo/foto): al menos una de PEXELS/PIXABAY/UNSPLASH/COVERR`);
  console.log(`  ${any(['YOUTUBE_DATA_API_KEY', 'YOUTUBE_DATA_API_KEYS']) ? '[OK]    ' : '[VACÍA] '}Radar YouTube (opcional)`);
  if (filled(vals.get('YOUTUBE_DATA_API_KEYS')) && (vals.get('YOUTUBE_DATA_API_KEYS') || '').includes(',')) problems.push('YOUTUBE_DATA_API_KEYS lleva varias claves: YouTube solo admite UNA (usa YOUTUBE_DATA_API_KEY)');
  for (const [a, b] of [['FAL_API_KEYS', 'FAL_VIDEO_API_KEYS'], ['APIFRAME_API_KEYS', 'APIFRAME_VIDEO_API_KEYS'], ['YOUTUBE_DATA_API_KEY', 'YOUTUBE_DATA_API_KEYS']])
    if (filled(vals.get(a)) && filled(vals.get(b))) problems.push(`${a} y ${b} están rellenas a la vez: son la misma reserva; deja solo una`);
  const paid = ['OPENAI_API_KEYS', 'ANTHROPIC_API_KEYS', 'XAI_API_KEYS', 'DEEPSEEK_API_KEYS', 'MISTRAL_API_KEYS', 'SHOTSTACK_API_KEYS', 'ELEVENLABS_API_KEYS'].filter((k) => filled(vals.get(k)));
  console.log('\nGasto (presupuesto 0 USD):');
  for (const [k, v] of Object.entries(FORCED)) console.log(`  ${vals.get(k) === v ? '[OK]    ' : '[ALERTA]'}${k}=${v}`);
  if (paid.length) console.log(`  [ALERTA] Claves de pago SIN control de gasto en su ruta: ${paid.join(', ')} (ver DIAGNOSTICO_ENV.md)`);
  if (problems.length) { console.log('\nProblemas de formato:'); for (const p of problems) console.log('  - ' + p); }
  console.log('');
  return 0;
}

function apply() {
  if (!process.argv.includes('--confirmo')) { console.log('[NO APLICADO] Falta --confirmo. No se ha tocado nada.'); return 2; }
  if (!fs.existsSync(PROPOSAL)) { console.log('[ERROR] Falta viral-factory-gateway\\ENV_DEFINITIVO_PROPUESTO.txt'); return 1; }
  const curText = fs.existsSync(ENV) ? fs.readFileSync(ENV, 'utf8') : '';
  const cur = parse(curText);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1-');
  const backup = path.join(GW, `.env.respaldo-${stamp}`);
  if (fs.existsSync(ENV)) {
    fs.copyFileSync(ENV, backup, fs.constants.COPYFILE_EXCL);
    if (fs.readFileSync(backup, 'utf8') !== curText) { console.log('[ERROR] La copia de seguridad no coincide. No se modifica nada.'); return 1; }
  }
  const used = new Set(); const kept = []; const forced = [];
  const out = fs.readFileSync(PROPOSAL, 'utf8').replace(/^﻿/, '').split(/\r?\n/).map((l) => {
    const m = LINE.exec(l);
    if (!m || l.trim().startsWith('#')) return l;
    const name = m[1]; used.add(name);
    if (name in FORCED) { if (cur.vals.has(name) && cur.vals.get(name) !== FORCED[name]) forced.push(name); return `${name}=${FORCED[name]}`; }
    if (filled(cur.vals.get(name))) { kept.push(name); return `${name}=${cur.vals.get(name)}`; }
    return l;
  });
  const extra = cur.order.filter((n) => !used.has(n));
  if (extra.length) {
    out.push('', '# ─── CONSERVADAS de tu .env anterior (no están en la propuesta; no se borran) ───');
    for (const n of extra) out.push(`${n}=${cur.vals.get(n)}`);
  }
  const tmp = `${ENV}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, out.join('\r\n').replace(/(\r\n)*$/, '\r\n'), 'utf8');
  // Verificación: ningún valor no vacío del .env anterior se ha perdido ni cambiado (salvo las 3 de gasto).
  const after = parse(fs.readFileSync(tmp, 'utf8')).vals;
  const lost = cur.order.filter((n) => filled(cur.vals.get(n)) && !(n in FORCED) && after.get(n) !== cur.vals.get(n));
  if (lost.length) { fs.rmSync(tmp); console.log(`[ERROR] Se perderían valores de: ${lost.join(', ')}. No se modifica nada.`); return 1; }
  fs.renameSync(tmp, ENV);
  console.log(`\n[OK] .env actualizado. Copia de seguridad: ${path.basename(backup)}`);
  console.log(`     Valores tuyos conservados: ${kept.length}${extra.length ? ` · variables extra conservadas: ${extra.length}` : ''}`);
  if (forced.length) console.log(`     Ajustadas al presupuesto 0 USD: ${forced.join(', ')}`);
  console.log('     Para deshacer: borra .env y renombra la copia a .env\n');
  return check();
}

const cmd = process.argv[2];
process.exitCode = cmd === 'apply' ? apply() : cmd === 'check' ? check() : (console.log('Uso: env-tools.mjs check | apply --confirmo'), 2);
