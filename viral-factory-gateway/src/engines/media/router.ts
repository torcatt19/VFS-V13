import type { GatewayConfig } from '../../core/config.js';
import type { KeyPoolManager } from '../../core/key-pool.js';
import type { TtlCache } from '../../core/cache.js';
import { assertAllowedMediaProxyUrl, assertSafeResolvedUrl } from '../../core/security.js';
import { buildSmartStockQuery } from './query-smart.js';
import { archiveDocParts, archiveDownloadUrl, buildArchiveSearchUrl, pickArchiveMp4, type ArchiveDoc, type ArchiveFile } from './internet-archive.js';

export type MediaAssetType = 'video' | 'photo' | 'audio' | 'gif';

export interface UnifiedMediaItem {
  id: string;
  source: string;
  type: MediaAssetType;
  title: string;
  width: number;
  height: number;
  duration: number;
  previewUrl: string;
  downloadUrl: string;
  proxyUrl: string;
  author: string;
  license: string;
}

export interface MediaSearchParams {
  query: string;
  type?: MediaAssetType | 'all';
  aspect?: '9:16' | '16:9' | '1:1' | '4:5';
  sources?: string[];
  limit?: number;
  smartTranslate?: boolean;
}

export interface MediaSearchResponse {
  cached: boolean;
  query: string;
  originalQuery: string;
  total: number;
  sourcesQueried: string[];
  items: UnifiedMediaItem[];
}

class HttpProviderError extends Error {
  constructor(
    public readonly status: number,
    public readonly retryAfterSec: number | undefined,
    message: string
  ) {
    super(message);
    this.name = 'HttpProviderError';
  }
}

function parseRetryAfterSec(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export class MediaSearchEngine {
  constructor(
    private readonly config: GatewayConfig,
    private readonly keyPool: KeyPoolManager,
    private readonly cache: TtlCache<unknown>
  ) {}

  getHealth(): {
    enabled: boolean;
    status: 'online' | 'disabled';
    providers: Record<string, boolean>;
  } {
    if (!this.config.engines.media.enabled) {
      return { enabled: false, status: 'disabled', providers: {} };
    }
    return {
      enabled: true,
      status: 'online',
      providers: {
        pexels: this.keyPool.hasKeys('pexels'),
        pixabay: this.keyPool.hasKeys('pixabay'),
        coverr: this.keyPool.hasKeys('coverr'),
        unsplash: this.keyPool.hasKeys('unsplash'),
        freesound: this.keyPool.hasKeys('freesound'),
        giphy: this.keyPool.hasKeys('giphy'),
        publicArchives: this.config.engines.media.enablePublicArchives,
      },
    };
  }

  private proxyPath(downloadUrl: string): string {
    return `/v1/media/proxy?url=${encodeURIComponent(downloadUrl)}`;
  }

  private async searchPexels(
    query: string,
    type: MediaAssetType | 'all',
    aspect: '9:16' | '16:9' | '1:1' | '4:5'
  ): Promise<UnifiedMediaItem[]> {
    const orientation = aspect === '16:9' ? 'landscape' : aspect === '1:1' ? 'square' : 'portrait';
    const maxAttempts = Math.min(5, Math.max(1, this.keyPool.getStatus('pexels')[0]?.totalKeys || 1));
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('pexels');
      if (!acquired) return [];
      const items: UnifiedMediaItem[] = [];

      try {
        if (type === 'all' || type === 'video') {
          const res = await fetch(
            `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=${orientation}&per_page=8`,
            {
              headers: { Authorization: acquired.key },
              signal: AbortSignal.timeout(12_000),
            }
          );
          if (!res.ok) {
            throw new HttpProviderError(res.status, parseRetryAfterSec(res), `Pexels Video HTTP ${res.status}`);
          }
          const data = (await res.json()) as {
            videos?: Array<{
              id: number;
              url?: string;
              width?: number;
              height?: number;
              duration?: number;
              image?: string;
              user?: { name?: string };
              video_files?: Array<{
                link?: string;
                quality?: string;
                file_type?: string;
                width?: number;
                height?: number;
              }>;
            }>;
          };
          for (const v of data.videos || []) {
            const mp4Files = (v.video_files || []).filter(
              (f) => f.link && (!f.file_type || f.file_type.includes('mp4'))
            );
            mp4Files.sort((a, b) => {
              const wA = a.width || 0;
              const hA = a.height || 0;
              const wB = b.width || 0;
              const hB = b.height || 0;
              const hdA = wA >= 720 && wA <= 1920 ? 1 : 0;
              const hdB = wB >= 720 && wB <= 1920 ? 1 : 0;
              if (hdA !== hdB) return hdB - hdA;
              const areaA = wA * hA;
              const areaB = wB * hB;
              return areaB - areaA;
            });
            const pickedFile = mp4Files[0];
            if (!pickedFile?.link) continue;
            items.push({
              id: `pexels_vid_${v.id}`,
              source: 'pexels',
              type: 'video',
              title: v.url?.split('/').filter(Boolean).pop()?.replace(/-\d+$/, '').replace(/-/g, ' ') || `Pexels #${v.id}`,
              width: pickedFile.width || v.width || (aspect === '16:9' ? 1920 : 1080),
              height: pickedFile.height || v.height || (aspect === '16:9' ? 1080 : 1920),
              duration: v.duration || 6,
              previewUrl: v.image || '',
              downloadUrl: pickedFile.link,
              proxyUrl: this.proxyPath(pickedFile.link),
              author: v.user?.name || 'Pexels',
              license: 'Pexels License',
            });
          }
        }

        if (type === 'all' || type === 'photo') {
          const res = await fetch(
            `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&orientation=${orientation}&per_page=8`,
            {
              headers: { Authorization: acquired.key },
              signal: AbortSignal.timeout(12_000),
            }
          );
          if (!res.ok && items.length === 0) {
            throw new HttpProviderError(res.status, parseRetryAfterSec(res), `Pexels Photo HTTP ${res.status}`);
          }
          if (res.ok) {
            const data = (await res.json()) as {
              photos?: Array<{
                id: number;
                alt?: string;
                width?: number;
                height?: number;
                photographer?: string;
                src?: { original?: string; large2x?: string; large?: string; medium?: string };
              }>;
            };
            for (const p of data.photos || []) {
              const dl = p.src?.large2x || p.src?.large || p.src?.original;
              if (!dl) continue;
              items.push({
                id: `pexels_img_${p.id}`,
                source: 'pexels',
                type: 'photo',
                title: p.alt || `Pexels Photo #${p.id}`,
                width: p.width || 1080,
                height: p.height || 1920,
                duration: 3,
                previewUrl: p.src?.medium || p.src?.large || dl,
                downloadUrl: dl,
                proxyUrl: this.proxyPath(dl),
                author: p.photographer || 'Pexels',
                license: 'Pexels License',
              });
            }
          }
        }

        this.keyPool.recordSuccess('pexels', acquired.index);
        return items;
      } catch (err) {
        const status = err instanceof HttpProviderError ? err.status : 503;
        const retryAfter = err instanceof HttpProviderError ? err.retryAfterSec : undefined;
        this.keyPool.recordFailure('pexels', acquired.index, status, retryAfter);
      }
    }
    return [];
  }

  private async searchPixabay(query: string, type: MediaAssetType | 'all'): Promise<UnifiedMediaItem[]> {
    const maxAttempts = Math.min(5, Math.max(1, this.keyPool.getStatus('pixabay')[0]?.totalKeys || 1));
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('pixabay');
      if (!acquired) return [];
      const items: UnifiedMediaItem[] = [];

      try {
        if (type === 'all' || type === 'video') {
          const res = await fetch(
            `https://pixabay.com/api/videos/?key=${encodeURIComponent(acquired.key)}&q=${encodeURIComponent(query)}&per_page=8&safesearch=true`,
            { signal: AbortSignal.timeout(12_000) }
          );
          if (!res.ok) {
            throw new HttpProviderError(res.status, parseRetryAfterSec(res), `Pixabay Video HTTP ${res.status}`);
          }
          const data = (await res.json()) as {
            hits?: Array<{
              id: number;
              tags?: string;
              user?: string;
              duration?: number;
              videos?: {
                large?: { url?: string; width?: number; height?: number; thumbnail?: string };
                medium?: { url?: string; width?: number; height?: number; thumbnail?: string };
              };
            }>;
          };
          for (const h of data.hits || []) {
            const v = h.videos?.medium?.url ? h.videos.medium : h.videos?.large;
            if (!v?.url) continue;
            items.push({
              id: `pixabay_vid_${h.id}`,
              source: 'pixabay',
              type: 'video',
              title: h.tags || `Pixabay #${h.id}`,
              width: v.width || 1280,
              height: v.height || 720,
              duration: h.duration || 6,
              previewUrl: v.thumbnail || '',
              downloadUrl: v.url,
              proxyUrl: this.proxyPath(v.url),
              author: h.user || 'Pixabay',
              license: 'Pixabay Content License',
            });
          }
        }

        if (type === 'all' || type === 'photo') {
          const res = await fetch(
            `https://pixabay.com/api/?key=${encodeURIComponent(acquired.key)}&q=${encodeURIComponent(query)}&image_type=photo&per_page=8&safesearch=true`,
            { signal: AbortSignal.timeout(12_000) }
          );
          if (!res.ok && items.length === 0) {
            throw new HttpProviderError(res.status, parseRetryAfterSec(res), `Pixabay Photo HTTP ${res.status}`);
          }
          if (res.ok) {
            const data = (await res.json()) as {
              hits?: Array<{
                id: number;
                tags?: string;
                user?: string;
                imageWidth?: number;
                imageHeight?: number;
                webformatURL?: string;
                largeImageURL?: string;
              }>;
            };
            for (const h of data.hits || []) {
              const link = h.largeImageURL || h.webformatURL;
              if (!link) continue;
              items.push({
                id: `pixabay_img_${h.id}`,
                source: 'pixabay',
                type: 'photo',
                title: h.tags || `Pixabay Photo #${h.id}`,
                width: h.imageWidth || 1280,
                height: h.imageHeight || 720,
                duration: 3,
                previewUrl: h.webformatURL || link,
                downloadUrl: link,
                proxyUrl: this.proxyPath(link),
                author: h.user || 'Pixabay',
                license: 'Pixabay Content License',
              });
            }
          }
        }

        this.keyPool.recordSuccess('pixabay', acquired.index);
        return items;
      } catch (err) {
        const status = err instanceof HttpProviderError ? err.status : 503;
        const retryAfter = err instanceof HttpProviderError ? err.retryAfterSec : undefined;
        this.keyPool.recordFailure('pixabay', acquired.index, status, retryAfter);
      }
    }
    return [];
  }

  private async searchUnsplash(
    query: string,
    orientation: 'portrait' | 'landscape' | 'squarish'
  ): Promise<UnifiedMediaItem[]> {
    const maxAttempts = Math.min(5, Math.max(1, this.keyPool.getStatus('unsplash')[0]?.totalKeys || 1));
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('unsplash');
      if (!acquired) return [];
      const items: UnifiedMediaItem[] = [];
      try {
        const res = await fetch(
          `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&orientation=${orientation}&per_page=8`,
          {
            headers: { Authorization: `Client-ID ${acquired.key}` },
            signal: AbortSignal.timeout(12_000),
          }
        );
        if (!res.ok) {
          throw new HttpProviderError(res.status, parseRetryAfterSec(res), `Unsplash HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          results?: Array<{
            id: string;
            alt_description?: string;
            width: number;
            height: number;
            user?: { name?: string };
            urls?: { regular?: string; small?: string };
          }>;
        };
        for (const p of data.results || []) {
          const link = p.urls?.regular;
          if (!link) continue;
          items.push({
            id: `unsplash_${p.id}`,
            source: 'unsplash',
            type: 'photo',
            title: p.alt_description || `Unsplash ${p.id}`,
            width: p.width || 1080,
            height: p.height || 1350,
            duration: 3,
            previewUrl: p.urls?.small || link,
            downloadUrl: link,
            proxyUrl: this.proxyPath(link),
            author: p.user?.name || 'Unsplash',
            license: 'Unsplash License',
          });
        }
        this.keyPool.recordSuccess('unsplash', acquired.index);
        return items;
      } catch (err) {
        const status = err instanceof HttpProviderError ? err.status : 503;
        const retryAfter = err instanceof HttpProviderError ? err.retryAfterSec : undefined;
        this.keyPool.recordFailure('unsplash', acquired.index, status, retryAfter);
      }
    }
    return [];
  }

  private async searchCoverr(query: string): Promise<UnifiedMediaItem[]> {
    const maxAttempts = Math.min(5, Math.max(1, this.keyPool.getStatus('coverr')[0]?.totalKeys || 1));
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('coverr');
      if (!acquired) return [];
      const items: UnifiedMediaItem[] = [];
      try {
        const res = await fetch(
          `https://api.coverr.co/videos?query=${encodeURIComponent(query)}&urls=true&page_size=6`,
          { headers: { Authorization: `Bearer ${acquired.key}` }, signal: AbortSignal.timeout(12_000) }
        );
        if (!res.ok) {
          throw new HttpProviderError(res.status, parseRetryAfterSec(res), `Coverr HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          hits?: Array<{
            id: string;
            title?: string;
            duration?: number;
            poster?: string;
            urls?: { mp4?: string; mp4_preview?: string };
          }>;
        };
        for (const v of data.hits || []) {
          const link = v.urls?.mp4 || v.urls?.mp4_preview;
          if (!link) continue;
          items.push({
            id: `coverr_${v.id}`,
            source: 'coverr',
            type: 'video',
            title: v.title || `Coverr ${v.id}`,
            width: 1920,
            height: 1080,
            duration: v.duration || 8,
            previewUrl: v.poster || '',
            downloadUrl: link,
            proxyUrl: this.proxyPath(link),
            author: 'Coverr',
            license: 'Coverr Free License',
          });
        }
        this.keyPool.recordSuccess('coverr', acquired.index);
        return items;
      } catch (err) {
        const status = err instanceof HttpProviderError ? err.status : 503;
        const retryAfter = err instanceof HttpProviderError ? err.retryAfterSec : undefined;
        this.keyPool.recordFailure('coverr', acquired.index, status, retryAfter);
      }
    }
    return [];
  }

  private async searchFreesound(query: string): Promise<UnifiedMediaItem[]> {
    const maxAttempts = Math.min(5, Math.max(1, this.keyPool.getStatus('freesound')[0]?.totalKeys || 1));
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('freesound');
      if (!acquired) return [];
      const items: UnifiedMediaItem[] = [];
      try {
        const res = await fetch(
          `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(query)}&fields=id,name,duration,username,license,previews&page_size=8`,
          { headers: { Authorization: `Token ${acquired.key}` }, signal: AbortSignal.timeout(12_000) }
        );
        if (!res.ok) {
          throw new HttpProviderError(res.status, parseRetryAfterSec(res), `Freesound HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          results?: Array<{
            id: number;
            name?: string;
            duration?: number;
            username?: string;
            license?: string;
            previews?: { 'preview-hq-mp3'?: string; 'preview-lq-mp3'?: string };
          }>;
        };
        for (const s of data.results || []) {
          const link = s.previews?.['preview-hq-mp3'] || s.previews?.['preview-lq-mp3'];
          if (!link) continue;
          items.push({
            id: `freesound_${s.id}`,
            source: 'freesound',
            type: 'audio',
            title: s.name || `Freesound #${s.id}`,
            width: 0,
            height: 0,
            duration: Number((s.duration || 3).toFixed(1)),
            previewUrl: link,
            downloadUrl: link,
            proxyUrl: this.proxyPath(link),
            author: s.username || 'Freesound',
            license: s.license || 'Creative Commons',
          });
        }
        this.keyPool.recordSuccess('freesound', acquired.index);
        return items;
      } catch (err) {
        const status = err instanceof HttpProviderError ? err.status : 503;
        const retryAfter = err instanceof HttpProviderError ? err.retryAfterSec : undefined;
        this.keyPool.recordFailure('freesound', acquired.index, status, retryAfter);
      }
    }
    return [];
  }

  private async searchGiphy(query: string): Promise<UnifiedMediaItem[]> {
    const maxAttempts = Math.min(5, Math.max(1, this.keyPool.getStatus('giphy')[0]?.totalKeys || 1));
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('giphy');
      if (!acquired) return [];
      const items: UnifiedMediaItem[] = [];
      try {
        const res = await fetch(
          `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(acquired.key)}&q=${encodeURIComponent(query)}&limit=10&rating=pg-13`,
          { signal: AbortSignal.timeout(12_000) }
        );
        if (!res.ok) {
          throw new HttpProviderError(res.status, parseRetryAfterSec(res), `GIPHY HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          data?: Array<{
            id: string;
            title?: string;
            username?: string;
            images?: {
              fixed_height?: { url?: string; mp4?: string; width?: string; height?: string };
              original?: { url?: string; mp4?: string; width?: string; height?: string };
            };
          }>;
        };
        for (const g of data.data || []) {
          const preview = g.images?.fixed_height?.url || g.images?.original?.url;
          const dl = g.images?.original?.mp4 || g.images?.original?.url || preview;
          if (!preview || !dl) continue;
          items.push({
            id: `giphy_${g.id}`,
            source: 'giphy',
            type: 'gif',
            title: g.title || `GIPHY ${g.id}`,
            width: Number(g.images?.original?.width) || 480,
            height: Number(g.images?.original?.height) || 480,
            duration: 2.5,
            previewUrl: preview,
            downloadUrl: dl,
            proxyUrl: this.proxyPath(dl),
            author: g.username || 'GIPHY',
            license: 'GIPHY',
          });
        }
        this.keyPool.recordSuccess('giphy', acquired.index);
        return items;
      } catch (err) {
        const status = err instanceof HttpProviderError ? err.status : 503;
        const retryAfter = err instanceof HttpProviderError ? err.retryAfterSec : undefined;
        this.keyPool.recordFailure('giphy', acquired.index, status, retryAfter);
      }
    }
    return [];
  }

  private async searchPublicArchives(query: string, type: MediaAssetType | 'all'): Promise<UnifiedMediaItem[]> {
    if (!this.config.engines.media.enablePublicArchives) return [];
    const items: UnifiedMediaItem[] = [];
    const tasks: Array<Promise<void>> = [];

    if (type === 'all' || type === 'video') {
      tasks.push(
        (async () => {
          try {
            const res = await fetch(
              `https://images-api.nasa.gov/search?q=${encodeURIComponent(query)}&media_type=video`,
              { signal: AbortSignal.timeout(10_000) }
            );
            if (!res.ok) return;
            const d = (await res.json()) as {
              collection?: {
                items?: Array<{
                  data?: Array<{ nasa_id?: string; title?: string }>;
                  links?: Array<{ href?: string; render?: string }>;
                }>;
              };
            };
            for (const it of (d.collection?.items || []).slice(0, 3)) {
              const id = it.data?.[0]?.nasa_id;
              if (!id) continue;
              const assetRes = await fetch(`https://images-api.nasa.gov/asset/${encodeURIComponent(id)}`, {
                signal: AbortSignal.timeout(8000),
              }).catch(() => null);
              if (!assetRes?.ok) continue;
              const ad = (await assetRes.json()) as { collection?: { items?: Array<{ href?: string }> } };
              const mp4 = (ad.collection?.items || [])
                .map((x) => x.href || '')
                .find((u) => /\.mp4$/i.test(u));
              if (!mp4) continue;
              const httpsMp4 = mp4.replace(/^http:\/\//i, 'https://');
              items.push({
                id: `nasa_${id}`,
                source: 'nasa',
                type: 'video',
                title: it.data?.[0]?.title || id,
                width: 1280,
                height: 720,
                duration: 10,
                previewUrl: it.links?.find((l) => l.render === 'image')?.href || '',
                downloadUrl: httpsMp4,
                proxyUrl: this.proxyPath(httpsMp4),
                author: 'NASA',
                license: 'Public Domain',
              });
            }
          } catch {
            // ignore
          }
        })()
      );
    }

    if (type === 'all' || type === 'photo') {
      tasks.push(
        (async () => {
          try {
            const res = await fetch(
              `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=6&prop=imageinfo&iiprop=url|mime|size&format=json`,
              { signal: AbortSignal.timeout(10_000) }
            );
            if (!res.ok) return;
            const d = (await res.json()) as {
              query?: {
                pages?: Record<
                  string,
                  { pageid: number; title?: string; imageinfo?: Array<{ url?: string; mime?: string; width?: number; height?: number }> }
                >;
              };
            };
            for (const p of Object.values(d.query?.pages || {})) {
              const info = p.imageinfo?.[0];
              if (!info?.url || !/^image\/(jpeg|png|webp)$/i.test(info.mime || '')) continue;
              items.push({
                id: `wiki_${p.pageid}`,
                source: 'wikimedia',
                type: 'photo',
                title: String(p.title || '').replace(/^File:/, ''),
                width: info.width || 1080,
                height: info.height || 1080,
                duration: 3,
                previewUrl: info.url,
                downloadUrl: info.url,
                proxyUrl: this.proxyPath(info.url),
                author: 'Wikimedia Commons',
                license: 'CC / Public Domain',
              });
            }
          } catch {
            // ignore
          }
        })()
      );
    }

    // Internet Archive: vídeo real de dominio público / CC comercial (sin clave ni cupo).
    if (type === 'all' || type === 'video') {
      tasks.push(
        (async () => {
          try {
            const res = await fetch(buildArchiveSearchUrl(query, 16), { signal: AbortSignal.timeout(10_000) });
            if (!res.ok) return;
            const d = (await res.json()) as { response?: { docs?: ArchiveDoc[] } };
            const docs = (d.response?.docs || []).map(archiveDocParts).filter((x) => x.id && x.license).slice(0, 8);
            await Promise.all(docs.map(async (doc) => {
              const meta = await fetch(`https://archive.org/metadata/${encodeURIComponent(doc.id)}`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
              if (!meta?.ok) return;
              const m = (await meta.json()) as { files?: ArchiveFile[] };
              const f = pickArchiveMp4(m.files || []);
              if (!f?.name) return;
              const url = archiveDownloadUrl(doc.id, f.name);
              items.push({
                id: `ia_${doc.id}`,
                source: 'internet_archive',
                type: 'video',
                title: doc.title || doc.id,
                width: Number(f.width) || 1280,
                height: Number(f.height) || 720,
                duration: Math.round(Number(f.length) || 10),
                previewUrl: url,
                downloadUrl: url,
                proxyUrl: this.proxyPath(url),
                author: doc.creator,
                license: doc.license as string,
              });
            }));
          } catch {
            // fuente opcional: si falla, se ignora
          }
        })()
      );
    }

    await Promise.all(tasks);
    return items;
  }

  async search(params: MediaSearchParams): Promise<MediaSearchResponse> {
    if (!this.config.engines.media.enabled) {
      throw new Error('Motor 3 (Buscador de Medios) está desactivado.');
    }
    const rawQuery = String(params.query || '').trim();
    if (!rawQuery) throw new Error('Parámetro q (búsqueda) es obligatorio.');

    const type = params.type || 'all';
    const smart = params.smartTranslate !== false ? buildSmartStockQuery(rawQuery) : {
      valid: true,
      original: rawQuery,
      translated: rawQuery,
      tokens: rawQuery.split(/\s+/),
    };
    if (!smart.valid) {
      throw new Error(smart.reason || 'Búsqueda ambigua bloqueada.');
    }
    const query = smart.translated;

    const aspect = params.aspect || '9:16';
    const requestedSources =
      params.sources && params.sources.length > 0 && !params.sources.includes('all')
        ? params.sources
        : this.config.engines.media.defaultSources;
    const sources = requestedSources.map((s) => s.trim().toLowerCase()).filter(Boolean);
    const limit = Math.min(40, Math.max(1, params.limit || 20));

    const cacheKey = `media:${query.toLowerCase()}:${type}:${aspect}:${sources.join(',')}:${limit}`;
    const cached = this.cache.get(cacheKey) as MediaSearchResponse | undefined;
    if (cached) {
      return { ...cached, cached: true };
    }

    const orientUnsplash = aspect === '16:9' ? 'landscape' : aspect === '1:1' ? 'squarish' : 'portrait';
    const promises: Array<Promise<UnifiedMediaItem[]>> = [];
    const queried: string[] = [];

    if (sources.includes('pexels') && (type === 'all' || type === 'video' || type === 'photo')) {
      queried.push('pexels');
      promises.push(this.searchPexels(query, type, aspect));
    }
    if (sources.includes('pixabay') && (type === 'all' || type === 'video' || type === 'photo')) {
      queried.push('pixabay');
      promises.push(this.searchPixabay(query, type));
    }
    if (sources.includes('coverr') && (type === 'all' || type === 'video')) {
      queried.push('coverr');
      promises.push(this.searchCoverr(query));
    }
    if (sources.includes('unsplash') && (type === 'all' || type === 'photo')) {
      queried.push('unsplash');
      promises.push(this.searchUnsplash(query, orientUnsplash));
    }
    if (sources.includes('freesound') && (type === 'all' || type === 'audio')) {
      queried.push('freesound');
      promises.push(this.searchFreesound(query));
    }
    if (sources.includes('giphy') && (type === 'all' || type === 'gif')) {
      queried.push('giphy');
      promises.push(this.searchGiphy(query));
    }
    if (
      (type === 'all' || type === 'video' || type === 'photo') &&
      sources.some((s) => ['nasa', 'wikimedia', 'archive', 'public'].includes(s))
    ) {
      queried.push('public_archives');
      promises.push(this.searchPublicArchives(query, type));
    }

    const nested = await Promise.all(promises);
    const seen = new Set<string>();
    const collected: UnifiedMediaItem[] = [];
    for (const group of nested) {
      for (const item of group) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        collected.push(item);
      }
    }

    // Broad single-token fallback if multi-word query returned 0 results
    if (collected.length === 0 && smart.tokens.length > 1) {
      const broadToken = smart.tokens[0];
      const broadPromises: Array<Promise<UnifiedMediaItem[]>> = [];
      if (sources.includes('pexels') && (type === 'all' || type === 'video' || type === 'photo')) {
        broadPromises.push(this.searchPexels(broadToken, type, aspect));
      }
      if (sources.includes('pixabay') && (type === 'all' || type === 'video' || type === 'photo')) {
        broadPromises.push(this.searchPixabay(broadToken, type));
      }
      if (sources.includes('coverr') && (type === 'all' || type === 'video')) {
        broadPromises.push(this.searchCoverr(broadToken));
      }
      if (sources.includes('unsplash') && (type === 'all' || type === 'photo')) {
        broadPromises.push(this.searchUnsplash(broadToken, orientUnsplash));
      }
      if (sources.includes('freesound') && (type === 'all' || type === 'audio')) {
        broadPromises.push(this.searchFreesound(broadToken));
      }
      if (sources.includes('giphy') && (type === 'all' || type === 'gif')) {
        broadPromises.push(this.searchGiphy(broadToken));
      }
      const broadNested = await Promise.all(broadPromises);
      for (const group of broadNested) {
        for (const item of group) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          collected.push(item);
        }
      }
    }

    // Rank items by requested aspect fit and video priority (for dynamic visual storytelling)
    const scoreItem = (it: UnifiedMediaItem): number => {
      let score = it.type === 'video' ? 10 : 0;
      const w = it.width || 1080;
      const h = it.height || 1080;
      if (aspect === '9:16' || aspect === '4:5') {
        if (h > w) score += 6;
      } else if (aspect === '16:9') {
        if (w > h) score += 6;
      }
      if (it.source === 'pexels') score += 2;
      else if (it.source === 'pixabay' || it.source === 'coverr') score += 1;
      return score;
    };
    collected.sort((a, b) => scoreItem(b) - scoreItem(a));
    const items = collected.slice(0, limit);

    const response: MediaSearchResponse = {
      cached: false,
      query,
      originalQuery: rawQuery,
      total: items.length,
      sourcesQueried: queried,
      items,
    };

    this.cache.set(cacheKey, response, this.config.mediaCacheTtlMs);
    return response;
  }

  /** `limits` (miniaturas): corta por tamaño y tiempo mientras descarga y exige una imagen. Sin él, los límites de siempre. */
  async fetchProxiedAsset(rawUrl: string, limits?: { maxBytes: number; timeoutMs: number; imageOnly?: boolean }): Promise<{ buffer: Buffer; contentType: string }> {
    let target = await assertSafeResolvedUrl(assertAllowedMediaProxyUrl(rawUrl));

    const signal = limits ? AbortSignal.timeout(limits.timeoutMs) : undefined;

    for (let hops = 0; hops < 3; hops++) {
      const res = await fetch(target.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: signal ?? AbortSignal.timeout(45_000),
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) throw new Error('Redirección vacía en proxy de medios.');
        const nextUrl = new URL(location, target).toString();
        target = await assertSafeResolvedUrl(assertAllowedMediaProxyUrl(nextUrl));
        continue;
      }

      if (!res.ok) {
        throw new Error(`No se pudo descargar el recurso remoto (HTTP ${res.status}).`);
      }

      const contentLength = Number.parseInt(res.headers.get('content-length') || '0', 10);
      if (limits) {
        const type = res.headers.get('content-type') || '';
        if ((limits.imageOnly && !/^image\//i.test(type)) || contentLength > limits.maxBytes) {
          await res.body?.cancel().catch(() => undefined);
          throw new Error('La miniatura no es una imagen o pesa demasiado.');
        }
        const chunks: Buffer[] = [];
        let size = 0;
        // Salir del bucle por error cancela la descarga.
        for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
          size += chunk.byteLength;
          if (size > limits.maxBytes) throw new Error('La miniatura pesa demasiado.');
          chunks.push(Buffer.from(chunk));
        }
        return { buffer: Buffer.concat(chunks), contentType: type || 'application/octet-stream' };
      }
      const maxBytes = 150 * 1024 * 1024;
      if (contentLength > maxBytes) {
        throw new Error('El recurso excede el límite de 150 MB.');
      }

      const arr = await res.arrayBuffer();
      if (arr.byteLength > maxBytes) {
        throw new Error('El recurso excede el límite de 150 MB.');
      }

      return {
        buffer: Buffer.from(arr),
        contentType: res.headers.get('content-type') || 'application/octet-stream',
      };
    }

    throw new Error('Demasiadas redirecciones al descargar el recurso.');
  }
}
