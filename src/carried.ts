/**
 * What a torn-off tab carries to the window that adopts it, in localStorage
 * (shared by the app's windows) under its session id: its line feed content,
 * and the user's Allow or Deny (consent-prompt.ts). The adopting window takes
 * both as it starts the adopt, so a failed adopt leaves nothing behind; each
 * window, as it starts, sweeps what was carried for sessions that are gone.
 */

import type { SavedContent } from './protocol/handlers/line-feed';

export const CARRIED_CONTENT_PREFIX = 'iframe-state-';
export const CARRIED_CONSENT_PREFIX = 'pane-consent-';

export const carriedContentKey = (sessionId: string) => `${CARRIED_CONTENT_PREFIX}${sessionId}`;

/** The content a torn-off pane carried, taken once; null if none, or unreadable. */
export function takeCarriedContent(storage: Pick<Storage, 'getItem' | 'removeItem'>, sessionId: string): SavedContent[] | null {
  const key = carriedContentKey(sessionId);
  const raw = storage.getItem(key);
  storage.removeItem(key);
  if (!raw) return null;
  try {
    const states: unknown = JSON.parse(raw);
    return Array.isArray(states) ? (states as SavedContent[]) : null;
  } catch {
    return null;
  }
}

/** Drop what was carried for sessions not in `live`. */
export function sweepCarried(storage: Storage, live: Set<string>): void {
  const stale: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key) continue;
    for (const prefix of [CARRIED_CONTENT_PREFIX, CARRIED_CONSENT_PREFIX]) {
      if (key.startsWith(prefix) && !live.has(key.slice(prefix.length))) stale.push(key);
    }
  }
  for (const key of stale) storage.removeItem(key);
}
