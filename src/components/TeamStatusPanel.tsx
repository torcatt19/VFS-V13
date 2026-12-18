import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, X } from 'lucide-react';
import { getSystemCheck, type SystemCheckView } from '../studio/enginesClient.ts';
import { loadGatewayConfig } from '../studio/gatewayClient.ts';
import { button } from '../ui/styles.ts';

const LABEL: Record<string, string> = {
  ffmpeg: 'Montaje (FFmpeg)', ffprobe: 'Medición (FFprobe)', voices: 'Voces', stock: 'Vídeos de archivo',
  ai_text: 'IA de texto', ai_vision: 'IA con visión', ai_image: 'Imágenes IA', ai_video: 'Vídeo IA',
  characters: 'Personajes', radar: 'Radar (referencias ✓)', quota: 'Cupo de IA de hoy',
};
const DOT: Record<'ok' | 'warn' | 'fail', { cls: string; text: string }> = {
  ok: { cls: 'bg-emerald-400', text: 'Funciona' },
  warn: { cls: 'bg-amber-400', text: 'Atención' },
  fail: { cls: 'bg-red-500', text: 'Falla' },
};

interface Props { onClose: () => void }

/** Semáforos del equipo de agentes y sus herramientas. Se consulta al abrir; «Actualizar» salta la caché. Sin licencia muestra el aviso del Gateway tal cual. */
export function TeamStatusPanel({ onClose }: Props) {
  const [data, setData] = useState<SystemCheckView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const r = await getSystemCheck(loadGatewayConfig(), refresh);
      if (alive.current) setData(r);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'No se pudo consultar el estado del equipo.');
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);
  useEffect(() => { void load(false); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Portal al body: el header tiene backdrop-filter y recortaría un `fixed` a sus 56 px.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-16" role="dialog" aria-modal="true" aria-label="Estado del equipo" onClick={onClose}>
      <div className="w-[min(560px,92vw)] max-h-[80vh] overflow-auto rounded-xl border border-white/15 bg-vf-panel p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 className="text-vf-base font-bold text-white">Estado del equipo</h2>
          <div className="flex items-center gap-2">
            <button type="button" className={button('secondary', loading)} disabled={loading} onClick={() => void load(true)}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Actualizar
            </button>
            <button type="button" aria-label="Cerrar" className={button('ghost')} onClick={onClose}><X className="w-4 h-4" /></button>
          </div>
        </div>

        {loading && !data && <p className="text-vf-sm text-vf-muted">Revisando el equipo…</p>}
        {error && <p role="alert" className="text-vf-sm rounded-md border border-red-500/40 bg-red-500/10 text-red-300 px-3 py-2">{error}</p>}

        {data && (
          <>
            <p className="text-vf-sm text-vf-text mb-3" data-testid="team-summary">
              {data.summary} <span className="text-vf-muted text-vf-xs">({data.source === 'ai' ? 'resumen por IA' : 'resumen por reglas'})</span>
            </p>
            <ul className="space-y-2">
              {data.items.map((it) => {
                const d = DOT[it.status] ?? DOT.warn;
                return (
                  <li key={it.id} className="rounded-lg border border-white/10 bg-vf-card/60 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span className={`inline-block w-2.5 h-2.5 rounded-full ${d.cls}`} aria-label={d.text} title={d.text} />
                      <span className="text-vf-sm font-semibold text-vf-text">{LABEL[it.id] ?? it.id}</span>
                      <span className="text-vf-xs text-vf-muted ml-auto">{d.text}</span>
                    </div>
                    <p className="text-vf-xs text-vf-muted mt-1">{it.detail}</p>
                    {it.fix && <p className="text-vf-xs text-amber-300 mt-1">Qué hacer: {it.fix}</p>}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
