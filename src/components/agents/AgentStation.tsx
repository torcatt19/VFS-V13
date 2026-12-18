import { AGENT_NAME, STATE_LABEL, type AgentId, type AgentState, type AgentView } from '../../studio/agentActivity.ts';

/** Luz de piloto de un agente: respira en reposo, late al pensar, anillo al trabajar, ámbar en reglas, rojo en error. */
export function AgentOrb({ agent, state, large = false }: { agent: AgentId; state: AgentState; large?: boolean }) {
  return <span className={`vfcr-orb vfcr-hue-${agent}${large ? ' vfcr-orb-lg' : ''}`} data-state={state} aria-hidden="true" />;
}

interface Props {
  agent: AgentId;
  view: AgentView;
  state: AgentState;
  selected: boolean;
  onSelect: (agent: AgentId) => void;
}

/** Estación de la sala: luz, nombre, estado y su última decisión. Al pulsarla se abren sus 10 últimas decisiones. */
export function AgentStation({ agent, view, state, selected, onSelect }: Props) {
  const meta = [view.provider, typeof view.ms === 'number' ? `${(view.ms / 1000).toFixed(1)} s` : ''].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      className={`vfcr-station vfcr-hue-${agent}`}
      aria-pressed={selected}
      aria-label={`${AGENT_NAME[agent]}: ${STATE_LABEL[state]}. Ver sus últimas decisiones`}
      onClick={() => onSelect(agent)}
    >
      <AgentOrb agent={agent} state={state} large />
      <span className="vfcr-st-name">{AGENT_NAME[agent]}</span>
      <span className="vfcr-st-state" data-state={state}>{STATE_LABEL[state]}</span>
      <span className="vfcr-st-last">{view.last || 'Sin actividad todavía.'}</span>
      {meta ? <span className="vfcr-st-meta">{meta}</span> : null}
    </button>
  );
}
