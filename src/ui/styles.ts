// Viral Factory Studio — estilos de componentes compartidos (una sola definición para todo el Studio).
// Usa los tokens de src/index.css (@theme). Si cambia el aspecto de un botón, se cambia AQUÍ y cambia en toda la app.

/** Botón/chip seleccionable (pestañas, opciones, filtros). `off` = deshabilitado visualmente. */
export const chip = (active: boolean, off = false) =>
  `min-h-11 px-3 rounded-vf border text-sm font-medium transition-colors ${
    off
      ? 'border-white/10 bg-vf-card text-vf-faint cursor-not-allowed'
      : active
        ? 'border-vf-accent bg-vf-accent/20 text-vf-text shadow-[0_0_0_1px_rgba(139,92,246,0.35)] cursor-pointer'
        : 'border-white/15 bg-vf-card text-vf-text hover:border-white/30 cursor-pointer'
  }`;

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
/** Botón de acción. primary = la acción principal de la pantalla (una sola por vista). */
export const button = (variant: ButtonVariant = 'secondary', off = false, size: 'sm' | 'md' = 'md') => {
  const base = `${size === 'sm' ? 'h-8 px-3 text-vf-sm' : 'min-h-11 px-4 text-sm'} inline-flex items-center justify-center gap-1.5 rounded-vf font-semibold transition-colors`;
  if (off) return `${base} border border-white/10 bg-vf-card text-vf-faint cursor-not-allowed`;
  switch (variant) {
    case 'primary': return `${base} vf-grad-primary shadow-[0_6px_20px_rgba(139,92,246,0.35)] hover:brightness-110 cursor-pointer`;
    case 'danger': return `${base} border border-vf-danger/50 bg-vf-danger/10 text-vf-danger hover:bg-vf-danger/20 cursor-pointer`;
    case 'ghost': return `${base} text-vf-muted hover:text-vf-text hover:bg-white/5 cursor-pointer`;
    default: return `${base} border border-white/15 bg-vf-card text-vf-text hover:border-white/30 cursor-pointer`;
  }
};

/** Tarjeta seleccionable (opciones grandes del Modo fácil). */
export const optionCard = (active: boolean) =>
  `text-left rounded-vf-lg border p-3 min-h-16 cursor-pointer transition-colors ${active ? 'border-vf-accent bg-vf-accent/10' : 'border-white/15 bg-vf-card hover:border-white/30'}`;

/** Panel / contenedor de sección. */
export const panel = 'rounded-vf-lg border border-vf-accent/15 bg-vf-panel/80 backdrop-blur';
/** Campo de formulario (input, select, textarea). */
export const field = 'w-full rounded-vf border border-white/15 bg-vf-card px-3 py-2 text-sm text-vf-text placeholder:text-vf-faint focus:border-vf-accent focus:outline-none';
/** Etiqueta de campo. */
export const label = 'block text-vf-xs font-medium text-vf-muted mb-1';

export type Tone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';
/** Píldora de estado (en línea, error, gratis, de pago…): los mismos colores en todo el producto. */
export const pill = (tone: Tone = 'neutral') => {
  const t = {
    ok: 'border-vf-ok/40 bg-vf-ok/10 text-vf-ok',
    warn: 'border-vf-warn/40 bg-vf-warn/10 text-vf-warn',
    danger: 'border-vf-danger/40 bg-vf-danger/10 text-vf-danger',
    info: 'border-vf-info/40 bg-vf-info/10 text-vf-info',
    neutral: 'border-white/15 bg-white/5 text-vf-subtle',
  }[tone];
  return `inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-vf-2xs font-semibold ${t}`;
};

/** Aviso/notificación (toast y mensajes en paneles). */
export const notice = (tone: Exclude<Tone, 'neutral'> | 'neutral' = 'neutral') =>
  `rounded-vf border px-3.5 py-2 text-vf-sm font-medium shadow-vf ${
    tone === 'danger' ? 'bg-vf-danger/15 border-vf-danger/45 text-vf-text' : tone === 'warn' ? 'bg-vf-warn/10 border-vf-warn/40 text-vf-text' : tone === 'ok' ? 'bg-vf-ok/10 border-vf-ok/40 text-vf-text' : 'bg-vf-panel border-vf-accent/35 text-vf-text'
  }`;
