import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

let nextSession = 0;
const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { SCROLL_SETTLE_MS, TabHover } from '../src/tab-hover';
import { fadeIfOverflowing, FADE_PART, FADE_TO } from '../src/tab-fade';
import { getSettings, parseSettings } from '../src/settings';
import { installFakeTree, made, setUpPage } from './fixtures/tab-harness';

const css = (file: string) => readFileSync(resolve(__dirname, '../src/styles', file), 'utf8');

/** An element's width as laid out, and its text's (jsdom lays nothing out). */
function laidOut(el: HTMLElement, box: number, text: number): void {
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => box });
  Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => text });
}

describe('a tab', () => {
  let tabs: TabManager;
  beforeEach(() => {
    installFakeTree();
    const { root, bar } = setUpPage();
    tabs = new TabManager(root, bar);
  });

  it('shows its title over a line of its activity glyph, a space and its shell', async () => {
    await tabs.createTab(null, 'PowerShell');
    const tab = document.querySelector<HTMLElement>('.titlebar-tab')!;
    const text = tab.querySelector('.tab-text')!;
    expect([...text.children].map((c) => c.className)).toEqual(['tab-title', 'tab-shell-row']);
    const row = text.querySelector('.tab-shell-row')!;
    expect([...row.children].map((c) => c.className)).toEqual(['tab-status tab-status-lead', 'tab-shell', 'tab-status tab-status-bell']);
    const lead = row.querySelector('.tab-status-lead')!;
    expect(lead.firstElementChild!.className).toBe('tab-activity');
    // The glyph, then a space, then the shell.
    expect(lead.lastChild!.textContent).toBe(' ');
    expect(row.querySelector('.tab-shell')!.textContent).toBe('PowerShell');
  });

  it('hides its glyph and the space with Show tab activity off', async () => {
    await tabs.createTab(null, 'a');
    tabs.applyTabActivityVisibility(false);
    const statuses = [...document.querySelectorAll<HTMLElement>('.tab-status')];
    expect(statuses).toHaveLength(2);
    expect(statuses.every((s) => s.style.display === 'none')).toBe(true);
    tabs.applyTabActivityVisibility(true);
    expect(statuses.every((s) => s.style.display === '')).toBe(true);
  });

  it('fades a line too long for it, and only that line', async () => {
    await tabs.createTab(null, 'a');
    const title = document.querySelector<HTMLElement>('.tab-title')!;
    const shell = document.querySelector<HTMLElement>('.tab-shell')!;
    laidOut(title, 100, 160);
    laidOut(shell, 100, 60);
    tabs.applyTabActivityVisibility(true);
    expect(title.classList.contains('tab-fade')).toBe(true);
    expect(shell.classList.contains('tab-fade')).toBe(false);
    laidOut(title, 100, 100);
    expect(fadeIfOverflowing(title)).toBe(false);
    expect(title.classList.contains('tab-fade')).toBe(false);
  });
});

describe('the tabs\' look (titlebar.css)', () => {
  const titlebar = css('titlebar.css');
  it('rounds each tab\'s upper right corner, 2 px from the title bar\'s edge', () => {
    expect(titlebar).toMatch(/\.titlebar-tab \{[^}]*border-top-right-radius: var\(--tp-tab-radius\)/);
    expect(titlebar).toMatch(/--tp-tab-radius: 6px/);
    expect(titlebar).toMatch(/#titlebar-tabs \{[^}]*--tp-tab-gap: 2px[^}]*padding: var\(--tp-tab-gap\) 0 0 var\(--tp-tab-gap\)/);
  });
  it('has the title 2 pt larger than the tab\'s text, and the shell\'s line 66 % of the title', () => {
    expect(titlebar).toMatch(/\.tab-title \{[^}]*font-size: calc\(1em \+ 2pt\)/);
    expect(titlebar).toMatch(/\.tab-shell-row \{[^}]*font-size: calc\(\(1em \+ 2pt\) \* 0\.66\)/);
  });
  it('hides the selected tab\'s title', () => {
    expect(titlebar).toMatch(/\.titlebar-tab\.active \.tab-title \{ display: none; \}/);
  });
  it('fades over the last 20 % of a line, to half its opacity, with no ellipsis', () => {
    const stop = `#000 ${(1 - FADE_PART) * 100}%, rgba(0, 0, 0, ${FADE_TO}) 100%`;
    expect(titlebar).toContain(`mask-image: linear-gradient(to right, ${stop});`);
    expect(titlebar).toContain(`-webkit-mask-image: linear-gradient(to right, ${stop});`);
    expect(titlebar).not.toMatch(/\.tab-(title|shell) \{[^}]*text-overflow: ellipsis/);
  });
  it('colours the focused pane\'s bar as the selected tab', () => {
    expect(css('pane-header.css')).toMatch(/\.split-view-leaf-focused > \.pane-header \{[^}]*background: var\(--tp-chrome-tab-active\)/);
    expect(titlebar).toMatch(/\.titlebar-tab\.active \{[^}]*background: var\(--tp-chrome-tab-active\)/);
  });
});

describe('View tab on hover', () => {
  let tabs: TabManager;
  let bar: HTMLElement;
  beforeEach(async () => {
    installFakeTree();
    const page = setUpPage();
    bar = page.bar;
    tabs = new TabManager(page.root, bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    await tabs.createTab(null, 'c');
    tabs.switchTab(tabs.tabIds()[0]!);
  });
  afterEach(() => {
    getSettings().viewTabOnHover = true;
    vi.useRealTimers();
  });

  const tabEl = (i: number) => tabs.tabElementOf(tabs.tabIds()[i]!)!;
  const container = (i: number) => made[i]!.container.parentElement!;
  const move = (target: HTMLElement, buttons = 0) => target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 10, clientY: 10, buttons }));

  it('is on by default', () => {
    expect(parseSettings('{}').viewTabOnHover).toBe(true);
  });

  it('shows the hovered tab\'s view at once, over the selected one\'s, and the selected tab\'s once the mouse leaves', () => {
    const [selected, other] = tabs.tabIds();
    move(tabEl(1).querySelector('.tab-shell')!);
    expect(tabs.viewedTab).toBe(other);
    expect(tabs.activeTab).toBe(selected);
    expect(container(1).style.display).toBe('flex');
    expect(container(1).classList.contains('tab-content-viewed')).toBe(true);
    // The selected tab's view stays under it, as it was.
    expect(container(0).style.display).toBe('flex');
    // Drawn at once without WebGL (hover-contexts.test.ts has the dwell before it).
    expect(made[1]!.renderer.restoreForHover).not.toHaveBeenCalled();
    bar.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tabs.viewedTab).toBeNull();
    expect(container(1).style.display).toBe('none');
    expect(container(1).classList.contains('tab-content-viewed')).toBe(false);
    expect(made[1]!.renderer.release).toHaveBeenCalled();
  });

  it('shows the selected tab\'s view on the selected tab, and nothing with a button down', () => {
    move(tabEl(2));
    expect(tabs.viewedTab).toBe(tabs.tabIds()[2]);
    move(tabEl(0));
    expect(tabs.viewedTab).toBeNull();
    move(tabEl(1), 1);
    expect(tabs.viewedTab).toBeNull();
  });

  it('keeps a viewed tab\'s view when it is selected', () => {
    move(tabEl(1));
    tabs.switchTab(tabs.tabIds()[1]!);
    expect(tabs.viewedTab).toBeNull();
    expect(tabs.activeTab).toBe(tabs.tabIds()[1]);
    expect(container(1).style.display).toBe('flex');
    expect(container(1).classList.contains('tab-content-viewed')).toBe(false);
    expect(container(0).style.display).toBe('none');
  });

  it('does nothing with the setting off, and turning it off shows the selected tab again', () => {
    move(tabEl(1));
    getSettings().viewTabOnHover = false;
    tabs.applyViewTabOnHover(false);
    expect(tabs.viewedTab).toBeNull();
    move(tabEl(2));
    expect(tabs.viewedTab).toBeNull();
  });
});

describe('View tab on hover while the strip scrolls', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows the tab brought under the mouse once the strip has been still for 80 ms', () => {
    const strip = document.createElement('div');
    const tab = document.createElement('div');
    tab.className = 'titlebar-tab';
    tab.dataset.tabId = 't2';
    strip.appendChild(tab);
    let now = 0;
    const view = vi.fn();
    let under = 't1';
    new TabHover(strip, { enabled: () => true, tabAt: () => under, view, scrolled: () => {} }, () => now);
    tab.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 5 }));
    expect(view).toHaveBeenLastCalledWith('t2');
    view.mockClear();
    expect(SCROLL_SETTLE_MS).toBe(80);
    // A fast scroll: every 16 ms a step, the tabs passing under the mouse; the engine's moves meanwhile wait.
    for (const t of [0, 16, 32, 48, 64]) {
      now = t;
      vi.setSystemTime(t);
      under = `t${t}`;
      strip.dispatchEvent(new Event('scroll'));
      tab.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 5 }));
      vi.advanceTimersByTime(16);
    }
    expect(view).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SCROLL_SETTLE_MS - 17);
    expect(view).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(view).toHaveBeenCalledTimes(1);
    expect(view).toHaveBeenLastCalledWith('t64');
  });

  it('shows nothing after a scroll once the mouse has left the strip', () => {
    const strip = document.createElement('div');
    const view = vi.fn();
    new TabHover(strip, { enabled: () => true, tabAt: () => 't1', view, scrolled: () => {} }, () => 0);
    strip.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    strip.dispatchEvent(new Event('scroll'));
    strip.dispatchEvent(new MouseEvent('mouseleave'));
    view.mockClear();
    vi.advanceTimersByTime(SCROLL_SETTLE_MS * 2);
    expect(view).not.toHaveBeenCalled();
  });
});

describe('the selected tab\'s outline (titlebar.css)', () => {
  it('is 0.5 px in its text colour round its top and sides, along its corner, none at its bottom', () => {
    const titlebar = css('titlebar.css');
    const rule = /\.titlebar-tab\.active::before \{([^}]*)\}/.exec(titlebar)?.[1] ?? '';
    expect(rule).toMatch(/border: 0\.5px solid currentColor;/);
    expect(rule).toMatch(/border-bottom: none;/);
    expect(rule).toMatch(/border-top-right-radius: var\(--tp-tab-radius\);/);
    expect(rule).toMatch(/pointer-events: none;/);
    expect(titlebar).toMatch(/\.titlebar-tab\.active \{ position: relative;/);
  });
});
