// Inventario único: todo lo conectado (PC, APIs con clave y servicios web sin clave), con los mismos textos que la
// extensión y el userscript, porque vienen del Gateway (/v1/inventory). No consulta a ningún proveedor externo.
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, RefreshCw } from 'lucide-react';
import type { GatewayConfig } from '../../studio/gatewayClient.ts';
import { getInventory, type InventoryResponse, type InventoryState } from '../../studio/enginesClient.ts';
import { connectRemoteGpu, disconnectRemoteGpu, getRemoteGpu, type RemoteGpuStatus } from '../../studio/remoteGpuClient.ts';

const STATE_CLASS: Record<InventoryState, string> = {
  activo: 'text-vf-ok border-vf-ok/30 bg-vf-ok/10',
  disponible: 'text-vf-ok border-vf-ok/30 bg-vf-ok/10',
  configurado: 'text-vf-accent border-vf-accent/30 bg-vf-accent/10',
  bloqueado_gasto: 'text-vf-warn border-vf-warn/30 bg-vf-warn/10',
  sin_adaptador: 'text-vf-warn border-vf-warn/30 bg-vf-warn/10',
  falta_configurar: 'text-vf-faint border-white/[0.08] bg-vf-card',
  apagado: 'text-vf-faint border-white/[0.08] bg-vf-card',
  no_instalado: 'text-vf-danger border-vf-danger/30 bg-vf-danger/10',
};
const READY: InventoryState[] = ['activo', 'disponible', 'configurado'];

export function InventoryPanel({ gatewayConfig, online }: { gatewayConfig: GatewayConfig; online: boolean }) {
  const [inv, setInv] = useState<InventoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [onlyReady, setOnlyReady] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setInv(await getInventory(gatewayConfig));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer el inventario.');
    } finally {
      setLoading(false);
    }
  }, [gatewayConfig]);

  useEffect(() => {
    if (online) void load();
  }, [online, load]);

  if (!online) return null;
  const readyCount = inv ? READY.reduce((n, s) => n + (inv.totals[s] || 0), 0) : 0;
  const total = inv ? Object.values(inv.totals).reduce((a, b) => a + b, 0) : 0;

  return (
    <div className="rounded border border-white/[0.08] bg-vf-card/40" data-testid="vf-inventory">
      <div className="flex items-center justify-between px-2 py-1.5">
        <span className="text-vf-xs font-semibold text-vf-text">Todo lo conectado</span>
        <span className="flex items-center gap-2">
          {inv && <span className="font-mono text-vf-2xs text-vf-muted">{readyCount}/{total} listos</span>}
          <button type="button" onClick={() => void load()} aria-label="Actualizar inventario" className="text-vf-muted hover:text-vf-text cursor-pointer">
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          </button>
        </span>
      </div>
      {error && <p className="px-2 pb-1.5 text-vf-2xs text-vf-danger">{error}</p>}
      {inv && (
        <>
          <label className="flex items-center gap-1.5 px-2 pb-1 text-vf-2xs text-vf-muted cursor-pointer">
            <input type="checkbox" checked={onlyReady} onChange={(e) => setOnlyReady(e.target.checked)} />
            Solo lo que está listo
          </label>
          <div className="max-h-[320px] overflow-y-auto">
            {inv.groups.map((g) => {
              const items = onlyReady ? g.items.filter((i) => READY.includes(i.state)) : g.items;
              if (!items.length) return null;
              const ready = g.items.filter((i) => READY.includes(i.state)).length;
              const isOpen = openGroup === g.id;
              return (
                <div key={g.id} className="border-t border-white/[0.05]">
                  <button type="button" onClick={() => setOpenGroup(isOpen ? null : g.id)} className="w-full flex items-center justify-between px-2 py-1 text-vf-2xs text-vf-subtle hover:text-vf-text cursor-pointer">
                    <span className="flex items-center gap-1">{isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}{g.title}</span>
                    <span className="font-mono text-vf-muted">{ready}/{g.items.length}</span>
                  </button>
                  {isOpen && (
                    <ul className="px-2 pb-1.5 space-y-1">
                      {items.map((it) => (
                        <li key={it.id} title={it.detail} className="text-vf-2xs leading-snug">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-vf-text">
                              {it.name}
                              {typeof it.keys === 'number' && it.keys > 0 ? <span className="text-vf-muted"> · {it.keys} clave{it.keys > 1 ? 's' : ''}</span> : null}
                            </span>
                            <span className={`shrink-0 px-1 rounded border font-mono ${STATE_CLASS[it.state]}`}>{inv.labels.state[it.state]}</span>
                          </div>
                          <div className="text-vf-muted">
                            {inv.labels.where[it.where]} · {inv.labels.spend[it.spend]} · {it.modules.join(', ')}
                            {it.unguardedSpend ? <span className="text-vf-warn"> · sin control de gasto</span> : null}
                          </div>
                          {it.state !== 'activo' && it.state !== 'configurado' && it.state !== 'disponible' ? <div className="text-vf-faint">{it.detail}</div> : null}
                          {it.id === 'video_remote_gpu' ? <RemoteGpuConnect gatewayConfig={gatewayConfig} /> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
          <p className="px-2 py-1 border-t border-white/[0.05] text-vf-2xs text-vf-faint leading-snug">
            {inv.labels.note} Gasto: {inv.budget.allowPaid ? 'modo automático con IA habilitado' : 'modo automático con IA (0 USD)'}.
          </p>
        </>
      )}
    </div>
  );
}

/** Kaggle como segunda GPU: el cuaderno muestra un código; se pega aquí y VFS lo usa mientras el cuaderno siga en marcha. */
function RemoteGpuConnect({ gatewayConfig }: { gatewayConfig: GatewayConfig }) {
  const [st, setSt] = useState<RemoteGpuStatus | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try { setSt(await getRemoteGpu(gatewayConfig)); } catch { setSt(null); }
  }, [gatewayConfig]);
  useEffect(() => { void refresh(); }, [refresh]);
  const connect = async () => {
    setBusy(true); setMsg(null);
    try { const r = await connectRemoteGpu(gatewayConfig, code.trim()); setCode(''); setMsg(r.note || `Conectada: ${r.health?.gpu || r.host}.`); await refresh(); }
    catch (err) { setMsg(err instanceof Error ? err.message : 'No se pudo conectar.'); }
    finally { setBusy(false); }
  };
  return (
    <div className="mt-1 space-y-1 rounded border border-white/[0.06] p-1.5" data-testid="vf-remote-gpu">
      <div className={st?.connected ? 'text-vf-ok' : 'text-vf-muted'}>
        {st?.connected ? `● Conectada · ${st.health?.gpu || st.host} · responde en ${st.health?.ms ?? '?'} ms` : `○ Sin conexión${st?.health?.error ? ` · ${st.health.error}` : ''}`}
      </div>
      <div className="flex gap-1">
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Pega el código del cuaderno de Kaggle (vfsgpu1.…)" className="flex-1 min-w-0 rounded bg-black/30 border border-white/10 px-1.5 py-0.5 text-vf-2xs text-vf-text" />
        <button type="button" disabled={busy || code.trim().length < 10} onClick={() => void connect()} className="px-1.5 rounded border border-vf-accent/40 text-vf-accent disabled:opacity-40 cursor-pointer">{busy ? 'Comprobando…' : 'Conectar'}</button>
        <button type="button" onClick={() => void refresh()} className="px-1.5 rounded border border-white/10 text-vf-muted cursor-pointer" aria-label="Comprobar conexión"><RefreshCw className="w-3 h-3" /></button>
        {st?.source === 'codigo' ? <button type="button" onClick={() => void disconnectRemoteGpu(gatewayConfig).then(refresh)} className="px-1.5 rounded border border-white/10 text-vf-muted cursor-pointer">Quitar</button> : null}
      </div>
      {msg ? <div className="text-vf-faint">{msg}</div> : null}
      <div className="text-vf-faint">El cuaderno está en tools/kaggle-worker/vfs_gpu_kaggle.ipynb. Cada sesión gasta horas de tu cupo de GPU de Kaggle.</div>
    </div>
  );
}

// VFS_HIDE_PAID_INVENTORY
