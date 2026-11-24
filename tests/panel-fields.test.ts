/**
 * The owner's hand check of ui-design: a text field's own menu in Settings and in Pane Settings keeps the panel
 * open and its commands work on the field; Pane Settings lie over the pane, scrolling nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async (cmd: string) => (cmd === 'list_shells' ? [{ name: 'Command Prompt', path: 'cmd.exe' }] : [])) }));

import { suppressBrowserMenus } from '../src/context-menu';
import { useClipboardForChecks } from '../src/clipboard';
import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';
import { openPaneConfig } from '../src/pane-config';
import { promptPresetName } from '../src/preset-ui';
import { readFileSync } from 'fs';
import { resolve } from 'path';

let stop: () => void;
const copies: string[] = [];
beforeEach(() => {
  stop = suppressBrowserMenus(document);
  copies.length = 0;
  useClipboardForChecks({ read: async () => 'pasted', write: async (t: string) => { copies.push(t); } });
});
afterEach(() => {
  stop();
  useClipboardForChecks(null);
  document.body.replaceChildren();
});

/** A right click on `field` with all its text selected, then the menu's `label` pressed as the mouse does. */
function useMenu(field: HTMLInputElement, label: string): void {
  field.focus();
  field.setSelectionRange(0, field.value.length);
  field.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, button: 2 }));
  const item = [...document.querySelectorAll<HTMLElement>('.termpaper-field-menu .split-menu-item')].find((i) => i.textContent === label)!;
  item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
  item.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
  item.click();
}

const menuShown = () => document.querySelector<HTMLElement>('.termpaper-field-menu')?.style.display === 'block';

describe('a field\'s menu in Settings', () => {
  it('copies the field\'s text and leaves Settings open; Cut and Paste work on the field', async () => {
    const panel = new SettingsPanel(vi.fn());
    panel.loadValues(parseSettings('{}'));
    document.body.appendChild(panel.element);
    panel.open();
    const search = panel.element.querySelector<HTMLInputElement>('.settings-search')!;
    search.value = 'font';
    useMenu(search, 'Copy');
    await vi.waitFor(() => expect(copies).toEqual(['font']));
    expect(panel.element.classList.contains('settings-panel-open')).toBe(true);
    expect(search.value).toBe('font');
    useMenu(search, 'Cut');
    expect(search.value).toBe('');
    expect(panel.element.classList.contains('settings-panel-open')).toBe(true);
    useMenu(search, 'Paste');
    await vi.waitFor(() => expect(search.value).toBe('pasted'));
    panel.close();
  });

  it('closes alone at an Esc, the panel and its search staying', () => {
    const panel = new SettingsPanel(vi.fn());
    document.body.appendChild(panel.element);
    panel.open();
    const search = panel.element.querySelector<HTMLInputElement>('.settings-search')!;
    search.value = 'font';
    search.focus();
    search.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    expect(menuShown()).toBe(true);
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(menuShown()).toBe(false);
    expect(search.value).toBe('font');
    expect(panel.element.classList.contains('settings-panel-open')).toBe(true);
    panel.close();
  });
});

describe('Pane Settings', () => {
  async function open() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const leaf = { shellPath: 'cmd.exe', startCwd: null as string | null, initialCommand: null as string | null, container, terminal: { focus: vi.fn() } };
    await openPaneConfig(leaf, { restart: vi.fn(), background: () => null, setBackground: vi.fn() });
    return { leaf, panel: container.querySelector<HTMLElement>('.pane-config')! };
  }

  it('keep open at their field\'s menu, whose Copy copies, and at an Esc that closes the menu', async () => {
    const { panel } = await open();
    const folder = panel.querySelector<HTMLInputElement>('input')!;
    folder.value = 'C:/work';
    useMenu(folder, 'Copy');
    await vi.waitFor(() => expect(copies).toEqual(['C:/work']));
    expect(panel.isConnected).toBe(true);
    folder.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    folder.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(menuShown()).toBe(false);
    expect(panel.isConnected).toBe(true);
  });

  it('take the keyboard without scrolling the pane, which they lie over', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const { leaf, panel } = await open();
    const shell = panel.querySelector<HTMLElement>('.pane-config-shell')!;
    const call = focus.mock.calls[focus.mock.contexts.indexOf(shell)];
    expect(call?.[0]).toEqual({ preventScroll: true });
    focus.mockRestore();
    // A scroll that came anyway (a focus of the engine's own) is taken back.
    Object.defineProperty(leaf.container, 'scrollLeft', { configurable: true, writable: true, value: 120 });
    leaf.container.dispatchEvent(new Event('scroll'));
    expect(leaf.container.scrollLeft).toBe(0);
  });
});

describe('the preset name box', () => {
  it('stays open at its field\'s menu, whose Paste puts the text in it, and at an Esc that closes the menu', async () => {
    const asked = promptPresetName(10, 10, async () => false);
    const field = document.querySelector<HTMLInputElement>('.preset-name-box input')!;
    useMenu(field, 'Paste');
    await vi.waitFor(() => expect(field.value).toBe('pasted'));
    expect(field.isConnected).toBe(true);
    field.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(menuShown()).toBe(false);
    expect(field.isConnected).toBe(true);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await expect(asked).resolves.toBeNull();
  });
});

describe('the page', () => {
  it('is clipped, never scrolled, and a scroll that comes anyway is put back', () => {
    const base = readFileSync(resolve(__dirname, '../src/styles/base.css'), 'utf8');
    expect(base).toMatch(/html, body \{ overflow: clip; \}/);
    const html = document.documentElement;
    let top = 40;
    Object.defineProperty(html, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    document.dispatchEvent(new Event('scroll'));
    expect(top).toBe(0);
    delete (html as unknown as { scrollTop?: number }).scrollTop;
  });
});
