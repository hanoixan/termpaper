import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { openPaneConfig, PANEL_PX, slidIn } from '../src/pane-config';
import { parseSettings } from '../src/settings';

const css = (file: string) => readFileSync(resolve(__dirname, '../src/styles', file), 'utf8');

/**
 * Lays `view` out as the engine would, 300 px high from y = 100: each of its sections' children at the
 * heights given by `heightOf` (40 px each otherwise), one under the other; its scrollTop moves them, and
 * a scroll event follows each change.
 */
function layOut(view: HTMLElement, heightOf: (el: HTMLElement) => number = () => 40): void {
  let top = 0;
  const VIEW_TOP = 100;
  const VIEW_H = 300;
  const tops = new Map<Element, [number, number]>();
  for (const el of view.querySelectorAll<HTMLElement>('*')) {
    // Only what shows takes room.
    let hidden = false;
    for (let at: Element | null = el; at && at !== view; at = at.parentElement) {
      if (at.hasAttribute('hidden') || at.classList.contains('settings-search-hidden')) hidden = true;
    }
    const h = hidden ? 0 : el.children.length > 0 ? 0 : heightOf(el);
    tops.set(el, [top, h]);
    top += h;
  }
  // A box's top is its first child's (a box with children takes no room of its own).
  const topOf = (el: Element): number => {
    const [t] = tops.get(el)!;
    const first = el.firstElementChild;
    return first ? topOf(first) : t;
  };
  const height = top;
  let scroll = 0;
  Object.defineProperty(view, 'scrollTop', {
    configurable: true,
    get: () => scroll,
    set: (v: number) => {
      scroll = Math.max(0, Math.min(height - VIEW_H, v));
      view.dispatchEvent(new Event('scroll'));
    },
  });
  Object.defineProperty(view, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(view, 'clientHeight', { configurable: true, get: () => VIEW_H });
  view.getBoundingClientRect = () => ({ top: VIEW_TOP, bottom: VIEW_TOP + VIEW_H, left: 0, right: 270, width: 270, height: VIEW_H, x: 0, y: VIEW_TOP, toJSON: () => ({}) });
  for (const el of view.querySelectorAll<HTMLElement>('*')) {
    el.getBoundingClientRect = () => {
      const t = VIEW_TOP + topOf(el) - scroll;
      return { top: t, bottom: t + 40, left: 0, right: 270, width: 270, height: 40, x: 0, y: t, toJSON: () => ({}) };
    };
  }
}

/** A section's heading's place in the content (its top with the view unscrolled, less the view's top). */
function contentTop(view: HTMLElement, id: string): number {
  const heading = view.querySelector<HTMLElement>(`[data-section="${id}"] > .settings-group-heading, [data-section="${id}"] > .pane-config-section`)!;
  return heading.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop;
}

const made: SettingsPanel[] = [];
afterEach(() => {
  for (const p of made.splice(0)) p.close();
  document.body.replaceChildren();
});

function settings(): { panel: SettingsPanel; view: HTMLElement; toc: HTMLElement; entry: (id: string) => HTMLButtonElement } {
  const panel = new SettingsPanel(vi.fn());
  made.push(panel);
  panel.loadValues(parseSettings('{}'));
  document.body.appendChild(panel.element);
  const view = panel.element.querySelector<HTMLElement>('.settings-body')!;
  layOut(view);
  const toc = panel.element.querySelector<HTMLElement>('.settings-toc')!;
  return { panel, view, toc, entry: (id) => toc.querySelector<HTMLButtonElement>(`.settings-toc-item[data-section="${id}"]`)! };
}

const current = (toc: HTMLElement) => [...toc.querySelectorAll<HTMLElement>('.settings-toc-current')].map((e) => e.dataset.section);

describe("Settings' table of contents", () => {
  it('sits left of the settings, under the header, its column 98 px and 2 characters wide, the sections in Global indented', () => {
    const { panel, toc, view } = settings();
    const main = panel.element.querySelector('.settings-main')!;
    expect([...main.children]).toEqual([toc, view]);
    expect(toc.tagName).toBe('NAV');
    expect(css('settings.css')).toMatch(/\.settings-panel \{[^}]*--tp-toc-width: calc\(98px \+ 2ch\);[^}]*right: calc\(-370px - 2ch\);[^}]*width: calc\(370px \+ 2ch\);/);
    expect(css('settings.css')).toMatch(/\.settings-toc-item\[data-section="global"\] ~ \.settings-toc-item \{ padding-left: calc\(6px \+ 2ch\); \}/);
    expect(css('settings.css')).toMatch(/\.settings-toc, \.pane-config-toc \{[^}]*width: var\(--tp-toc-width, 98px\);/);
  });

  it('scrolls the section pressed to the top of the scroll view, and marks it', () => {
    const { view, toc, entry } = settings();
    expect(current(toc)).toEqual(['this-window']);
    entry('tabs').click();
    expect(view.scrollTop).toBe(contentTop(view, 'tabs'));
    expect(current(toc)).toEqual(['tabs']);
    expect(entry('tabs').getAttribute('aria-current')).toBe('true');
    entry('clipboard').click();
    expect(view.scrollTop).toBe(contentTop(view, 'clipboard'));
    expect(current(toc)).toEqual(['clipboard']);
  });

  it('marks the section at the top as the view scrolls', () => {
    const { view, toc } = settings();
    view.scrollTop = contentTop(view, 'font') + 50;
    expect(current(toc)).toEqual(['font']);
    view.scrollTop = contentTop(view, 'colors') - 60;
    expect(current(toc)).toEqual(['font']);
    view.scrollTop = 0;
    expect(current(toc)).toEqual(['this-window']);
  });

  it('marks the last section pressed though the view cannot scroll its heading to the top', () => {
    const { view, toc, entry } = settings();
    // The last section shorter than the view, so its heading cannot reach the view's top.
    layOut(view, (el) => (el.closest('[data-section="about"]') ? 10 : 40));
    entry('about').click();
    expect(view.scrollTop).toBe(view.scrollHeight - view.clientHeight);
    expect(current(toc)).toEqual(['about']);
    // Scrolled from there: the section at the top again.
    view.scrollTop = contentTop(view, 'panes');
    expect(current(toc)).toEqual(['panes']);
  });

  it('is reached by Tab, moved along by Up and Down, and Enter gives the keyboard to the section', () => {
    const { panel, view, toc, entry } = settings();
    panel.open();
    const first = entry('this-window');
    expect(first.tabIndex).toBe(0);
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(entry('global'));
    expect(current(toc)).toEqual(['global']);
    entry('global').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(entry('about'));
    entry('about').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(first);
    expect(view.scrollTop).toBe(0);
    // Enter (a click with no pointer): the section's first control takes the keyboard.
    entry('cursor').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(document.activeElement).toBe(panel.element.querySelector('[data-key="focusedCursor"] select'));
    expect(current(toc)).toEqual(['cursor']);
    // Keyboard's first control: its Key bindings fold-out (closed at first).
    entry('keyboard').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(document.activeElement).toBe(panel.element.querySelector('[data-section="keyboard"] [data-key="keyBindingLists"]'));
    entry('cursor').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    // A press with the pointer leaves the keyboard where it was.
    entry('window').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(document.activeElement).toBe(panel.element.querySelector('[data-key="focusedCursor"] select'));
    expect(current(toc)).toEqual(['window']);
  });

  it('names only the sections a search shows, and goes to what it found there', () => {
    const { panel, view, toc, entry } = settings();
    panel.applySearch('opacity');
    layOut(view, () => 200);
    const shown = [...toc.querySelectorAll<HTMLElement>('.settings-toc-item')].filter((e) => !e.hidden).map((e) => e.dataset.section);
    expect(shown).toEqual(['background', 'window']);
    entry('window').click();
    const found = panel.element.querySelector<HTMLElement>('[data-key="windowOpacity"]')!;
    expect(found.getBoundingClientRect().top).toBe(view.getBoundingClientRect().top);
    panel.applySearch('');
    expect([...toc.querySelectorAll<HTMLElement>('.settings-toc-item')].every((e) => !e.hidden)).toBe(true);
  });

  it('names Keyboard for a search that finds its keys, and goes to them', () => {
    const { panel, view, toc, entry } = settings();
    panel.applySearch('shortcut');
    layOut(view, () => 200);
    const shown = [...toc.querySelectorAll<HTMLElement>('.settings-toc-item')].filter((e) => !e.hidden).map((e) => e.dataset.section);
    expect(shown).toEqual(['keyboard']);
    entry('keyboard').click();
    const found = panel.element.querySelector<HTMLElement>('[data-key="keyBindingLists"]')!;
    expect(found.getBoundingClientRect().top).toBe(view.getBoundingClientRect().top);
  });
});

describe("Pane Settings' table of contents", () => {
  it('names Shell and Background, scrolls to each, and its column 98 px wide', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    await openPaneConfig(
      { container, terminal: { focus: vi.fn() }, shellPath: null, startCwd: null, initialCommand: null } as never,
      { background: () => null, setBackground: vi.fn(), restart: vi.fn() as never },
    );
    const panel = container.querySelector<HTMLElement>('.pane-config')!;
    const view = panel.querySelector<HTMLElement>('.pane-config-body')!;
    const toc = panel.querySelector<HTMLElement>('.pane-config-toc')!;
    expect([...panel.querySelector('.pane-config-main')!.children]).toEqual([toc, view]);
    layOut(view);
    const entry = (id: string) => toc.querySelector<HTMLButtonElement>(`[data-section="${id}"]`)!;
    expect([...toc.querySelectorAll('.settings-toc-item')].map((e) => e.textContent)).toEqual(['Shell', 'Background']);
    expect(current(toc)).toEqual(['shell']);
    entry('background').click();
    expect(view.scrollTop).toBe(Math.min(contentTop(view, 'background'), view.scrollHeight - view.clientHeight));
    expect(current(toc)).toEqual(['background']);
    // Up and Down stay in the panel: the pane hears no key.
    const heard = vi.fn();
    container.addEventListener('keydown', heard);
    entry('background').focus();
    entry('background').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(entry('shell'));
    expect(view.scrollTop).toBe(0);
    expect(heard).not.toHaveBeenCalled();
    // 272 px of settings and 98 of contents: 370, or the pane's width where narrower.
    expect(PANEL_PX).toBe(370);
    expect(css('dialogs.css')).toMatch(/\.pane-config \{[^}]*width: min\(370px, 100%\);/);
    const pane = { left: 0, top: 30, right: 800, bottom: 600, width: 800 };
    expect(slidIn({ left: 430, top: 54, right: 800, bottom: 600, width: 370 }, pane, 54)).toBe(true);
    expect(slidIn({ left: 520, top: 54, right: 800, bottom: 600, width: 280 }, pane, 54)).toBe(false);
  });
});
