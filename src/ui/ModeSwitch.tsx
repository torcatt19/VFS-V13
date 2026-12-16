// Interruptor único de modo para todo el producto: Modo fácil / Modo director.
export type ProductMode = 'simple' | 'pro';

export const MODE_LABEL: Record<ProductMode, string> = { simple: 'Modo fácil', pro: 'Modo director' };

export function ModeSwitch({ mode, onChange, disabled = false }: { mode: ProductMode; onChange: (m: ProductMode) => void; disabled?: boolean }) {
  const opt = (m: ProductMode) => (
    <button
      key={m}
      type="button"
      role="radio"
      aria-checked={mode === m}
      disabled={disabled}
      onClick={() => onChange(m)}
      title={m === 'simple' ? 'Crear un vídeo con pocos pasos: el director decide el resto' : 'Editor completo: escenas, motores, agentes y configuración técnica'}
      className={`h-7 px-2.5 rounded text-vf-xs font-semibold transition-colors ${disabled ? 'cursor-not-allowed text-vf-faint' : 'cursor-pointer'} ${
        mode === m ? 'bg-vf-accent text-vf-on-accent' : 'text-vf-muted hover:text-vf-text'
      }`}
    >
      {MODE_LABEL[m]}
    </button>
  );
  return (
    <div role="radiogroup" aria-label="Modo de trabajo" className="flex items-center bg-vf-card p-0.5 rounded-vf border border-white/[0.08]">
      {opt('simple')}
      {opt('pro')}
    </div>
  );
}

/** Evento único para cambiar de modo desde cualquier módulo (sin pasar props por toda la app). Lo escucha App.tsx. */
export const PRODUCT_MODE_EVENT = 'vf:product-mode';
export function requestProductMode(mode: ProductMode): void {
  window.dispatchEvent(new CustomEvent<ProductMode>(PRODUCT_MODE_EVENT, { detail: mode }));
}
