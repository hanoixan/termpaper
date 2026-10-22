/**
 * A window stays on the app's own page: its document sent elsewhere (a web
 * page, a local file) goes nowhere, and window.open opens nothing (no engine
 * popup). Each try runs in a window of its own, so a guard that failed would
 * cost that window only.
 */
import { invoke } from '@tauri-apps/api/core';
import type { SceneResult } from '../../canvas/self-test/index';
import { evalIn } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, openWindow, SETTLE, sleep, windowLabels, writeFile } from '../app';
import { sessions, SIDE } from './windows';

export async function windowGuard(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowGuard');
  const local = await writeFile('elsewhere.html', '<!doctype html><title>elsewhere</title><p>a local page</p>');
  const fileUrl = `file:///${local.split('\\').join('/')}`;
  const w = await openWindow('guarded', SIDE);
  const url = await evalIn<string>('guarded', 'location.href');
  const shells = async () => (await sessions()).filter((s) => s.owner === 'guarded').length;
  const before = await shells();
  for (const [what, target] of [['a web page', 'https://example.com/'], ['a local file', fileUrl]] as const) {
    await evalIn('guarded', `(location.href = ${JSON.stringify(target)}, true)`).catch(() => null);
    // A navigation, refused or not, has begun by now: nothing says it was refused but the URL staying.
    await sleep(SETTLE.nothingHappens);
    const now = await evalIn<string>('guarded', 'location.href').catch((e) => `unreadable: ${e}`);
    c.ok(now === url, `sent to ${what}, the window went to ${now}`);
    c.ok(await evalIn<boolean>('guarded', '!!window.__termpaperTest').catch(() => false), `sent to ${what}, the app's page is gone`);
  }
  // window.open from the app's document: no window, no engine popup.
  const labels = await windowLabels();
  const refused = async () => (await invoke<{ refusedNewWindows: number }>('selftest_engine', { label: 'guarded' })).refusedNewWindows;
  const refusedBefore = await refused();
  const opened = await evalIn<string>('guarded', "(() => { const w = window.open('https://example.com/'); return w ? 'a window' : 'none'; })()").catch((e) => `threw ${e}`);
  await sleep(SETTLE.nothingHappens);
  c.ok(opened === 'none', `window.open gave ${opened}`);
  c.ok((await refused()) > refusedBefore, 'the engine was not asked for a window, or opened one');
  c.ok((await windowLabels()).length === labels.length, 'window.open made a window');
  await c.step('the window\'s shells still run', () => until(async () => before > 0 && (await shells()) === before, 'its sessions', 3000, 100));
  await c.step('the window still takes commands', async () => {
    await w.run(0, 'echo STILL-THE-APP');
    await w.waitForBuffer(0, /^STILL-THE-APP$/m, 10000);
  });
  return c.result();
}
