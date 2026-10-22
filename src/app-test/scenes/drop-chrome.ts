/**
 * A file dropped where no content takes it (terminal text, the tab bar, empty
 * chrome) does nothing: the window stays on the app, its shells live. The
 * engine's default for a dropped file is to open it in the window, which
 * would end every shell and run a dropped .html as the app's page.
 */
import type { SceneResult } from '../../canvas/self-test/index';
import { evalIn } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, openWindow, writeFile } from '../app';
import { sessions, SIDE } from './windows';

/** Settle after a drop that should do nothing: a navigation would start within this. */
export const NOTHING_HAPPENS_MS = 1500;

export async function dropOnChrome(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('dropOnChrome');
  const page = await writeFile('dropped.html', '<!doctype html><title>dropped</title><p id="dropped">a dropped page</p>');
  // In a window of its own: the suite's window must not be the one that could navigate away.
  const w = await openWindow('drop-target', SIDE);
  const url = await evalIn<string>('drop-target', 'location.href');
  const owned = async () => (await sessions()).filter((s) => s.owner === 'drop-target').length;
  const shells = await owned();
  for (const [where, selector] of [['terminal text', '.xterm-screen'], ['the tab bar', '#titlebar-tabs'], ['empty chrome', '#titlebar-spacer']] as const) {
    await w.input.dropFiles(selector, [page]);
    // A navigation would have begun by now; nothing else is to happen, so there is no condition to wait on.
    await new Promise((r) => setTimeout(r, NOTHING_HAPPENS_MS));
    const now = await evalIn<string>('drop-target', 'location.href').catch((e) => `unreadable: ${e}`);
    c.ok(now === url, `a file dropped on ${where} took the window to ${now}`);
    if (now !== url) break;
    c.ok((await evalIn<boolean>('drop-target', '!!window.__termpaperTest')), `after a drop on ${where} the app's page is gone`);
  }
  await c.step('the window\'s shells still run', () => until(async () => (await owned()) === shells && shells > 0, 'its sessions', 3000, 100));
  return c.result();
}
