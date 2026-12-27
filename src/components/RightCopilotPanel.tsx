import { useState } from 'react';
import {
  Flame,
  Palette,
  Scissors,
  Send,
  Sparkles,
  Volume2,
  Zap,
} from 'lucide-react';
import type { CopilotMessage, CopilotQuickActionId } from '../studio/types.ts';

interface RightCopilotPanelProps {
  messages: CopilotMessage[];
  busy: boolean;
  onQuickAction: (actionId: CopilotQuickActionId) => void;
  onSendPrompt: (text: string) => void;
  onClose: () => void;
}

const QUICK_ACTIONS: Array<{
  id: CopilotQuickActionId;
  label: string;
  icon: typeof Scissors;
}> = [
  { id: 'shorten_intro', label: 'Acorta la intro', icon: Scissors },
  { id: 'faster_pace', label: 'Ritmo más dinámico (2–3s)', icon: Zap },
  { id: 'change_style', label: 'Cambia el estilo visual', icon: Palette },
  { id: 'stronger_hook', label: 'Refuerza el gancho', icon: Flame },
  { id: 'add_sfx_cuts', label: 'Añade SFX en cortes', icon: Volume2 },
];

export function RightCopilotPanel({
  messages,
  busy,
  onQuickAction,
  onSendPrompt,
  onClose,
}: RightCopilotPanelProps) {
  const [draft, setDraft] = useState('');

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned || busy) return;
    onSendPrompt(cleaned);
    setDraft('');
  }

  return (
    <aside className="w-[276px] xl:w-[292px] shrink-0 bg-vf-panel border-l border-white/[0.08] flex flex-col min-h-0">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-white/[0.08] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-vf-accent" />
          <h2 className="text-vf-base font-bold text-white">Copiloto de Edición</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="Ocultar el copiloto" title="Ocultar" className="w-7 h-7 rounded text-vf-muted hover:text-white hover:bg-white/10 cursor-pointer">×</button>
      </div>

      {/* Quick 1-Click Creator Buttons */}
      <div className="p-3 border-b border-white/[0.08] space-y-1.5 shrink-0">
        <p className="text-vf-xs font-medium text-vf-muted mb-1">
          Ajustes rápidos en 1 clic
        </p>
        {QUICK_ACTIONS.map((action) => {
          const Icon = action.icon;
          return (
            <button
              key={action.id}
              type="button"
              disabled={busy}
              onClick={() => onQuickAction(action.id)}
              className="w-full h-8 px-2.5 rounded-md bg-vf-card hover:bg-vf-raised border border-white/[0.08] hover:border-vf-accent/50 text-left text-vf-sm font-medium text-vf-text flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Icon className="w-3.5 h-3.5 text-vf-accent shrink-0" />
              <span className="truncate">{action.label}</span>
            </button>
          );
        })}
      </div>

      {/* Activity & Conversation Feed */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 min-h-0">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`rounded-md px-2.5 py-2 text-vf-sm leading-relaxed ${
              msg.role === 'user'
                ? 'bg-vf-accent/12 border border-vf-accent/25 text-vf-text ml-4'
                : 'bg-vf-card border border-white/[0.07] text-vf-subtle mr-2'
            }`}
          >
            <p>{msg.text}</p>
            {msg.appliedSummary && (
              <p className="mt-1.5 pt-1.5 border-t border-white/[0.08] text-vf-xs text-vf-accent font-medium">
                Aplicado: {msg.appliedSummary}
              </p>
            )}
          </div>
        ))}
      </div>

      {/* Plain-Language Prompt Input */}
      <form onSubmit={handleSubmit} className="p-3 border-t border-white/[0.08] shrink-0">
        <label htmlFor="vf-copilot-input" className="sr-only">
          Pide un cambio al copiloto
        </label>
        <div className="flex gap-1.5">
          <input
            id="vf-copilot-input"
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ej: Haz la escena 1 más corta..."
            className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text placeholder:text-vf-faint focus:outline-none focus:border-vf-accent"
          />
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            aria-label="Enviar orden al copiloto"
            className="h-8 w-8 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:bg-white/10 disabled:text-vf-faint text-vf-on-accent flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
      </form>
    </aside>
  );
}
