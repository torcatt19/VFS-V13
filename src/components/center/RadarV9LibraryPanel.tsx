import { useState } from 'react';
import { BrainCircuit, Factory, RefreshCw, Trash2 } from 'lucide-react';
import { useRadarV9 } from '../../hooks/useRadarV9.ts';
import { averageCutPace } from '../../studio/radarV9Client.ts';
import type { StudioProject, StudioStep } from '../../studio/types.ts';

interface Props {
  onUpdateProject: (patch: Partial<StudioProject>) => void;
  onStepChange: (step: StudioStep) => void;
}

const PLATS = ['IG', 'TT', 'YT', 'FB', 'Web'];

function fmtSec(s: number): string {
  const v = Math.max(0, Math.round(Number(s) || 0));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
}

/**
 * Radar y ADN Viral (v9) dentro del Web Studio: muestra lo que la extensión aprendió del feed (vía Gateway :8787)
 * y deja marcar con ✓ qué fórmulas usan "2. Cerebro" (concepto/guion) y "3. Fábrica 0" (producción).
 */
export function RadarV9LibraryPanel({ onUpdateProject, onStepChange }: Props) {
  // Instancia secundaria: App ya consulta el Gateway; aquí solo se escucha y se actúa.
  const radar = useRadarV9(undefined, 0);
  const [confirmClear, setConfirmClear] = useState(false);
  const scan = radar.state?.scan || null;
  const library = radar.state?.library || [];
  const pace = averageCutPace(radar.state);

  return (
    <div className="space-y-2 rounded-md border border-vf-accent/30 bg-vf-panel p-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-vf-xs font-semibold text-vf-text">Radar y ADN Viral (v9) · desde la extensión</p>
        <button
          type="button"
          onClick={() => void radar.refresh()}
          className="h-6 px-2 rounded border border-white/[0.1] text-vf-2xs text-vf-muted hover:text-vf-text inline-flex items-center gap-1 cursor-pointer"
          title="Leer de nuevo el Gateway :8787"
        >
          <RefreshCw className={`w-3 h-3 ${radar.loading ? 'animate-spin' : ''}`} /> Actualizar
        </button>
      </div>

      {radar.error && <p className="text-vf-2xs text-vf-danger">Gateway :8787: {radar.error}</p>}

      {scan?.counters && (
        <table className="w-full text-vf-2xs">
          <thead>
            <tr className="text-vf-subtle">
              <th className="text-left font-semibold">Plataforma</th>
              <th className="text-left font-semibold">Vistos</th>
              <th className="text-left font-semibold">Interceptados</th>
            </tr>
          </thead>
          <tbody>
            {PLATS.map((p) => (
              <tr key={p} className="text-vf-muted">
                <td>{p}</td>
                <td>{scan.counters?.[p]?.seen ?? 0}</td>
                <td>{scan.counters?.[p]?.intercepted ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {scan && (
        <div className="space-y-1 text-vf-2xs text-vf-muted">
          {(scan.topOutliers || []).length > 0 && (
            <p>
              <span className="font-semibold text-vf-subtle">Rinden por encima de lo normal: </span>
              {(scan.topOutliers || []).slice(0, 4).map((o) => (o.ratio ? `${o.author} ×${o.ratio}` : `${o.author} (${o.outlierScore})`)).join(' · ')}
            </p>
          )}
          {(scan.trendingAudios || []).length > 0 && (
            <p>
              <span className="font-semibold text-vf-subtle">Audios tendencia: </span>
              {(scan.trendingAudios || []).slice(0, 4).map((a) => `${a.label} · ${a.count}`).join(' · ')} <span className="text-vf-faint">(añádelos desde la app al publicar)</span>
            </p>
          )}
          {(scan.hashtags || []).length > 0 && (
            <p>
              <span className="font-semibold text-vf-subtle">Hashtags: </span>
              {(scan.hashtags || []).slice(0, 8).map((h) => h.tag).join(' ')}
            </p>
          )}
        </div>
      )}

      <label className="flex items-center gap-2 text-vf-xs text-vf-text cursor-pointer">
        <input type="checkbox" checked={radar.useFormulas} onChange={(e) => radar.setUseFormulas(e.target.checked)} />
        Usar las fórmulas ✓ en «2. Cerebro» y «3. Fábrica 0» ({radar.activeRefs.length} activas)
      </label>

      {library.length === 0 ? (
        <p className="text-vf-2xs text-vf-muted">
          Aún no hay clips. En Instagram/TikTok/YouTube abre «📡 Radar v9», pulsa «Ver video en pantalla» y luego «Aprender ADN».
        </p>
      ) : (
        <div className="space-y-1 max-h-64 overflow-auto pr-1">
          {library.slice(0, 20).map((c) => (
            <div key={c.id} className="px-2 py-1.5 rounded bg-vf-card border border-white/[0.06] text-vf-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={c.useAsReference}
                  onChange={(e) => void radar.toggleReference(c.id, e.target.checked)}
                  title="Usar como referencia de fórmula"
                />
                <span className="font-semibold text-vf-text">{c.author}</span>
                <span className="text-vf-muted">
                  {c.platform} · {fmtSec(c.durationSec)}
                  {c.dna ? ` · ~${c.dna.cutPaceSec}s/corte` : ' · sin ADN'}
                  {c.dna?.transcript ? ' · transcrito' : ''}
                  {c.outlierRatio ? ` · ×${c.outlierRatio} lo normal` : c.views ? ` · ${c.views.toLocaleString('es-ES')} vistas` : ''}
                  {c.dataSource === 'red' ? ' · datos reales' : ''}
                </span>
              </label>
              {c.dna && (
                <p className="text-vf-2xs text-vf-muted mt-0.5">
                  {c.dna.hookType} · {c.dna.structure}
                  {c.hashtags?.length ? ` · ${c.hashtags.slice(0, 4).join(' ')}` : ''}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={radar.activeRefs.length === 0}
          onClick={() => {
            if (pace) onUpdateProject({ pacing: pace <= 2.2 ? 'fast' : pace >= 3.2 ? 'slow' : 'balanced' });
            onStepChange(2);
          }}
          className="h-7 px-2 rounded-md bg-vf-accent/15 border border-vf-accent/50 text-vf-accent text-vf-2xs font-semibold inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
          title="Ajusta el ritmo del proyecto al de las referencias y abre el paso de guion"
        >
          <BrainCircuit className="w-3 h-3" /> Llevar a 2. Cerebro{pace ? ` (~${pace}s/corte)` : ''}
        </button>
        <button
          type="button"
          disabled={radar.activeRefs.length === 0}
          onClick={() => onStepChange(3)}
          className="h-7 px-2 rounded-md bg-vf-card border border-white/[0.1] text-vf-text text-vf-2xs font-semibold inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
        >
          <Factory className="w-3 h-3" /> Ir a 3. Fábrica 0
        </button>
        <button
          type="button"
          onClick={() => {
            if (!confirmClear) {
              setConfirmClear(true);
              window.setTimeout(() => setConfirmClear(false), 4000);
              return;
            }
            setConfirmClear(false);
            void radar.clear();
          }}
          className="h-7 px-2 rounded-md border border-vf-danger/40 text-vf-danger text-vf-2xs font-semibold inline-flex items-center gap-1 cursor-pointer"
        >
          <Trash2 className="w-3 h-3" /> {confirmClear ? 'Pulsa otra vez para vaciar' : 'Limpiar biblioteca'}
        </button>
      </div>
    </div>
  );
}

/** Aviso compacto para "2. Cerebro" / "3. Fábrica 0": qué fórmulas del Radar v9 se aplicarán al generar. */
export function RadarV9FormulaBadge() {
  const radar = useRadarV9(undefined, 0);
  if (radar.activeRefs.length === 0) return null;
  return (
    <div className="px-2.5 py-2 rounded-md bg-vf-card border border-vf-accent/25 text-vf-xs text-vf-subtle">
      <label className="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" checked={radar.useFormulas} onChange={(e) => radar.setUseFormulas(e.target.checked)} />
        <span>
          <span className="font-mono text-vf-accent font-semibold">Fórmulas Radar v9:</span>{' '}
          {radar.activeRefs.length} referencia{radar.activeRefs.length === 1 ? '' : 's'} ✓ (
          {radar.activeRefs.slice(0, 3).map((r) => r.author).join(', ')}) {radar.useFormulas ? 'se aplican al guion y a la producción' : 'desactivadas'}
        </span>
      </label>
    </div>
  );
}
