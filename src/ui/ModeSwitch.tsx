// VFS_MODE_SWITCH_POLISHED
export type ProductMode = 'simple' | 'pro';

export const MODE_LABEL: Record<ProductMode, string> = {
  simple: 'Modo fácil',
  pro: 'Modo director'
};

export function ModeSwitch({
  mode,
  onChange,
  disabled = false
}: {
  mode: ProductMode;
  onChange: (m: ProductMode) => void;
  disabled?: boolean;
}) {
  const opt = (m: ProductMode) => (
    <button
      key={m}
      type="button"
      role="radio"
      aria-checked={mode === m}
      disabled={disabled}
      onClick={() => onChange(m)}
      title={
        m === 'simple'
          ? 'Creación guiada con IA en pocos pasos'
          : 'Dirección automatizada con IA, escenas, subtítulos, voz y personaje'
      }
      className={[
        'h-8 px-3 rounded-lg text-xs font-semibold transition-all duration-150 inline-flex items-center gap-1.5',
        disabled ? 'opacity-45 cursor-not-allowed text-vf-faint' : 'cursor-pointer',
        mode === m
          ? 'bg-vf-accent text-vf-on-accent shadow-sm shadow-vf-accent/30'
          : 'text-vf-subtle hover:text-vf-text hover:bg-white/[0.05]'
      ].join(' ')}
    >
      {MODE_LABEL[m]}
    </button>
  );
  return (
    <div
      role="radiogroup"
      aria-label="Modo de trabajo"
      className="flex items-center gap-1 bg-vf-card/90 p-1 rounded-xl border border-white/10 shadow-inner"
    >
      {opt('simple')}
      {opt('pro')}
    </div>
  );
}

export const PRODUCT_MODE_EVENT = 'vf:product-mode';
export function requestProductMode(mode: ProductMode): void {
  window.dispatchEvent(new CustomEvent<ProductMode>(PRODUCT_MODE_EVENT, { detail: mode }));
}
