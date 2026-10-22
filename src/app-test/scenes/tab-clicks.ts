/**
 * A right click and a middle click on a tab, in a window with one tab and in
 * one with several: the window stays, as do its tabs and its page (no
 * reload), and no browser menu opens (it would activate the window, and offers
 * Reload). The check after the scene fails it if the app tried to take the focus.
 */
import type { SceneResult } from '../../canvas/self-test/index';
import { evalIn } from '../../harness/input';
import { Checks, Ctx, newTab, openWindow, SETTLE, sleep, Win, windowLabels } from '../app';
import { SIDE } from './windows';

/** Records, in the window's page, whether each context menu event was prevented (the browser's menu kept off). */
const RECORD = `(() => {
  window.__menus = [];
  window.__loadMark = window.__loadMark || Math.random();
  window.addEventListener('contextmenu', (e) => window.__menus.push(e.defaultPrevented));
  return window.__loadMark;
})()`;

async function clickTabs(c: Checks, w: Win, label: string): Promise<void> {
  const mark = await evalIn<number>(w.label, RECORD);
  const before = (await w.tabs()).length;
  const labels = await windowLabels();
  for (const button of ['right', 'middle'] as const) {
    await w.input.click('.titlebar-tab', { button });
    // Nothing to wait for if nothing happens: a settle, then the state is read.
    await sleep(SETTLE.nothingHappens);
    c.ok((await windowLabels()).length === labels.length, `${label}: a ${button} click on a tab closed or opened a window`);
    c.ok((await w.tabs()).length === before, `${label}: a ${button} click changed the tabs`);
    c.ok((await evalIn<number>(w.label, 'window.__loadMark')) === mark, `${label}: a ${button} click reloaded the page`);
  }
  const menus = await evalIn<boolean[]>(w.label, 'window.__menus');
  c.ok(menus.length === 1 && menus[0] === true, `${label}: the right click left the browser's menu on (${JSON.stringify(menus)})`);
  c.note(`${label}: ${before} tab(s) kept, no reload, browser menu kept off`);
}

export async function tabClicks(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('tabClicks');
  const one = await openWindow('one-tab', SIDE);
  await clickTabs(c, one, 'a window of one tab');
  await newTab(ctx);
  await newTab(ctx);
  await clickTabs(c, new Win('main'), 'a window of three tabs');
  return c.result();
}
