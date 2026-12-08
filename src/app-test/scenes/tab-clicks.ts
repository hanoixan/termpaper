/**
 * A right click and a middle click on a tab, in a window with one tab and in
 * one with several: the window stays, as do its tabs and its page (no
 * reload), and no browser menu opens (it would activate the window, and offers
 * Reload). The check after the scene fails it if the app tried to take the focus.
 *
 * Then, in the window of three tabs, View tab on hover with the mouse (CDP's, no focus taken): moved onto
 * another tab, that tab's view shows over the selected one's at once, the selected tab still selected;
 * moved off the strip, the selected tab's view again.
 */
import type { SceneResult } from '../../harness/runner';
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
  await hoverTabs(c, new Win('main'));
  return c.result();
}

/** What the window shows: the selected tab, the tab viewed on hover, and how many tabs' views show. */
const VIEW = `(() => {
  const index = (el) => el ? [...document.querySelectorAll('.titlebar-tab')].indexOf(el) : -1;
  return {
    active: index(document.querySelector('.titlebar-tab.active')),
    viewed: index(document.querySelector('.titlebar-tab.viewed')),
    shown: [...document.querySelectorAll('.tab-content')].filter((e) => e.style.display !== 'none').length,
    over: !!document.querySelector('.tab-content.tab-content-viewed'),
  };
})()`;

async function hoverTabs(c: Checks, w: Win): Promise<void> {
  type View = { active: number; viewed: number; shown: number; over: boolean };
  const before = await evalIn<View>(w.label, VIEW);
  const other = before.active === 0 ? 1 : 0;
  await w.input.moveTo(await w.input.point(`.titlebar-tab:nth-child(${other + 1}) .tab-title`), false);
  // At once: the next frame has it.
  await sleep(50);
  const hovered = await evalIn<View>(w.label, VIEW);
  c.ok(hovered.viewed === other && hovered.over && hovered.shown === 2, `hovering tab ${other} shows ${JSON.stringify(hovered)}`);
  c.ok(hovered.active === before.active, `hovering a tab selected it (${JSON.stringify(hovered)})`);
  await w.input.moveTo(await w.input.point('#titlebar-spacer'), false);
  await sleep(50);
  const after = await evalIn<View>(w.label, VIEW);
  c.ok(after.viewed === -1 && !after.over && after.shown === 1 && after.active === before.active, `off the strip the window shows ${JSON.stringify(after)}`);
  c.note(`View tab on hover: tab ${other} shown while hovered, tab ${before.active} again after`);
}
