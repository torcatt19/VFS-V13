import { useEffect, useState } from 'react';
import { loadGatewayConfig, normalizeGatewayBaseUrl } from '../studio/gatewayClient.ts';
import { gatewayPath } from '../studio/directorMode.ts';

/** Archivos ya bajados: la vista previa, la línea de tiempo y la voz comparten la misma copia. */
const cache = new Map<string, Promise<string>>();
const MAX_CACHED = 40;

async function load(path: string): Promise<string> {
  const cfg = loadGatewayConfig();
  const res = await fetch(`${normalizeGatewayBaseUrl(cfg.baseUrl)}${path}`, { headers: cfg.token.trim() ? { Authorization: `Bearer ${cfg.token.trim()}` } : {}, credentials: 'omit' });
  if (!res.ok) throw new Error(res.status === 404 ? 'Este archivo ya no está en tu PC.' : res.status === 401 ? 'Falta la licencia: revísala en «Gateway local».' : `No se pudo abrir el archivo (HTTP ${res.status}).`);
  return URL.createObjectURL(await res.blob());
}

/** Dirección que el navegador puede abrir. Los archivos del Gateway piden la licencia en la cabecera, y un <video src> no puede enviarla (salían en negro). */
export function useGatewayMediaUrl(url: string | undefined): { src?: string; loading: boolean; error?: string } {
  const [state, setState] = useState<{ key?: string; src?: string; error?: string }>({});
  const cfg = loadGatewayConfig();
  const path = gatewayPath(url, normalizeGatewayBaseUrl(cfg.baseUrl));
  const key = path ? `${cfg.baseUrl}|${cfg.token}|${path}` : '';
  useEffect(() => {
    if (!path) return;
    let alive = true;
    let p = cache.get(key);
    if (!p) {
      p = load(path).catch((e) => { cache.delete(key); throw e; });
      cache.set(key, p);
      if (cache.size > MAX_CACHED) {
        const [oldKey, old] = cache.entries().next().value as [string, Promise<string>];
        cache.delete(oldKey);
        // Se suelta con margen: puede quedar una etiqueta usándolo todavía.
        void old.then((u) => window.setTimeout(() => URL.revokeObjectURL(u), 60_000)).catch(() => undefined);
      }
    }
    p.then((src) => { if (alive) setState({ key, src }); }, (e) => { if (alive) setState({ key, error: e instanceof Error ? e.message : 'No se pudo abrir el archivo.' }); });
    return () => { alive = false; };
  }, [key, path]);
  if (!path) return { src: url || undefined, loading: false };
  return state.key === key ? { src: state.src, error: state.error, loading: false } : { loading: true };
}

export function GatewayImage({ url, className, alt = '' }: { url: string; className?: string; alt?: string }) {
  const { src } = useGatewayMediaUrl(url);
  return src ? <img src={src} alt={alt} className={className} /> : <div className={className} aria-hidden />;
}
