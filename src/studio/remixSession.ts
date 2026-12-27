import { useEffect, useState } from 'react';

export interface RemixSession {
  sourceRemixAssetId: string | null;
  useRemixClips: boolean;
  remixNote: string | null;
  remixOverrides: Array<Record<string, unknown>> | null;
}

const STORAGE_KEY = 'vf_active_remix_session_v1';
const EVENT_NAME = 'vf-remix-session';
const EMPTY_SESSION: RemixSession = { sourceRemixAssetId: null, useRemixClips: true, remixNote: null, remixOverrides: null };

export function loadRemixSession(): RemixSession {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_SESSION;
    const parsed = JSON.parse(raw) as Partial<RemixSession>;
    return {
      sourceRemixAssetId: typeof parsed.sourceRemixAssetId === 'string' ? parsed.sourceRemixAssetId : null,
      useRemixClips: parsed.useRemixClips !== false,
      remixNote: typeof parsed.remixNote === 'string' ? parsed.remixNote : null,
      remixOverrides: Array.isArray(parsed.remixOverrides) ? parsed.remixOverrides : null,
    };
  } catch {
    return EMPTY_SESSION;
  }
}

export function saveRemixSession(patch: Partial<RemixSession>): RemixSession {
  const next: RemixSession = { ...loadRemixSession(), ...patch };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new Event(EVENT_NAME));
  } catch {}
  return next;
}

export function clearRemixSession(): RemixSession {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new Event(EVENT_NAME));
  } catch {}
  return EMPTY_SESSION;
}

export function useRemixSession(): RemixSession {
  const [session, setSession] = useState<RemixSession>(() => loadRemixSession());
  useEffect(() => {
    const sync = () => setSession(loadRemixSession());
    window.addEventListener(EVENT_NAME, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT_NAME, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return session;
}