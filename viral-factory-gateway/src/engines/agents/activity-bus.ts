import { redactSecrets } from '../../core/security.js';
import type { ActivityEvent } from './types.js';

const MAX_PER_LICENSE = 200;
const MAX_TEXT = 240;

export class ActivityBus {
  private seq = 0;
  private buffers = new Map<string, ActivityEvent[]>();
  private subs = new Map<string, Set<(e: ActivityEvent) => void>>();

  emit(e: Omit<ActivityEvent, 'seq' | 'at'>): ActivityEvent {
    const text = redactSecrets(String(e.text ?? '')).slice(0, MAX_TEXT);
    const ev: ActivityEvent = { ...e, text, seq: ++this.seq, at: new Date().toISOString() };
    let buf = this.buffers.get(ev.licenseId);
    if (!buf) { buf = []; this.buffers.set(ev.licenseId, buf); }
    buf.push(ev);
    if (buf.length > MAX_PER_LICENSE) buf.splice(0, buf.length - MAX_PER_LICENSE);
    for (const fn of [...(this.subs.get(ev.licenseId) ?? [])]) {
      try { fn(ev); } catch { /* un suscriptor roto no afecta al resto */ }
    }
    return ev;
  }

  since(licenseId: string, after: number): ActivityEvent[] {
    return (this.buffers.get(licenseId) ?? []).filter((e) => e.seq > after);
  }

  subscribe(licenseId: string, fn: (e: ActivityEvent) => void): () => void {
    let set = this.subs.get(licenseId);
    if (!set) { set = new Set(); this.subs.set(licenseId, set); }
    set.add(fn);
    return () => { set!.delete(fn); };
  }
}

export const activityBus = new ActivityBus();
