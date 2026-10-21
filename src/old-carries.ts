/**
 * Older versions carried a torn-off tab's content and consent in localStorage
 * (now in the tear-off payload, through Rust). What they left is dropped once.
 */

const OLD_PREFIXES = ['iframe-state-', 'pane-consent-'];
const DROPPED = 'old-tab-carries-dropped';

export function dropOldCarries(storage: Storage): void {
  if (storage.getItem(DROPPED)) return;
  const old: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && OLD_PREFIXES.some((prefix) => key.startsWith(prefix))) old.push(key);
  }
  for (const key of old) storage.removeItem(key);
  storage.setItem(DROPPED, '1');
}
