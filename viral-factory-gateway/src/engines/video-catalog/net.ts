// Utilidades de red compartidas por los adaptadores del catalogo.
// Principios: (1) la credencial SOLO viaja al origen del proveedor, nunca a una URL que devuelva el servidor;
// (2) las descargas de video solo aceptan https publico (o http a loopback/red privada si el usuario lo configuro);
// (3) limite de tamano y comprobacion de tipo de contenido; (4) ningun mensaje de error contiene secretos.
import fs from 'node:fs';
import net from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { LOCAL_UPLOAD_DIR, resolveSafeFile } from '../render/ffmpeg-local.js';

export const MAX_VIDEO_BYTES = 300 * 1024 * 1024;

export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIPv4(h)) {
    const [a, b] = h.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (net.isIPv6(h)) {
    return h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:');
  }
  return false;
}

/** URL de un servicio EN LA NUBE configurada por el usuario: https obligatorio, sin credenciales, no privada. */
export function validateCloudBaseUrl(raw: string, label: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(`${label} no es una URL valida.`);
  }
  if (u.username || u.password) throw new Error(`${label} no debe incluir usuario ni clave en la URL.`);
  if (u.protocol !== 'https:') throw new Error(`${label} debe ser https.`);
  if (isPrivateHost(u.hostname)) throw new Error(`${label} no puede apuntar a una direccion privada o local.`);
  return u;
}

/** URL de un servidor PROPIO del usuario (ComfyUI en su LAN o localhost, o https remoto). */
export function validateOwnServerUrl(raw: string, label: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(`${label} no es una URL valida.`);
  }
  if (u.username || u.password) throw new Error(`${label} no debe incluir usuario ni clave en la URL.`);
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && isPrivateHost(u.hostname)) return u;
  throw new Error(`${label} debe ser https (http solo para localhost o red privada).`);
}

/** URL de descarga devuelta por un tercero: solo https publico. */
export function assertPublicDownloadUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('El proveedor devolvio una URL de video invalida.');
  }
  if (u.protocol !== 'https:') throw new Error('El proveedor devolvio una URL de video que no es https; se rechaza.');
  if (u.username || u.password) throw new Error('La URL de video incluye credenciales; se rechaza.');
  if (isPrivateHost(u.hostname)) throw new Error('La URL de video apunta a una direccion privada; se rechaza.');
  return u;
}

/** Como assertPublicDownloadUrl, pero (solo en pruebas) admite http a loopback para servidores simulados. */
export function assertDownloadUrl(raw: string, allowLoopbackForTests: boolean): URL {
  if (allowLoopbackForTests) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && !u.username && !u.password) return u;
    } catch {
      /* cae a la validacion normal */
    }
  }
  return assertPublicDownloadUrl(raw);
}

export function redactSecret(text: string, secrets: Array<string | undefined>): string {
  let out = String(text);
  for (const s of secrets) {
    if (s && s.length >= 6) out = out.split(s).join('[REDACTADO]');
  }
  return out.replace(/(Bearer|Key)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [REDACTADO]');
}

export interface DownloadOptions {
  /** Cabeceras de autenticacion; SOLO se envian si `authOrigin` coincide con el origen de la URL. */
  headers?: Record<string, string>;
  authOrigin?: string;
  /** Permitir http a destinos privados (servidor propio del usuario). */
  allowPrivate?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Descarga un video a la carpeta de subidas del Gateway y devuelve la URL local (/v1/media/uploads/...). */
export async function downloadVideoToUploads(
  src: URL,
  fileName: string,
  opts: DownloadOptions = {}
): Promise<{ localUrl: string; bytes: number }> {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, safeName);
  fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
  const sendAuth = Boolean(opts.headers && opts.authOrigin && src.origin === opts.authOrigin);
  const res = await fetch(src, {
    headers: sendAuth ? opts.headers : {},
    redirect: 'manual',
    signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error('La descarga del video intento redirigir; se rechaza por seguridad.');
  }
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} al descargar el video generado.`);
  const ct = res.headers.get('content-type') || '';
  if (!/^video\//i.test(ct) && !/octet-stream/i.test(ct)) {
    throw new Error(`Tipo de contenido inesperado al descargar el video (${ct || 'vacio'}).`);
  }
  const max = opts.maxBytes ?? MAX_VIDEO_BYTES;
  let bytes = 0;
  const out = fs.createWriteStream(dest);
  try {
    const counted = Readable.fromWeb(res.body as never).on('data', (c: Buffer) => {
      bytes += c.length;
      if (bytes > max) counted.destroy(new Error('El video supera el limite de descarga.'));
    });
    await pipeline(counted, out);
  } catch (err) {
    fs.rmSync(dest, { force: true });
    throw err;
  }
  if (bytes < 1024) {
    fs.rmSync(dest, { force: true });
    throw new Error('El archivo descargado es demasiado pequeno para ser un video.');
  }
  return { localUrl: `/v1/media/uploads/${safeName}`, bytes };
}

/** Lee una imagen local del Gateway (/v1/media/uploads/...) como data URL base64, si existe y es razonable. */
export function readLocalImageAsDataUrl(imageUrl?: string, maxBytes = 8 * 1024 * 1024): string | undefined {
  const m = /^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+)$/.exec(imageUrl || '');
  if (!m) return undefined;
  const f = resolveSafeFile(LOCAL_UPLOAD_DIR, m[1]);
  if (!fs.existsSync(f) || fs.statSync(f).size > maxBytes) return undefined;
  const ext = m[1].split('.').pop()?.toLowerCase();
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return `data:${mime};base64,${fs.readFileSync(f).toString('base64')}`;
}

export function clampProgress(p: unknown, max = 95): number {
  return Math.max(0, Math.min(max, Number(p) || 0));
}
