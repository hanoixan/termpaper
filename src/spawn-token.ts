/**
 * A window opened for a `termpaper -w`/`-W` request (index.html?spawn=<token>) runs the request
 * once: the app hands it to that window's first pane, and only once. After a reload (a renderer
 * crash, F5) the page's panes have gone with it, as in any window, and the window opens a plain
 * shell instead, as any reloaded window does, rather than ask again for a request it has used.
 */

const KEY = 'termpaper.spawnUsed';

/** The token to run: `token` on the page's first load, none after a reload. */
export function spawnTokenToRun(token: string | null, storage: Pick<Storage, 'getItem' | 'setItem'> | null): string | null {
  if (!token) return null;
  try {
    if (storage?.getItem(KEY) === token) return null;
    storage?.setItem(KEY, token);
  } catch {
    // A page that cannot remember runs it; a reload then fails to start, saying why.
  }
  return token;
}
