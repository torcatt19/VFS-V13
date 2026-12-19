import { useCallback, useEffect, useRef, useState } from 'react';
import { loadGatewayConfig, type GatewayConfig } from '../studio/gatewayClient.ts';
import {
  RADAR_V9_LOCAL_CACHE_KEY,
  RADAR_V9_USE_FORMULAS_KEY,
  activeReferences,
  clearRadarV9,
  fetchRadarV9State,
  setRadarV9Reference,
  type RadarV9Clip,
  type RadarV9Response,
  type RadarV9State,
} from '../studio/radarV9Client.ts';

export interface RadarV9Snapshot {
  state: RadarV9State | null;
  promptBlock: string;
  activeRefs: RadarV9Clip[];
  useFormulas: boolean;
  error: string;
  loading: boolean;
  lastFetchedAt: number;
}

export const RADAR_V9_EVENT = 'vf:radar-v9-studio-updated';

function readCache(): RadarV9Response | null {
  try {
    return JSON.parse(window.localStorage.getItem(RADAR_V9_LOCAL_CACHE_KEY) || 'null');
  } catch {
    return null;
  }
}

function readUseFormulas(): boolean {
  try {
    return window.localStorage.getItem(RADAR_V9_USE_FORMULAS_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * Estado del Radar v9 compartido por todo el Studio. Sondea el Gateway cada 12 s (y al volver a la pestaña),
 * guarda una copia en localStorage y avisa con el evento `vf:radar-v9-studio-updated` para que cualquier panel
 * (Radar, 2. Cerebro, 3. Fábrica 0, modo fácil) use las mismas referencias.
 */
export function useRadarV9(cfgOverride?: GatewayConfig, pollMs = 12000) {
  const cached = typeof window !== 'undefined' ? readCache() : null;
  const [snap, setSnap] = useState<RadarV9Snapshot>(() => ({
    state: cached?.state || null,
    promptBlock: cached?.promptBlock || '',
    activeRefs: activeReferences(cached?.state || null),
    useFormulas: typeof window !== 'undefined' ? readUseFormulas() : true,
    error: '',
    loading: false,
    lastFetchedAt: 0,
  }));
  const cfgRef = useRef<GatewayConfig | undefined>(cfgOverride);
  cfgRef.current = cfgOverride;

  const apply = useCallback((res: RadarV9Response) => {
    try {
      window.localStorage.setItem(RADAR_V9_LOCAL_CACHE_KEY, JSON.stringify({ state: res.state, promptBlock: res.promptBlock }));
    } catch {
      /* sin espacio: se sigue con el estado en memoria */
    }
    setSnap((prev) => ({
      ...prev,
      state: res.state,
      promptBlock: res.promptBlock || '',
      activeRefs: activeReferences(res.state),
      error: '',
      loading: false,
      lastFetchedAt: Date.now(),
    }));
    window.dispatchEvent(new CustomEvent(RADAR_V9_EVENT, { detail: { promptBlock: res.promptBlock || '' } }));
  }, []);

  const cfg = () => cfgRef.current || loadGatewayConfig();

  const refresh = useCallback(async () => {
    setSnap((p) => ({ ...p, loading: true }));
    try {
      apply(await fetchRadarV9State(cfg()));
    } catch (err) {
      setSnap((p) => ({ ...p, loading: false, error: err instanceof Error ? err.message : String(err) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply]);

  const toggleReference = useCallback(
    async (clipId: string, useAsReference: boolean) => {
      try {
        apply(await setRadarV9Reference(cfg(), clipId, useAsReference));
      } catch (err) {
        setSnap((p) => ({ ...p, error: err instanceof Error ? err.message : String(err) }));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [apply]
  );

  const clear = useCallback(async () => {
    try {
      apply(await clearRadarV9(cfg()));
    } catch (err) {
      setSnap((p) => ({ ...p, error: err instanceof Error ? err.message : String(err) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply]);

  const setUseFormulas = useCallback((on: boolean) => {
    try {
      window.localStorage.setItem(RADAR_V9_USE_FORMULAS_KEY, on ? '1' : '0');
    } catch {
      /* ignorar */
    }
    setSnap((p) => ({ ...p, useFormulas: on }));
    window.dispatchEvent(new CustomEvent(RADAR_V9_EVENT, { detail: { useFormulas: on } }));
  }, []);

  useEffect(() => {
    // pollMs = 0: instancia secundaria (p. ej. un panel); no consulta el Gateway por su cuenta, solo escucha
    // a la instancia principal (App) a través del evento y la copia en localStorage.
    const polling = pollMs > 0;
    if (polling) void refresh();
    const id = polling
      ? window.setInterval(() => {
          if (document.visibilityState === 'visible') void refresh();
        }, pollMs)
      : 0;
    const onVisible = () => {
      if (polling && document.visibilityState === 'visible') void refresh();
    };
    const onOtherInstance = () => {
      const c = readCache();
      setSnap((p) => ({
        ...p,
        useFormulas: readUseFormulas(),
        ...(c ? { state: c.state, promptBlock: c.promptBlock || '', activeRefs: activeReferences(c.state) } : {}),
      }));
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(RADAR_V9_EVENT, onOtherInstance);
    return () => {
      if (id) window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(RADAR_V9_EVENT, onOtherInstance);
    };
  }, [refresh, pollMs]);

  /** Bloque a inyectar en prompts solo si el usuario lo tiene activado y hay referencias ✓. */
  const effectivePromptBlock = snap.useFormulas && snap.activeRefs.length > 0 ? snap.promptBlock : '';

  return { ...snap, effectivePromptBlock, refresh, toggleReference, clear, setUseFormulas };
}
