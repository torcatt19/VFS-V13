import { useEffect, useReducer, useRef, useState } from 'react';
import { GatewayHttpError, gwFetch, normalizeGatewayBaseUrl, normalizeLicenseToken, type GatewayConfig } from '../studio/gatewayClient.ts';
import { initialControlRoom, parseSseFrames, reduceActivity, type ActivityEvent, type ControlRoomState } from '../studio/agentActivity.ts';

/** outdated = el Gateway responde pero aún no tiene la ruta (hay que reiniciarlo con la versión nueva). */
export type ActivityConnection = 'connecting' | 'live' | 'polling' | 'offline' | 'outdated' | 'no-license';

const POLL_MS = 3_000;
const RETRY_MS = 4_000;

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
 * si el stream falla dos veces seguidas, sondea GET /v1/agents/activity?after=N cada 3 s. Solo con la pestaña visible.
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
    let licenseRejected = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;
    const push = (events: ActivityEvent[]) => { if (events.length && !stopped) dispatch({ events, now: Date.now() }); };
    const wait = (ms: number, fn: () => void) => { timer = setTimeout(() => { if (!stopped) fn(); }, ms); };

    // Puesta al día: lo que pasó mientras la pestaña estaba oculta o antes de abrir el Studio.
    const catchUp = async (): Promise<boolean> => {
      try {
        const r = await gwFetch<{ ok: boolean; events: ActivityEvent[] }>({ baseUrl, token }, `/v1/agents/activity?after=${lastSeq.current}`, {}, 8_000);
        push(r.events ?? []);
        return true;
      } catch (err) {
        if (err instanceof GatewayHttpError && (err.status === 401 || err.status === 403)) { licenseRejected = true; if (!stopped) setConnection('no-license'); return false; }
        if (err instanceof GatewayHttpError && err.status === 404) { if (!stopped) setConnection('outdated'); return false; }
        if (!stopped) setConnection('offline');
        return false;
      }
    };

    const poll = async () => {
      if (stopped) return;
      const ok = await catchUp();
      if (stopped || licenseRejected) return;
      if (ok) setConnection('polling');
      wait(POLL_MS, () => void poll());
    };

    const stream = async () => {
      if (stopped) return;
      ctrl = new AbortController();
      try {
        const res = await fetch(`${baseUrl}/v1/agents/activity/stream`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream', ...(lastSeq.current ? { 'Last-Event-ID': String(lastSeq.current) } : {}) },
          signal: ctrl.signal,
          cache: 'no-store',
        });
        if (res.status === 401 || res.status === 403) { licenseRejected = true; setConnection('no-license'); return; }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        failures = 0;
        setConnection('live');
        const reader = res.body.getReader();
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
        if (stopped) return;
        throw new Error('stream cerrado');
      } catch {
        if (stopped) return;
        failures += 1;
        if (failures >= 2) { void poll(); return; }
        setConnection('offline');
        wait(RETRY_MS, () => void stream());
      }
    };

    // Arranque: ponerse al día y abrir el stream. Sin Gateway reintenta con calma; sin licencia no insiste.
    const boot = async () => {
      if (stopped) return;
      const ok = await catchUp();
      if (stopped || licenseRejected) return;
      if (ok) void stream();
      else wait(POLL_MS * 3, () => void boot());
    };
    setConnection('connecting');
    void boot();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ctrl?.abort();
    };
  }, [visible, baseUrl, token]);

  return { state, connection };
}
