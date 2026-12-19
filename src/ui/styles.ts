// VFS_MODERN_STUDIO_STYLES_COMPATIBLE
export function chip(active: boolean, disabled = false): string {
  return [
    'min-h-10 px-3.5 py-2 rounded-xl text-xs font-medium transition-all duration-150 border select-none inline-flex items-center justify-center gap-1.5',
    disabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer',
    active
      ? 'bg-vf-accent/20 text-vf-text border-vf-accent shadow-sm shadow-vf-accent/20 ring-1 ring-vf-accent/40'
      : 'bg-vf-card/75 text-vf-subtle border-white/10 hover:bg-vf-card hover:text-vf-text hover:border-white/25'
  ].join(' ');
}

export function optionCard(active: boolean): string {
  return [
    'text-left rounded-xl border p-3.5 transition-all duration-150 cursor-pointer',
    active
      ? 'border-vf-accent bg-vf-accent/15 text-vf-text shadow-sm ring-1 ring-vf-accent/35'
      : 'border-white/10 bg-vf-card/65 text-vf-subtle hover:bg-vf-card hover:text-vf-text hover:border-white/25'
  ].join(' ');
}

export function button(variant: 'primary' | 'secondary' | 'ghost' = 'secondary', off = false): string {
  const base =
    'min-h-10 px-3.5 py-2 rounded-xl text-xs font-medium transition-all duration-150 border inline-flex items-center justify-center gap-1.5 select-none';
  const state = off ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer';
  if (variant === 'primary') {
    return `${base} ${state} bg-vf-accent text-vf-on-accent border-vf-accent shadow-sm hover:opacity-95`;
  }
  if (variant === 'ghost') {
    return `${base} ${state} bg-transparent text-vf-subtle border-transparent hover:bg-vf-card/70 hover:text-vf-text`;
  }
  return `${base} ${state} bg-vf-card/80 text-vf-text border-white/15 hover:border-vf-accent/60 hover:bg-vf-card`;
}

export const chipClass = chip;
export const actionBtnClass = button('secondary', false);
export const surfaceCardClass =
  'rounded-2xl border border-white/10 bg-gradient-to-b from-vf-card/90 to-vf-card/55 p-4 shadow-sm backdrop-blur-sm';