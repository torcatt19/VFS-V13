import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

export function safeTokenEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash('sha256').update(provided).digest();
  const hashB = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyHmacSha256(payload: string, signatureHex: string, secret: string): boolean {
  if (!secret || !signatureHex) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const cleanSig = signatureHex.replace(/^sha256=/i, '').trim().toLowerCase();
  return safeTokenEqual(cleanSig, expected);
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  const ipVersion = net.isIP(h);
  if (ipVersion === 4) {
    const parts = h.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (ipVersion === 6) {
    if (h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:') || h.startsWith('ff')) {
      return true;
    }
    if (h.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHost(h.slice(7));
    }
  }
  return false;
}

const INGEST_ALLOWED_SUFFIXES = [
  'youtube.com',
  'youtu.be',
  'youtubekids.com',
  'tiktok.com',
  'instagram.com',
  'facebook.com',
  'fb.watch',
  'vimeo.com',
];

const MEDIA_PROXY_ALLOWED_SUFFIXES = [
  'pexels.com',
  'pixabay.com',
  'unsplash.com',
  'coverr.co',
  'freesound.org',
  'giphy.com',
  'nasa.gov',
  'wikimedia.org',
  'archive.org',
  'loc.gov',
  'json2video.com',
  'apiframe.ai',
  'apiframe.pro',
  'replicate.com',
  'replicate.delivery',
  'pbxt.replicate.delivery',
  'huggingface.co',
  'cloudinary.com',
  'shotstack.io',
  'ytimg.com',
  'tiktokcdn.com',
  'cdninstagram.com',
];

/**
 * Hosts EXACTOS autorizados fuera de la lista de sufijos (no se autoriza el dominio padre, p. ej. *.amazonaws.com sigue bloqueado).
 * json2video-cdn1.s3.amazonaws.com: bucket desde el que JSON2Video entregó renders del usuario (job_render_132fe26441a6, dic-2026);
 * la ruta coincide con el patrón documentado por JSON2Video para sus renders: /clients/<cliente>/renders/<archivo>.mp4
 * (su documentación muestra el mismo patrón en assets.json2video.com). Solo se acepta esa forma de ruta.
 */
export const MEDIA_PROXY_EXACT_HOSTS: Record<string, RegExp> = {
  'json2video-cdn1.s3.amazonaws.com': /^\/clients\/[A-Za-z0-9_-]{4,64}\/renders\/[A-Za-z0-9._-]{4,120}\.(mp4|jpg|jpeg|png|webp|mp3|wav)$/i,
};

function hostMatchesSuffixList(hostname: string, suffixes: string[]): boolean {
  const h = hostname.toLowerCase();
  return suffixes.some((suffix) => h === suffix || h.endsWith(`.${suffix}`));
}

export function assertAllowedIngestUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('URL inválida. Proporciona una dirección https:// completa.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Esquema de URL no permitido. Solo http/https.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs con credenciales embebidas no están permitidas.');
  }
  if (net.isIP(parsed.hostname) !== 0 || isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('Host no permitido para ingesta.');
  }
  const __h = String(parsed.hostname || '').toLowerCase();
  const __allowedSocial = ['instagram.com', 'facebook.com', 'fb.watch', 'fb.com', 'tiktok.com', 'youtube.com', 'youtu.be', 'vimeo.com', 'x.com', 'twitter.com', 'reddit.com'];
  const __okHost = hostMatchesSuffixList(__h, INGEST_ALLOWED_SUFFIXES) || __allowedSocial.some((d) => __h === d || __h.endsWith('.' + d));
  if (!__okHost) {
    throw new Error('Plataforma no soportada para ingesta (' + parsed.hostname + ').');
  }
  return parsed;
}

// Restaurado: un parche anterior fusionó por error esta función dentro de assertAllowedIngestUrl
// y el Gateway dejaba de arrancar (los motores importan assertAllowedMediaProxyUrl).
export function assertAllowedMediaProxyUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('URL de recurso inválida.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('El proxy de medios solo acepta recursos HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs con credenciales no están permitidas.');
  }
  if (net.isIP(parsed.hostname) !== 0 || isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('Destino de proxy bloqueado por política de red.');
  }
  const exact = MEDIA_PROXY_EXACT_HOSTS[parsed.hostname.toLowerCase()];
  if (exact) {
    if (!exact.test(parsed.pathname) || parsed.port) throw new Error(`Ruta no autorizada para ${parsed.hostname} (solo renders de JSON2Video).`);
    return parsed;
  }
  if (!hostMatchesSuffixList(parsed.hostname, MEDIA_PROXY_ALLOWED_SUFFIXES)) {
    throw new Error(`Host de medios no autorizado en allowlist: ${parsed.hostname}`);
  }
  return parsed;
}

/**
 * Resolves DNS for an allowlisted remote URL and rejects any private, loopback,
 * link-local, or cloud metadata IP address to prevent DNS-rebinding bypasses.
 */
export async function assertSafeResolvedUrl(parsed: URL): Promise<URL> {
  if (net.isIP(parsed.hostname) !== 0 || isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('Destino remoto bloqueado por política de red local/privada.');
  }
  const records = await dns.lookup(parsed.hostname, { all: true }).catch(() => []);
  if (records.length === 0) {
    // Allow callers in offline/mocked unit test environments where DNS isn't available only if test mode
    if (process.env.NODE_ENV === 'test') return parsed;
    throw new Error(`No se pudo resolver el dominio remoto: ${parsed.hostname}`);
  }
  for (const rec of records) {
    if (isPrivateOrLoopbackHost(rec.address)) {
      throw new Error('Destino remoto bloqueado: el dominio resuelve a una dirección privada o local.');
    }
  }
  return parsed;
}

/**
 * Validates a binary path (e.g. ffmpeg / yt-dlp) before child_process spawn (always called with shell: false).
 * Allows spaces and parentheses (e.g. "Program Files (x86)" or "Nueva carpeta (3)") on Windows
 * while blocking shell metacharacters, newlines, quotes, and control bytes.
 */
export function assertSafeBinaryPath(bin: string): string {
  const trimmed = String(bin || '').trim().replace(/^"(.*)"$/, '$1');
  if (!trimmed || trimmed.length > 320) {
    throw new Error('Ruta de ejecutable inválida.');
  }
  if (/[;&|`$<>'"\r\n\0]/.test(trimmed)) {
    throw new Error('Ruta de ejecutable bloqueada por caracteres no permitidos.');
  }
  return trimmed;
}

const EXTENSION_ID_PLACEHOLDERS = new Set(['', 'your_chrome_extension_id_here', 'replace_me']);

export function isAllowedOrigin(
  origin: string | undefined,
  allowedExtensionIds: string[],
  allowedExtraOrigins: string[],
  isDev: boolean
): boolean {
  if (!origin) return true;
  const clean = origin.trim().replace(/\/+$/, '');
  const realExtIds = allowedExtensionIds
    .map((id) => id.trim())
    .filter((id) => !EXTENSION_ID_PLACEHOLDERS.has(id.toLowerCase()));

  if (realExtIds.some((id) => clean === `chrome-extension://${id}`)) {
    return true;
  }
  if (isDev && realExtIds.length === 0 && /^chrome-extension:\/\/[a-p]{32}$/i.test(clean)) {
    return true;
  }
  if (allowedExtraOrigins.some((o) => clean === o.replace(/\/+$/, ''))) {
    return true;
  }
  const allowsAnyLoopback =
    isDev ||
    allowedExtraOrigins.some((o) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o.trim()));
  if (allowsAnyLoopback && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean)) {
    return true;
  }
  return false;
}

export function redactSecrets(input: string): string {
  return String(input || '')
    .replace(/(Bearer\s+|Key\s+|Token\s+|Client-ID\s+)[A-Za-z0-9._:-]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:api_?key|key|token|secret|signature)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/((?:x-api-key|xi-api-key|x-goog-api-key|x-admin-key)\s*[:=]\s*)["']?[A-Za-z0-9._:-]+["']?/gi, '$1[REDACTED]')
    .replace(
      /(AIza[0-9A-Za-z_-]{20,}|r8_[A-Za-z0-9_-]{12,}|sk[-_][A-Za-z0-9_-]{14,}|gsk_[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9_-]{16,}|nvapi-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|fal_[A-Za-z0-9_-]{12,}|afk_[A-Za-z0-9_-]{12,}|vf_(?:live|dev|test|pro)_[A-Za-z0-9_-]{6,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{24,})/gi,
      '[REDACTED_KEY]'
    );
}
