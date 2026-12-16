import { DollarSign, ShieldCheck, X } from 'lucide-react';
import { formatUsd, type ClientCostEstimate } from '../studio/costEstimator.ts';

interface PaidActionConfirmModalProps {
  estimate: ClientCostEstimate | null;
  projectTitle: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function PaidActionConfirmModal({
  estimate,
  projectTitle,
  onCancel,
  onConfirm,
}: PaidActionConfirmModalProps) {
  if (!estimate) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="vf-cost-modal-title"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[420px] rounded-xl bg-vf-panel border border-white/[0.12] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-md bg-vf-warn/15 border border-vf-warn/35 flex items-center justify-center text-vf-warn">
              <DollarSign className="w-4 h-4" />
            </div>
            <div>
              <h2 id="vf-cost-modal-title" className="text-vf-base font-bold text-white">
                Confirmar acción con saldo real
              </h2>
              <p className="text-vf-xs text-vf-muted">
                Control de costos antes de llamar al proveedor
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            aria-label="Cerrar confirmación de costo"
            className="w-7 h-7 rounded-md hover:bg-white/[0.06] flex items-center justify-center text-vf-muted hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="p-3 rounded-lg bg-vf-card border border-white/[0.08] space-y-2">
            <p className="text-vf-sm font-semibold text-white">{estimate.label}</p>
            <p className="text-vf-xs text-vf-muted leading-relaxed">{estimate.detail}</p>

            <div className="pt-2 border-t border-white/[0.08] grid grid-cols-2 gap-2 text-vf-xs">
              <div>
                <span className="block text-vf-muted">Proveedor</span>
                <span className="font-semibold text-vf-text">{estimate.provider}</span>
              </div>
              <div className="text-right">
                <span className="block text-vf-muted">Costo estimado</span>
                <span className="font-mono text-vf-base font-bold text-vf-warn">
                  {formatUsd(estimate.estimatedUsd)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between px-3 py-2 rounded-md bg-vf-panel border border-white/[0.06] text-vf-xs">
            <span className="text-vf-muted truncate max-w-[220px]">
              Proyecto: <span className="text-vf-text">{projectTitle}</span>
            </span>
            <span className="font-mono text-vf-subtle shrink-0">
              {estimate.estimatedCredits} créditos
            </span>
          </div>

          <p className="text-vf-xs text-vf-muted flex items-start gap-1.5 leading-snug">
            <ShieldCheck className="w-3.5 h-3.5 text-vf-accent shrink-0 mt-0.5" />
            <span>
              El costo estimado quedará registrado en tu historial del Gateway (:8787) para que controles tu consumo por proyecto.
            </span>
          </p>
        </div>

        <div className="px-4 py-3 bg-vf-panel border-t border-white/[0.08] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 px-3 rounded-md border border-white/[0.12] bg-vf-card hover:bg-vf-raised text-vf-sm font-medium text-vf-text cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-8 px-3.5 rounded-md bg-vf-accent hover:bg-vf-accent-strong text-vf-on-accent text-vf-sm font-bold cursor-pointer"
          >
            Confirmar y ejecutar
          </button>
        </div>
      </div>
    </div>
  );
}
