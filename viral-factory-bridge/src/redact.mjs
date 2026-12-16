// Redacción automática de secretos. Se aplica a: auditoría, logs, salida de procesos y respuestas.
// Dos mecanismos: (1) patrones de formatos conocidos, (2) valores exactos registrados en memoria.
const MASK = '[REDACTADO]';

// Patrones de formatos de credenciales conocidos (alta confianza).
export const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bvfb1\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}\b/g, // tokens del propio puente
  /\bgsk_[A-Za-z0-9]{20,}\b/g, // Groq
  /\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}\b/g, // OpenAI / Anthropic / OpenRouter
  /\bAIza[0-9A-Za-z_-]{30,}\b/g, // Google
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bhf_[A-Za-z0-9]{30,}\b/g, // HuggingFace
  /\br8_[A-Za-z0-9]{30,}\b/g, // Replicate
  /\bnvapi-[A-Za-z0-9_-]{30,}\b/g, // NVIDIA
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, // JWT
];
const AUTH_HEADER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi;
const URL_CREDENTIALS = /(:\/\/[^\s/:@]+:)[^\s/@]+(@)/g; // usuario:clave@host

const SENSITIVE_KEY = /(api[_-]?keys?|secret|token|passw(or)?d|passwd|authorization|credential|private[_-]?key|license[_-]?tokens?|webhook[_-]?secret|access[_-]?key)/i;
// KEY=valor  /  KEY: valor  /  "key": "valor". Tiempo LINEAL: se localizan las palabras clave y solo entonces se
// intenta el patrón de valor (un patrón con prefijo comodín era cuadrático y colgaba el puente con archivos grandes).
const KEYWORD = /(?:api[_-]?keys?|secret|token|passw(?:or)?d|passwd|authorization|credential|private[_-]?key|license[_-]?tokens?|access[_-]?key)/gi;
const KV_VALUE = /[A-Za-z0-9_.-]{0,40}["']?[ \t]{0,20}[:=][ \t]{0,20}["']?([^\s"',;]{4,})/y;

function redactKeyValues(s) {
  let out = ''; let last = 0; let m;
  KEYWORD.lastIndex = 0;
  while ((m = KEYWORD.exec(s))) {
    const end = m.index + m[0].length;
    if (end <= last) continue; // ya cubierto por una redacción anterior
    KV_VALUE.lastIndex = end;
    const v = KV_VALUE.exec(s);
    if (!v) continue;
    const valueEnd = KV_VALUE.lastIndex; const valueStart = valueEnd - v[1].length;
    out += s.slice(last, valueStart) + MASK; last = valueEnd; KEYWORD.lastIndex = valueEnd;
  }
  return last === 0 ? s : out + s.slice(last);
}

export function isSensitiveKey(name) {
  return SENSITIVE_KEY.test(String(name));
}

/** ¿El texto contiene algo con forma de credencial? (para impedir que un agente la escriba en archivos). */
export function containsSecret(text) {
  const s = String(text);
  for (const re of [...SECRET_PATTERNS, AUTH_HEADER, URL_CREDENTIALS]) {
    re.lastIndex = 0;
    const hit = re.test(s);
    re.lastIndex = 0;
    if (hit) return true;
  }
  return false;
}

export function createRedactor({ secrets = [], minSecretLength = 8 } = {}) {
  const exact = new Set(secrets.map(String).filter((s) => s.length >= minSecretLength));
  const redactString = (input) => {
    let s = String(input);
    for (const v of exact) if (s.includes(v)) s = s.split(v).join(MASK);
    for (const re of SECRET_PATTERNS) { re.lastIndex = 0; s = s.replace(re, MASK); }
    s = s.replace(AUTH_HEADER, (_m, scheme) => `${scheme} ${MASK}`);
    s = s.replace(URL_CREDENTIALS, (_m, pre, at) => `${pre}${MASK}${at}`);
    s = redactKeyValues(s);
    return s;
  };
  const redact = (value, depth = 0) => {
    if (typeof value === 'string') return redactString(value);
    if (value === null || typeof value !== 'object') return value;
    if (depth > 8) return '[PROFUNDIDAD_MAXIMA]';
    if (Array.isArray(value)) return value.slice(0, 1000).map((v) => redact(v, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSensitiveKey(k) && (typeof v === 'string' || typeof v === 'number') ? MASK : redact(v, depth + 1);
    }
    return out;
  };
  return {
    redactString,
    redact,
    addSecret(v) { if (typeof v === 'string' && v.length >= minSecretLength) exact.add(v); },
    get size() { return exact.size; },
  };
}

const ENV_ALLOW = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'FFMPEG_BIN'];

/**
 * Entorno mínimo para procesos hijos: lista blanca; jamás hereda claves/tokens del entorno del puente.
 * En Windows los nombres de variables no distinguen mayúsculas (`Path`, `SystemRoot`…): se emiten con el nombre
 * canónico de la lista blanca (`PATH`, `SYSTEMROOT`…) para que el hijo reciba siempre `PATH`. Si el entorno trae
 * variantes que solo difieren en mayúsculas, gana la que ya tiene el nombre canónico (y si no, la primera).
 * En otras plataformas los nombres sí distinguen mayúsculas y se conservan como vienen.
 */
export function scrubEnv(env = process.env, extra = {}, { platform = process.platform } = {}) {
  const out = {};
  const win = platform === 'win32';
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    const canon = k.toUpperCase();
    if (!ENV_ALLOW.includes(canon) || isSensitiveKey(k)) continue;
    if (!win) { out[k] = v; continue; }
    if (!(canon in out) || k === canon) out[canon] = v;
  }
  return { ...out, ...extra };
}
