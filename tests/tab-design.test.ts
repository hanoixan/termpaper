import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

let nextSession = 0;
const ICON = (c: string) => `data:image/svg+xml;base64,${c}`;
/** The shells list_shells gives. */
let listed: unknown = null;
const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  if (cmd === 'list_shells') return listed;
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { SCROLL_SETTLE_MS, TabHover } from '../src/tab-hover';
import { fitLine, fullText } from '../src/tab-fit';
import { getSettings, parseSettings } from '../src/settings';
import { FALLBACK_SHELL_ICON, shellsChanged } from '../src/shell-picker';
import { installFakeTree, made, setUpPage } from './fixtures/tab-harness';
import { BLINK_MS } from '../src/tab-layout-icon';
import type { SplitViewCallbacks } from '../src/split-view-types';

const css = (file: string) => readFileSync(resolve(__dirname, '../src/styles', file), 'utf8');

describe('a tab', () => {
  let tabs: TabManager;
  beforeEach(() => {
    installFakeTree();
    const { root, bar } = setUpPage();
    tabs = new TabManager(root, bar);
  });

  afterEach(() => {
    listed = null;
    shellsChanged();
  });

  it('shows its layout icon left of its title and bell, no shell line, its glyph slot hidden in its corner with its close button', async () => {
    await tabs.createTab(null, 'PowerShell');
    const tab = document.querySelector<HTMLElement>('.titlebar-tab')!;
    expect([...tab.children].map((c) => c.className)).toEqual(['tab-layout-icon', 'tab-text', 'tab-corner']);
    const icon = tab.firstElementChild as HTMLElement;
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    // One box, its pane's.
    expect([...icon.children].map((c) => (c as HTMLElement).dataset.paneId)).toEqual([made[0]!.paneId]);
    expect(tab.querySelector('.tab-shell, .tab-shell-row, .tab-shell-icon')).toBeNull();
    const text = tab.querySelector('.tab-text')!;
    expect([...text.children].map((c) => c.className)).toEqual(['tab-title', 'tab-status tab-status-bell']);
    const corner = tab.lastElementChild!;
    expect([...corner.children].map((c) => c.className)).toEqual(['tab-status tab-status-activity', 'tab-close']);
    // The activity glyph is off: its slot never shows, Show tab activity on or off.
    const glyphSlot = corner.querySelector<HTMLElement>('.tab-status-activity')!;
    expect(glyphSlot.style.display).toBe('none');
    tabs.applyTabActivityVisibility(true);
    expect(glyphSlot.style.display).toBe('none');
  });

  it("shows each pane's shell's own icon in its bar, by its shell, else by the tab's name, and follows the shells files", async () => {
    listed = [
      { name: 'PowerShell', path: 'pwsh.exe', iconUrl: ICON('cHdzaA==') },
      { name: 'Command Prompt', path: 'cmd.exe', iconUrl: ICON('Y21k') },
    ];
    shellsChanged();
    await tabs.createTab(null, 'PowerShell');
    await tabs.createTab('cmd.exe', 'Command Prompt');
    const bars = () => made.map((l) => l.header.icon);
    await vi.waitFor(() => {
      expect(bars().map((i) => [i.getAttribute('src'), i.dataset.shell])).toEqual([[ICON('cHdzaA=='), 'PowerShell'], [ICON('Y21k'), 'Command Prompt']]);
    });
    // A shells file changed: the icons found again.
    listed = [{ name: 'PowerShell', path: 'pwsh.exe', iconUrl: ICON('bmV3') }, { name: 'Command Prompt', path: 'cmd.exe', iconUrl: null }];
    shellsChanged();
    await vi.waitFor(() => {
      expect(bars().map((i) => i.getAttribute('src'))).toEqual([ICON('bmV3'), FALLBACK_SHELL_ICON]);
    });
  });

  it("blinks a pane's box in the layout icon on its output, not with Show tab activity off", async () => {
    vi.useFakeTimers();
    try {
      await tabs.createTab(null, 'a');
      const id = tabs.tabIds()[0]!;
      const leaf = made[0]!;
      const box = document.querySelector<HTMLElement>(`.tab-layout-icon [data-pane-id="${leaf.paneId}"]`)!;
      const before = box.style.backgroundColor;
      const activity = () => (tabs.treeOf(id) as unknown as { callbacks: SplitViewCallbacks }).callbacks.onLeafActivity(leaf, new Uint8Array([65]));
      activity();
      vi.advanceTimersByTime(BLINK_MS);
      expect(box.style.backgroundColor).not.toBe(before);
      tabs.applyTabActivityVisibility(false);
      expect(box.style.backgroundColor).toBe(before);
      activity();
      vi.advanceTimersByTime(BLINK_MS * 2);
      expect(box.style.backgroundColor).toBe(before);
      tabs.applyTabActivityVisibility(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the selected tab\'s icon and title shown', async () => {
    await tabs.createTab(null, 'a');
    const tab = document.querySelector<HTMLElement>('.titlebar-tab.active')!;
    expect(tab.querySelector('.tab-layout-icon')).not.toBeNull();
    expect(css('titlebar.css')).not.toMatch(/\.titlebar-tab\.active \.tab-(title|layout-icon)[^{]*\{[^}]*display: none/);
  });

  it('hides its bell with Show tab activity off', async () => {
    await tabs.createTab(null, 'a');
    tabs.applyTabActivityVisibility(false);
    const bell = document.querySelector<HTMLElement>('.tab-status-bell')!;
    expect(bell.style.display).toBe('none');
    tabs.applyTabActivityVisibility(true);
    expect(bell.style.display).toBe('');
  });

  it('cuts a line too long for it in the middle, to its width, and leaves one that fits whole', async () => {
    await tabs.createTab(null, 'a');
    const title = document.querySelector<HTMLElement>('.tab-title')!;
    // Laid out 10 px a character, in a 100 px line (jsdom lays nothing out).
    Object.defineProperty(title, 'clientWidth', { configurable: true, get: () => 100 });
    Object.defineProperty(title, 'scrollWidth', { configurable: true, get: () => [...(title.textContent ?? '')].length * 10 });
    fitLine(title, 'C:/Users/sean/projects/termpaper/src');
    expect(title.textContent).toBe('C:/Us\u2026/src');
    expect(fullText(title)).toBe('C:/Users/sean/projects/termpaper/src');
    fitLine(title, 'short');
    expect(title.textContent).toBe('short');
  });
});

describe('the tabs\' look (titlebar.css)', () => {
  const titlebar = css('titlebar.css');
  it('rounds each tab\'s two upper corners (Settings\' Tab corner round, 6 px), the lower ones square, Tab margin (4 px) from the title bar\'s edge', () => {
    expect(titlebar).toMatch(/\.titlebar-tab \{[^}]*border-radius: var\(--tp-tab-radius, 6px\) var\(--tp-tab-radius, 6px\) 0 0;/);
    expect(titlebar).toMatch(/#titlebar-tabs \{[^}]*padding: var\(--tp-tab-gap, 4px\) 0 0 var\(--tp-tab-gap, 4px\)/);
    // Settings' (tab-look.ts, on the root) win: nothing in the stylesheet sets either token itself.
    expect(titlebar).not.toMatch(/--tp-tab-gap:/);
    expect(titlebar).not.toMatch(/--tp-tab-radius:/);
    // The line between neighboring tabs stays 1 px.
    expect(titlebar).toMatch(/\.titlebar-tab \{[^}]*border-right: 1px solid var\(--tp-chrome-bar\);/);
  });
  it('takes the title\'s size, the width and the close button\'s from Settings, the shell icon the close button\'s size', () => {
    expect(titlebar).toMatch(/\.tab-title \{[^}]*font-size: var\(--tp-tab-title-size, 9pt\)/);
    expect(titlebar).toMatch(/\.tab-layout-icon \{[^}]*width: var\(--tp-tab-close-size, 16px\);[^}]*height: var\(--tp-tab-close-size, 16px\);[^}]*border: 1px solid #fff;/);
    expect(titlebar).not.toMatch(/tab-shell-row|--tp-tab-shell-size/);
    // Tab width, and Tab padding at both sides.
    expect(titlebar).toMatch(/\.titlebar-tab \{[^}]*width: calc\(var\(--tp-tab-width, 128px\) \+ 2 \* var\(--tp-tab-pad, 0px\)\)/);
    expect(titlebar).toMatch(/\.tab-close \{[^}]*width: var\(--tp-tab-close-size, 16px\);[^}]*height: var\(--tp-tab-close-size, 16px\)/);
  });
  it('fades the strip out at an edge where tabs are scrolled out of view, with no scroll bar', () => {
    expect(titlebar).toMatch(/#titlebar-tabs\.tp-more-left \{[^}]*mask-image: linear-gradient\(to right, transparent 0/);
    expect(titlebar).toMatch(/#titlebar-tabs\.tp-more-right \{[^}]*mask-image: linear-gradient\(to left, transparent 0/);
    expect(titlebar).toMatch(/#titlebar-tabs \{ scrollbar-width: none; \}/);
  });
  it('hides every title at size 0, the selected tab\'s shown as the others', () => {
    expect(titlebar).toMatch(/html\.tp-tab-no-title \.tab-title \{ display: none; \}/);
    expect(titlebar).not.toMatch(/\.titlebar-tab\.active \.tab-title/);
  });
  it('has no fade on a line: a line too long is cut in the middle (tab-fit.ts)', () => {
    expect(titlebar).not.toMatch(/\.tab-(title|shell)[^{]*\{[^}]*mask-image/);
    expect(titlebar).not.toMatch(/\.tab-(title|shell) \{[^}]*text-overflow: ellipsis/);
  });
  it('colors the focused pane\'s bar as the selected tab', () => {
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
    move(tabEl(1).querySelector('.tab-title')!);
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

describe('the tabs\' outlines (titlebar.css)', () => {
  it('are round the top and sides, along the corner, open at the bottom: the selected tab\'s the focused pane\'s line, the others\' 1 px in its background', () => {
    const titlebar = css('titlebar.css');
    const rule = /\.titlebar-tab::before \{([^}]*)\}/.exec(titlebar)?.[1] ?? '';
    expect(rule).toMatch(/border: 1px solid var\(--tp-chrome-tab-active\);/);
    expect(rule).toMatch(/border-bottom: none;/);
    expect(rule).toMatch(/border-radius: var\(--tp-tab-radius, 6px\) var\(--tp-tab-radius, 6px\) 0 0;/);
    expect(rule).toMatch(/inset: 0;/);
    expect(rule).toMatch(/pointer-events: none;/);
    // The selected tab's: the focused pane's line, from the same tokens (tokens.css), still open at the bottom.
    const focusLine = 'border: var(--tp-focus-line-width) var(--tp-focus-line-style) var(--tp-focus-line-color);';
    const active = /\.titlebar-tab\.active::before \{([^}]*)\}/.exec(titlebar)?.[1] ?? '';
    expect(active).toContain(focusLine);
    expect(active).toMatch(/border-bottom: none;/);
    const pane = /\.split-view-leaf-focused::after \{([^}]*)\}/.exec(css('panes.css'))?.[1] ?? '';
    expect(pane).toContain(focusLine);
    const tokens = css('tokens.css');
    expect(tokens).toMatch(/--tp-focus-line-width: 2px;/);
    expect(tokens).toMatch(/--tp-focus-line-style: dotted;/);
    expect(tokens).toMatch(/--tp-focus-line-color: var\(--tp-faint\);/);
    expect(titlebar).toMatch(/\.titlebar-tab \{ position: relative; \}/);
  });
  it('have no shell line to hide', () => {
    expect(css('titlebar.css')).not.toMatch(/tp-tab-no-shell/);
  });
});

describe('a tab\'s corner (titlebar.css)', () => {
  const titlebar = css('titlebar.css');
  it('is the close button\'s place and size, holding the glyph or the close button', () => {
    expect(titlebar).toMatch(/\.tab-corner \{[^}]*width: var\(--tp-tab-close-size, 16px\);[^}]*height: var\(--tp-tab-close-size, 16px\);/);
    expect(titlebar).toMatch(/\.tab-corner > \.tab-status-activity \{[^}]*position: absolute;[^}]*inset: 0;/);
    expect(titlebar).toMatch(/\.titlebar-tab \.tab-close \{[^}]*position: absolute;[^}]*inset: 0;/);
  });
  it('shows the selected tab\'s close button and no glyph, another\'s glyph and its close button only while hovered', () => {
    expect(titlebar).toMatch(/\.titlebar-tab\.active \.tab-status-activity,\n\.titlebar-tab:hover \.tab-status-activity \{ visibility: hidden; \}/);
    expect(titlebar).toMatch(/\.titlebar-tab:hover \.tab-close,\n\.titlebar-tab\.active \.tab-close \{ opacity: 1; visibility: visible; \}/);
    expect(titlebar).toMatch(/\.titlebar-tab \.tab-close \{[^}]*opacity: 0;[^}]*visibility: hidden;/);
  });
});
