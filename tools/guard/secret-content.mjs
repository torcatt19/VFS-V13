// Detector de claves INCRUSTADAS en archivos de texto de public/ (complementa las reglas por nombre de secret-rules.mjs).
// Motivo (dic-2026): public/assets/aistudio/viral-factory-universal-v9.7__1_.user_83f5797a.js contiene una clave con forma de
// Groq y Vite la servía con HTTP 200 porque su NOMBRE no parece una credencial. Nunca imprime la clave: solo dice sí/no.
import fs from 'node:fs';
import path from 'node:path';

/** Formatos de clave conocidos (proveedores que usa el proyecto). Prefijo + longitud mínima para evitar falsos positivos. */
export const SECRET_CONTENT_PATTERNS = Object.freeze([
  /\bgsk_[A-Za-z0-9]{20,}/, // Groq
  /\bsk-(?:or-v1-|proj-|ant-)?[A-Za-z0-9_-]{32,}/, // OpenAI / OpenRouter / Anthropic
  /\bhf_[A-Za-z0-9]{30,}/, // Hugging Face
  /\bnvapi-[A-Za-z0-9_-]{30,}/, // NVIDIA
  /\bAIza[0-9A-Za-z_-]{35}\b/, // Google
  /\bcfut_[A-Za-z0-9_-]{30,}/, // Cloudflare
  /\br8_[A-Za-z0-9]{30,}/, // Replicate
  /\bxox[abp]-[A-Za-z0-9-]{20,}/, // Slack
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
]);
const TEXT_EXT = /\.(js|mjs|cjs|ts|json|txt|md|html?|css|ya?ml|xml|csv|env|ini|cfg|conf|map|svg)$/i;
const MAX_BYTES = 8 * 1024 * 1024;
const cache = new Map(); // ruta -> {mtimeMs, size, secret}

export function textHasSecret(text) {
  return SECRET_CONTENT_PATTERNS.some((re) => re.test(text));
}

/** ¿El archivo (de texto) contiene una clave? Cachea por fecha y tamaño. Archivos binarios o enormes: false. */
export function fileHasSecret(file) {
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile() || st.size > MAX_BYTES) return false;
  const name = path.basename(file);
  if (!TEXT_EXT.test(name) && !name.startsWith('.')) return false;
  const c = cache.get(file);
  if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.secret;
  let secret = false;
  try { secret = textHasSecret(fs.readFileSync(file, 'utf8')); } catch { secret = false; }
  cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, secret });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return secret;
}

/** Ruta pedida (/assets/x.js) → archivo dentro de publicDir, o null si se sale de la carpeta. */
export function publicFileFor(publicDir, rawUrl) {
  if (!publicDir || typeof rawUrl !== 'string') return null;
  let p = rawUrl.split('#')[0].split('?')[0];
  try { p = decodeURIComponent(p); } catch { return null; }
  const root = path.resolve(publicDir);
  const target = path.resolve(root, '.' + path.posix.normalize('/' + p.replace(/\\/g, '/')));
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return target;
}

/** Lista (relativa) de archivos de una carpeta con claves incrustadas. Para el build y los informes. */
export function findFilesWithSecrets(dir, base = dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { if (e.name !== 'node_modules') findFilesWithSecrets(full, base, out); }
    else if (fileHasSecret(full)) out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}
