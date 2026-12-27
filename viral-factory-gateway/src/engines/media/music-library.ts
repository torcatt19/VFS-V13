/**
 * Música real para el fondo del vídeo (v14.2). Sustituye la música sintética por defecto (`music://dark-pulse`) por una
 * pista de verdad, elegida por el tono del vídeo, desde Openverse: catálogo abierto sin clave que agrupa Jamendo,
 * ccMixter, Freesound y Wikimedia. Solo se aceptan licencias que permiten uso comercial y modificación (CC0 y CC BY);
 * CC BY exige citar al autor, así que cada pista devuelve su crédito listo para pegar en la descripción.
 *
 * Seguridad: solo HTTPS, sin IP privadas (misma comprobación de DNS que el proxy de medios), redirecciones seguidas a
 * mano y revalidadas, tope de 15 MB y tipo de contenido de audio. La pista se guarda en `data/music` y se reutiliza.
 * Si Openverse no responde o no hay nada válido, el llamador vuelve a la música sintética (el vídeo nunca se detiene).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertSafeResolvedUrl } from '../../core/security.js';
import { resolveSafeFile } from '../render/ffmpeg-local.js';

export const MUSIC_CACHE_DIR = path.resolve(process.cwd(), 'data', 'music');
/** Pistas que vienen con el programa (o que el usuario copia ahí): la reserva cuando Openverse no responde. */
export const MUSIC_ASSET_DIRS = [path.resolve(process.cwd(), 'assets', 'music'), path.resolve(process.cwd(), 'viral-factory-gateway', 'assets', 'music')];
export const MUSIC_SCHEME = 'musiclib://';
const ASSET_PREFIX = `${MUSIC_SCHEME}local/`;
/** Dirección con la que el montaje abre una pista de reserva (una ruta de Windows suelta no la acepta). */
export const localMusicUrl = (file: string): string => ASSET_PREFIX + encodeURIComponent(file);
const API = 'https://api.openverse.org/v1/audio/';
const MAX_BYTES = 15 * 1024 * 1024;
const MIN_SEC = 30;
const MAX_SEC = 600;

/** Hosts desde los que se descarga audio (los que sirven los archivos de las fuentes de Openverse). */
const AUDIO_HOST_SUFFIXES = ['jamendo.com', 'ccmixter.org', 'freesound.org', 'wikimedia.org', 'openverse.org'];

/**
 * Búsquedas por tono, de la más precisa a la más amplia: Openverse exige todas las palabras y muchas parejas dan 0 resultados.
 * La última de cada lista es una sola palabra con decenas de pistas. Claves: propósito del Director o estilo visual.
 */
const MOOD_QUERY: Record<string, string[]> = {
  viral: ['happy upbeat', 'upbeat'],
  venta: ['corporate upbeat', 'upbeat'],
  educar: ['calm piano', 'piano'],
  historia: ['inspirational cinematic', 'cinematic'],
  neon_cyber: ['synthwave', 'upbeat'],
  cinematic: ['cinematic inspirational', 'cinematic'],
  warm_film: ['acoustic', 'piano'],
  dark_moody: ['dark ambient', 'ambient'],
  clean_bright: ['happy upbeat', 'upbeat'],
};
/** Con menos opciones que estas se amplía la búsqueda: si no, todos los vídeos del mismo tono sonarían igual. */
const MIN_CHOICE = 5;

export interface MusicPick {
  /** `musiclib://<archivo>`: lo resuelve el motor de render desde `data/music`. */
  url: string;
  title: string;
  creator: string;
  license: string;
  credit: string;
  landingUrl?: string;
  source: string;
  durationSec?: number;
}

interface OpenverseAudio {
  id?: string;
  title?: string;
  creator?: string;
  license?: string;
  license_version?: string;
  url?: string;
  foreign_landing_url?: string;
  source?: string;
  provider?: string;
  duration?: number | null;
  filetype?: string | null;
  mature?: boolean;
  category?: string | null;
  genres?: string[] | null;
  tags?: Array<{ name?: string }> | null;
}

export function musicQueriesFor(mood?: string): string[] {
  return MOOD_QUERY[String(mood || '')] || MOOD_QUERY.viral;
}

/** 1 = instrumental, 0 = no se sabe, -1 = con voz cantada (competiría con la narración). */
export function instrumentalScore(r: OpenverseAudio): number {
  const text = [...(r.tags || []).map((t) => t?.name || ''), ...(r.genres || []), r.title || ''].join(' ').toLowerCase();
  if (/instrumental/.test(text)) return 1;
  if (/\b(vocals?|voice|voix|singer|singing|rap|hip-?hop|choir|lyrics|song|feat)\b/.test(text)) return -1;
  return /\b(soundtrack|filmscore|ambient|piano|background)\b/.test(text) ? 1 : 0;
}

export function buildOpenverseUrl(query: string): string {
  const u = new URL(API);
  u.searchParams.set('q', query.replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'background');
  u.searchParams.set('license', 'cc0,by');
  u.searchParams.set('category', 'music');
  u.searchParams.set('page_size', '20');
  return u.toString();
}

export function licenseLabel(license?: string, version?: string): string | null {
  const l = String(license || '').toLowerCase();
  if (l === 'cc0') return 'CC0 (dominio público)';
  if (l === 'pdm') return 'Dominio público';
  if (l === 'by') return `CC BY${version ? ` ${version}` : ''}`;
  return null; // by-sa, by-nc, by-nd…: fuera (compartir igual o sin uso comercial/modificación)
}

function hostAllowed(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return AUDIO_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

/** Filtra y ordena candidatos: licencia válida, sin contenido adulto, duración razonable y archivo de audio en host permitido. */
export function selectCandidates(results: OpenverseAudio[]): OpenverseAudio[] {
  return results.filter((r) => {
    if (!r || r.mature || !r.url || !licenseLabel(r.license, r.license_version)) return false;
    if (r.category && r.category !== 'music') return false;
    const sec = typeof r.duration === 'number' ? r.duration / 1000 : undefined; // Openverse da la duración en milisegundos
    if (sec !== undefined && (sec < MIN_SEC || sec > MAX_SEC)) return false;
    // Jamendo, la fuente principal, anuncia sus MP3 como «mp31» o «mp32».
    if (r.filetype && !/^(mp3\d*|ogg|oga|wav|m4a|flac)$/i.test(r.filetype)) return false;
    try {
      const u = new URL(r.url);
      return u.protocol === 'https:' && hostAllowed(u.hostname);
    } catch {
      return false;
    }
  });
}

export function creditFor(r: OpenverseAudio): string {
  const lic = licenseLabel(r.license, r.license_version) || '';
  const src = r.source ? ` vía ${r.source}` : '';
  return `Música: «${String(r.title || 'Sin título').slice(0, 80)}» de ${String(r.creator || 'autor desconocido').slice(0, 60)} (${lic})${src}${r.foreign_landing_url ? ` — ${r.foreign_landing_url}` : ''}`;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface CacheIndex { [id: string]: { file: string; credit: string; title: string; creator: string; license: string; source: string; landingUrl?: string; durationSec?: number; mood: string; at: number } }

export class MusicLibrary {
  private recent: string[] = [];

  constructor(
    private readonly opts: { enabled: boolean; fetchImpl?: FetchLike; cacheDir?: string; skipDnsCheck?: boolean } = { enabled: true }
  ) {}

  get cacheDir(): string { return this.opts.cacheDir || MUSIC_CACHE_DIR; }
  private get fetcher(): FetchLike { return this.opts.fetchImpl || ((u, i) => fetch(u, i)); }

  private readIndex(): CacheIndex {
    try { return JSON.parse(fs.readFileSync(path.join(this.cacheDir, 'index.json'), 'utf8')) as CacheIndex; } catch { return {}; }
  }
  private writeIndex(idx: CacheIndex): void {
    try { fs.writeFileSync(path.join(this.cacheDir, 'index.json'), JSON.stringify(idx, null, 1)); } catch { /* la caché es opcional */ }
  }

  /** Ruta local de una pista `musiclib://archivo` (solo dentro de la carpeta de caché). */
  resolveLocal(url: string): string {
    if (String(url).startsWith(ASSET_PREFIX)) {
      const file = decodeURIComponent(String(url).slice(ASSET_PREFIX.length));
      if (file !== path.basename(file) || !/\.(mp3|ogg|wav|m4a)$/i.test(file)) throw new Error('Pista de música no válida.');
      const hit = MUSIC_ASSET_DIRS.map((d) => path.join(d, file)).find((p) => fs.existsSync(p));
      if (!hit) throw new Error('La pista de música local ya no existe.');
      return hit;
    }
    const name = String(url).slice(MUSIC_SCHEME.length);
    if (!/^[a-z0-9_-]{4,80}\.(mp3|ogg|wav|m4a|flac)$/i.test(name)) throw new Error('Pista de música no válida.');
    const p = resolveSafeFile(this.cacheDir, name);
    if (!fs.existsSync(p)) throw new Error('La pista de música ya no está en la caché.');
    return p;
  }

  private async safeGet(rawUrl: string, timeoutMs: number): Promise<Response> {
    let current = rawUrl;
    for (let hop = 0; hop < 4; hop++) {
      const u = new URL(current);
      if (u.protocol !== 'https:' || u.username || u.password || (!hostAllowed(u.hostname) && u.hostname !== 'api.openverse.org')) {
        throw new Error(`Host de música no autorizado: ${u.hostname}`);
      }
      if (!this.opts.skipDnsCheck) await assertSafeResolvedUrl(u);
      const res = await this.fetcher(u.toString(), { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { accept: '*/*' } });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new Error('Redirección sin destino.');
        current = new URL(loc, u).toString();
        continue;
      }
      return res;
    }
    throw new Error('Demasiadas redirecciones.');
  }

  /** Elige y descarga una pista para el tono pedido. Devuelve null si no hay nada válido (el llamador usa la sintética). */
  async pick(mood?: string, opts: { timeoutMs?: number } = {}): Promise<{ pick: MusicPick | null; note: string }> {
    if (!this.opts.enabled) return { pick: null, note: 'Las fuentes públicas sin clave están desactivadas en el Gateway.' };
    const timeoutMs = opts.timeoutMs ?? 12_000;
    const moodKey = MOOD_QUERY[String(mood || '')] ? String(mood) : 'viral';
    const idx = this.readIndex();
    try {
      const found = new Map<string, OpenverseAudio>();
      for (const query of musicQueriesFor(moodKey)) {
        const res = await this.safeGet(buildOpenverseUrl(query), timeoutMs);
        if (!res.ok) {
          if (found.size) break; // con lo ya encontrado basta
          throw new Error(`Openverse HTTP ${res.status}`);
        }
        const data = (await res.json()) as { results?: OpenverseAudio[] };
        for (const c of selectCandidates(data.results || [])) if (instrumentalScore(c) >= 0 && !found.has(String(c.url))) found.set(String(c.url), c);
        if (found.size >= MIN_CHOICE) break;
      }
      const all = [...found.values()];
      const instrumental = all.filter((c) => instrumentalScore(c) > 0);
      const cands = instrumental.length ? instrumental : all;
      if (!cands.length) return this.fromCache(idx, moodKey, 'Openverse no devolvió pistas válidas (CC0/CC BY, 30 s–10 min).');
      // Variedad: evita repetir las últimas pistas usadas; entre las 5 primeras elige al azar.
      const fresh = cands.filter((c) => !this.recent.includes(String(c.id)));
      const pool = (fresh.length ? fresh : cands).slice(0, 5);
      for (const c of [...pool].sort(() => Math.random() - 0.5)) {
        const id = String(c.id || crypto.createHash('sha1').update(String(c.url)).digest('hex')).replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || crypto.randomUUID().slice(0, 8);
        const cached = idx[id];
        if (cached && fs.existsSync(path.join(this.cacheDir, cached.file))) {
          this.recent = [id, ...this.recent].slice(0, 8);
          return { pick: this.toPick(cached), note: 'Pista real reutilizada de la caché.' };
        }
        try {
          const file = await this.download(String(c.url), id, timeoutMs * 3);
          const entry = { file, credit: creditFor(c), title: String(c.title || ''), creator: String(c.creator || ''), license: licenseLabel(c.license, c.license_version) || '', source: String(c.source || c.provider || 'openverse'), landingUrl: c.foreign_landing_url, durationSec: typeof c.duration === 'number' ? Math.round(c.duration / 1000) : undefined, mood: moodKey, at: Date.now() };
          idx[id] = entry;
          this.writeIndex(idx);
          this.recent = [id, ...this.recent].slice(0, 8);
          return { pick: this.toPick(entry), note: `Pista real de ${entry.source} (${entry.license}).` };
        } catch {
          continue; // prueba el siguiente candidato
        }
      }
      return this.fromCache(idx, moodKey, 'No se pudo descargar ninguna pista candidata.');
    } catch (err) {
      return this.fromCache(idx, moodKey, `Openverse no disponible (${err instanceof Error ? err.message.slice(0, 80) : 'error'}).`);
    }
  }

  private fromCache(idx: CacheIndex, mood: string, why: string): { pick: MusicPick | null; note: string } {
    const all = Object.values(idx).filter((e) => fs.existsSync(path.join(this.cacheDir, e.file)));
    const same = all.filter((e) => e.mood === mood);
    const pool = same.length ? same : all;
    const fresh = pool.filter((x) => !this.recent.includes(path.parse(x.file).name));
    const e = (fresh.length ? fresh : pool)[Math.floor(Math.random() * (fresh.length || pool.length))];
    if (e) this.recent = [path.parse(e.file).name, ...this.recent].slice(0, 8);
    return e ? { pick: this.toPick(e), note: `${why} Uso una pista real guardada antes.` } : { pick: null, note: `${why} Uso la música sintética.` };
  }

  private toPick(e: CacheIndex[string]): MusicPick {
    return { url: `${MUSIC_SCHEME}${e.file}`, title: e.title, creator: e.creator, license: e.license, credit: e.credit, landingUrl: e.landingUrl, source: e.source, durationSec: e.durationSec };
  }

  private async download(url: string, id: string, timeoutMs: number): Promise<string> {
    const res = await this.safeGet(url, timeoutMs);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !/^audio\/|application\/octet-stream|application\/ogg/.test(ct)) throw new Error(`No es audio (${ct}).`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new Error('Pista demasiado grande.');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_BYTES || buf.byteLength < 20_000) throw new Error('Tamaño de pista no válido.');
    const ext = ct.includes('ogg') ? 'ogg' : ct.includes('wav') ? 'wav' : ct.includes('flac') ? 'flac' : ct.includes('mp4') || ct.includes('m4a') ? 'm4a' : 'mp3';
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const file = `${id}.${ext}`;
    fs.writeFileSync(resolveSafeFile(this.cacheDir, file), buf);
    return file;
  }
}
