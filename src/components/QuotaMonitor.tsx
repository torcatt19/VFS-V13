import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge } from 'lucide-react';
import { loadGatewayConfig } from '../studio/gatewayClient.ts';
import { getQuotas } from '../studio/enginesClient.ts';
import { quotaReset, quotaShort, type QuotaView } from '../studio/directorMode.ts';

const DOT: Record<QuotaView['level'], string> = { ok: 'bg-emerald-400', low: 'bg-amber-400', out: 'bg-red-500', unknown: 'bg-white/25' };
const WORD: Record<QuotaView['level'], string> = { ok: 'disponible', low: 'queda poco', out: 'sin confirmar', unknown: 'sin datos' };

/** Medidor de cupos estimados. El freno real de render depende de CPU, disco y respuesta del proveedor. */
export function QuotaMonitor({ online }: { online: boolean }) {
  const [items, setItems] = useState<QuotaView[]>([]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const refresh = useCallback(() => { getQuotas(loadGatewayConfig()).then(setItems).catch(() => setItems([])); }, []);
  useEffect(() => {
    if (!online) { setItems([]); return; }
    refresh();
    const t = window.setInterval(() => { if (!document.hidden) refresh(); }, 30_000);
    return () => window.clearInterval(t);
  }, [online, refresh]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  if (!items.length) return null;
  const video = items.find((q) => q.id === 'video');
  return (
    <div ref={box} className="relative" data-testid="quota-monitor">
      <button
        type="button"
        onClick={() => { if (!open) refresh(); setOpen((v) => !v); }}
        aria-expanded={open}
        aria-label={`Cupos de IA: ${items.map((q) => `${q.label} ${WORD[q.level]}`).join(', ')}`}
        title="Cupos estimados de IA (freno real por CPU/disco)"
        className="h-8 px-2 rounded-md border border-white/[0.1] bg-vf-card hover:bg-vf-raised text-vf-xs font-medium text-vf-text flex items-center gap-1.5 cursor-pointer"
      >
        <Gauge className="w-3.5 h-3.5 text-vf-accent" aria-hidden />
        {video && <span className="tabular-nums whitespace-nowrap"><span className="hidden xl:inline">Vídeo IA </span>{quotaShort(video)}</span>}
        <span className="flex gap-1" aria-hidden>{items.map((q) => <span key={q.id} className={`w-1.5 h-1.5 rounded-full ${DOT[q.level]}`} />)}</span>
      </button>
      {open && (
        <div role="dialog" aria-label="Cupos de IA" className="absolute right-0 top-9 z-50 w-[300px] rounded-lg bg-vf-panel border border-white/[0.12] shadow-2xl p-3 space-y-2.5">
          <p className="text-vf-sm font-semibold text-white">Cupos estimados de hoy</p>
          {items.map((q) => (
            <div key={q.id} className="text-vf-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-vf-text"><span className={`w-1.5 h-1.5 rounded-full ${DOT[q.level]}`} aria-hidden />{q.label}</span>
                <span className="text-vf-subtle tabular-nums">{q.left !== undefined ? `${quotaShort(q)} de ${q.limit} ${q.unit ?? ''}` : WORD[q.level]}</span>
              </div>
              {q.left !== undefined && q.limit ? <div className="h-1 rounded-full bg-white/10 overflow-hidden"><div className={`h-full ${DOT[q.level]}`} style={{ width: `${Math.min(100, (q.left / q.limit) * 100)}%` }} /></div> : null}
              <p className="text-vf-2xs text-vf-muted">{[q.left !== undefined && q.left < (q.limit ?? 0) ? quotaReset(q.resetAt) : '', q.note].filter(Boolean).join('. ')}</p>
            </div>
          ))}
          <p className="text-vf-2xs text-vf-muted border-t border-white/[0.08] pt-2">El motor no se corta solo por la barra; frena por CPU, disco libre o error real del proveedor.</p>
        </div>
      )}
    </div>
  );
}