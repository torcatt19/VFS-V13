// «Mis vídeos»: los vídeos terminados que guarda el Gateway (los mismos en la pestaña :3000, en la extensión y tras
// cerrar todo), con ver y descargar. Lee GET /v1/render/jobs; no gasta créditos ni llama a proveedores.
import { useCallback, useEffect, useState } from 'react';
import { Download, Film, Loader2, Play, RefreshCw } from 'lucide-react';
import { gwFetch, type GatewayConfig } from '../../studio/gatewayClient.ts';
import { fetchVideoObjectUrl, resolveOutputUrl } from '../../studio/enginesClient.ts';
import { GatewayVideo } from './GatewayVideo.tsx';

interface FinishedJob {
  id: string;
  status: string;
  outputUrl?: string;
  createdAt: string;
  result?: { totalDurationSec?: number; sizeBytes?: number; archived?: boolean };
}

export function MyVideosPanel({ gatewayConfig, refreshKey = 0 }: { gatewayConfig: GatewayConfig; refreshKey?: number }) {
  const [jobs, setJobs] = useState<FinishedJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await gwFetch<{ ok: boolean; jobs?: FinishedJob[] }>(gatewayConfig, '/v1/render/jobs?kind=composition_export&limit=40', { method: 'GET' }, 10000);
      setJobs((res.jobs || []).filter((j) => j.status === 'completed' && j.outputUrl).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer la lista de vídeos.');
    } finally {
      setLoading(false);
    }
  }, [gatewayConfig]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function download(j: FinishedJob) {
    const url = resolveOutputUrl(gatewayConfig, j.outputUrl);
    if (!url) return;
    try {
      const blobUrl = await fetchVideoObjectUrl(gatewayConfig, url);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `viral-factory-${j.id}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo descargar.');
    }
  }

  return (
    <section aria-label="Mis vídeos" className="rounded-xl border border-white/10 bg-vf-card/40 p-3 space-y-2" data-testid="vf-my-videos">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold flex items-center gap-1.5"><Film className="w-4 h-4 text-vf-accent" aria-hidden />Mis vídeos</h2>
        <button type="button" onClick={() => void load()} aria-label="Actualizar mis vídeos" className="text-vf-muted hover:text-vf-text cursor-pointer">
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
        </button>
      </div>
      {error && <p className="text-xs text-vf-danger">{error}</p>}
      {jobs && jobs.length === 0 && <p className="text-xs text-vf-muted">Todavía no hay vídeos terminados.</p>}
      {jobs && jobs.length > 0 && (
        <ul className="space-y-2 max-h-[420px] overflow-y-auto">
          {jobs.map((j) => {
            const url = resolveOutputUrl(gatewayConfig, j.outputUrl);
            const when = new Date(j.createdAt).toLocaleString();
            const dur = j.result?.totalDurationSec ? `${Math.round(j.result.totalDurationSec)} s` : '';
            const size = j.result?.sizeBytes ? `${(j.result.sizeBytes / 1048576).toFixed(1)} MB` : '';
            return (
              <li key={j.id} className="rounded-lg border border-white/10 p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate">{when}{dur ? ` · ${dur}` : ''}{size ? ` · ${size}` : ''}</span>
                  <span className="flex gap-1.5 shrink-0">
                    <button type="button" onClick={() => setPlaying(playing === j.id ? null : j.id)} className="px-2 py-1 rounded border border-white/15 cursor-pointer" aria-label="Ver vídeo"><Play className="w-3.5 h-3.5" /></button>
                    <button type="button" onClick={() => void download(j)} className="px-2 py-1 rounded border border-vf-accent/50 text-vf-accent cursor-pointer" aria-label="Descargar vídeo"><Download className="w-3.5 h-3.5" /></button>
                  </span>
                </div>
                {j.result?.archived === false && <p className="text-[11px] text-vf-warn">Solo está en la carpeta temporal: descárgalo pronto.</p>}
                {playing === j.id && url && <GatewayVideo url={url} className="w-full rounded bg-black max-h-72" />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
