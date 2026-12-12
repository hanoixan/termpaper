/**
 * macOS's menu bar with Termpaper's menus (src/app-menu.ts): the model a window sends of its bar, and an item
 * chosen doing what the bar's control does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
const listeners = new Map<string, (e: { payload: unknown }) => void>();
let focusChanged: ((e: { payload: boolean }) => void) | null = null;
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (event: string, fn: (e: { payload: unknown }) => void) => { listeners.set(event, fn); return () => {}; },
    onFocusChanged: async (fn: (e: { payload: boolean }) => void) => { focusChanged = fn; return () => {}; },
  }),
}));

import { AppMenu, barTabs, chooseItem, type AppMenuHandlers } from '../src/app-menu';

function tab(id: string, title: string, active = false): HTMLElement {
  const el = document.createElement('div');
  el.className = `titlebar-tab${active ? ' active' : ''}`;
  el.dataset.tabId = id;
  const label = document.createElement('span');
  label.className = 'tab-title';
  label.dataset.full = title;
  label.textContent = title.length > 5 ? `${title.slice(0, 2)}…` : title;
  el.appendChild(label);
  return el;
}

function handlers(): AppMenuHandlers & Record<string, ReturnType<typeof vi.fn>> {
  return {
    action: vi.fn(), closeWindow: vi.fn(), newTab: vi.fn(), newWindow: vi.fn(), templateTab: vi.fn(),
    templateWindow: vi.fn(), preset: vi.fn(), loadSet: vi.fn(), selectTab: vi.fn(), about: vi.fn(),
  };
}

describe('the app menu', () => {
  let bar: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockClear();
    listeners.clear();
    bar = document.createElement('div');
    bar.append(tab('a', 'one'), tab('b', 'a long title', true));
    document.body.appendChild(bar);
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("reads the tabs' whole titles, not the cut ones", () => {
    expect(barTabs(bar)).toEqual([{ id: 'a', title: 'one' }, { id: 'b', title: 'a long title' }]);
  });

  it('routes each item to what the bar does', () => {
    const h = handlers();
    expect(chooseItem('tp.action.newTab', h)).toBe(true);
    expect(h.action).toHaveBeenCalledWith('newTab');
    chooseItem('tp.newTab.shell.zsh', h);
    expect(h.newTab).toHaveBeenCalledWith('zsh');
    chooseItem('tp.newWindow.shell.Git Bash', h);
    expect(h.newWindow).toHaveBeenCalledWith('Git Bash');
    chooseItem('tp.newTab.template.dev.x', h);
    expect(h.templateTab).toHaveBeenCalledWith('dev.x');
    chooseItem('tp.newWindow.template.dev', h);
    expect(h.templateWindow).toHaveBeenCalledWith('dev');
    chooseItem('tp.newWindow.preset.work', h);
    expect(h.preset).toHaveBeenCalledWith('work');
    chooseItem('tp.set.mine', h);
    expect(h.loadSet).toHaveBeenCalledWith('mine');
    chooseItem('tp.tab.b', h);
    expect(h.selectTab).toHaveBeenCalledWith('b');
    // About Termpaper, from the app menu and from Help.
    expect(chooseItem('tp.about', h)).toBe(true);
    expect(chooseItem('tp.about.help', h)).toBe(true);
    expect(h.about).toHaveBeenCalledTimes(2);
    chooseItem('tp.closeWindow', h);
    expect(h.closeWindow).toHaveBeenCalledOnce();
    expect(chooseItem('tp.heading.Templates', h)).toBe(false);
    expect(chooseItem('termpaper-select-all', h)).toBe(false);
  });

  it('sends the model at once, again on a change, once for a burst, and always as the window takes the focus', async () => {
    const h = handlers();
    let sets = ['s1'];
    const menu = new AppMenu(bar, {
      shells: () => ['zsh'], templates: () => [], presets: () => ['p'], sets: () => sets, currentSet: () => 's1', activeTab: () => 'b',
    }, h);
    expect(invoke).toHaveBeenCalledTimes(1);
    const first = invoke.mock.calls[0]!;
    expect(first[0]).toBe('app_menu_model');
    const model = (first[1] as { model: Record<string, unknown> }).model;
    expect(model).toMatchObject({ shells: ['zsh'], presets: ['p'], sets: ['s1'], currentSet: 's1', activeTab: 'b' });
    expect((model.keys as Record<string, string[]>).newTab).toBeDefined();
    // Nothing changed: nothing sent.
    menu.changed();
    vi.advanceTimersByTime(200);
    expect(invoke).toHaveBeenCalledTimes(1);
    // A tab added and a set made: one send.
    bar.appendChild(tab('c', 'three'));
    sets = ['s1', 's2'];
    menu.changed();
    await vi.advanceTimersByTimeAsync(200);
    expect(invoke).toHaveBeenCalledTimes(2);
    // The focus: sent though unchanged.
    focusChanged?.({ payload: true });
    expect(invoke).toHaveBeenCalledTimes(3);
    // An item chosen comes back as an event.
    listeners.get('app-menu')?.({ payload: 'tp.tab.a' });
    expect(h.selectTab).toHaveBeenCalledWith('a');
  });
});
