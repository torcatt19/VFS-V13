import { useEffect, useReducer, useRef, useState } from 'react';
import { GatewayHttpError, gwFetch, normalizeGatewayBaseUrl, normalizeLicenseToken, type GatewayConfig } from '../studio/gatewayClient.ts';
import {
  activityStreamHeaders, initialControlRoom, outcomeFromStatus, parseSseFrames, planConnection, reduceActivity,
  type ActivityConnection, type ActivityEvent, type ConnectionMode, type ControlRoomState, type FetchOutcome,
} from '../studio/agentActivity.ts';

export type { ActivityConnection };

function reducer(s: ControlRoomState, a: { events: ActivityEvent[]; now: number }): ControlRoomState {
  let next = s;
  for (const e of a.events) next = reduceActivity(next, e, a.now);
  return next;
}

function useTabVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== 'hidden');
    // Algunos contenedores (vistas incrustadas) no emiten visibilitychange: se comprueba también al enfocar y cada 5 s.
    const t = window.setInterval(on, 5_000);
    document.addEventListener('visibilitychange', on);
    window.addEventListener('focus', on);
    on();
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', on); window.removeEventListener('focus', on); };
  }, []);
  return visible;
}

/**
 * Actividad en vivo de los agentes. Stream SSE leído con fetch (la licencia va en «Authorization», nunca en la URL);
 * si el stream falla dos veces seguidas, sondea ?after=N cada 3 s y reintenta el stream cada 30 s. Las decisiones están en
 * planConnection (pura). Solo con la pestaña visible.
 */
export function useAgentActivity(cfg: GatewayConfig): { state: ControlRoomState; connection: ActivityConnection } {
  const [state, dispatch] = useReducer(reducer, initialControlRoom);
  const [connection, setConnection] = useState<ActivityConnection>('connecting');
  const visible = useTabVisible();
  const lastSeq = useRef(0);
  lastSeq.current = state.lastSeq;
  const baseUrl = normalizeGatewayBaseUrl(cfg.baseUrl);
  const token = normalizeLicenseToken(cfg.token);

  useEffect(() => {
    if (!visible) return;
    if (!token) { setConnection('no-license'); return; }
    let stopped = false;
    let failures = 0;
    let current: ActivityConnection = 'connecting';
    let lastStreamTry = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;
    const push = (events: ActivityEvent[]) => { if (events.length && !stopped) dispatch({ events, now: Date.now() }); };
    const show = (c: ActivityConnection) => { current = c; if (!stopped) setConnection(c); };

    // Puesta al día con ?after=N (también cubre lo perdido entre un corte del stream y su reapertura).
    const catchUp = async (): Promise<FetchOutcome> => {
      try {
        const r = await gwFetch<{ ok: boolean; events: ActivityEvent[] }>({ baseUrl, token }, `/v1/agents/activity?after=${lastSeq.current}`, {}, 8_000);
        push(r.events ?? []);
        return 'ok';
      } catch (err) {
        return outcomeFromStatus(err instanceof GatewayHttpError ? err.status : undefined);
      }
    };

    /** Aplica la decisión pura y programa el siguiente intento. */
    const step = (mode: ConnectionMode, outcome: FetchOutcome) => {
      if (stopped) return;
      const plan = planConnection({ mode, outcome, failures, sinceStreamTryMs: Date.now() - lastStreamTry, current });
      failures = plan.failures;
      show(plan.connection);
      if (plan.next === 'stop') return;
      const run = plan.next === 'boot' ? boot : plan.next === 'poll' ? poll : stream;
      timer = setTimeout(() => { if (!stopped) void run(); }, plan.delayMs);
    };

    const boot = async () => step('boot', await catchUp());
    const poll = async () => step('poll', await catchUp());

    const stream = async () => {
      if (stopped) return;
      lastStreamTry = Date.now();
      ctrl = new AbortController();
      let outcome: FetchOutcome = 'network';
      try {
        const res = await fetch(`${baseUrl}/v1/agents/activity/stream`, { headers: activityStreamHeaders(token), signal: ctrl.signal, cache: 'no-store' });
        outcome = outcomeFromStatus(res.status);
        if (outcome === 'ok' && !res.body) outcome = 'network';
        if (outcome === 'ok') {
          const plan = planConnection({ mode: 'stream', outcome: 'ok', failures, sinceStreamTryMs: 0, current });
          failures = plan.failures;
          show(plan.connection);
          void catchUp(); // lo ocurrido antes de abrir; el seq repetido se descarta
          const reader = res.body!.getReader();
          const dec = new TextDecoder();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done || stopped) break;
            buf += dec.decode(value, { stream: true });
            const parsed = parseSseFrames(buf);
            buf = parsed.rest;
            push(parsed.events);
          }
          outcome = 'network'; // el stream se cerró: se trata como un corte
        }
      } catch {
        outcome = 'network';
      }
      step('stream', outcome);
    };

    show('connecting');
    void boot();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ctrl?.abort();
    };
  }, [visible, baseUrl, token]);

  return { state, connection };
}
