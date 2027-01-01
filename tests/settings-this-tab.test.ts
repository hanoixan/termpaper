import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';

function panel(on = false) {
  const thisTab = { maximizeFocusedPane: vi.fn(() => on), setMaximizeFocusedPane: vi.fn((v: boolean) => { on = v; }) };
  const p = new SettingsPanel(vi.fn(), { windowOpacity: true, thisTab });
  p.loadValues(parseSettings('{}'));
  document.body.appendChild(p.element);
  return { p, thisTab };
}

const headings = (p: SettingsPanel) => [...p.element.querySelectorAll('.settings-group-heading')].map((h) => h.textContent);
const group = (p: SettingsPanel) => p.element.querySelector<HTMLElement>('.settings-group[data-section="this-tab"]')!;
const box = (p: SettingsPanel) => group(p).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const link = (p: SettingsPanel) => [...group(p).querySelectorAll<HTMLButtonElement>('.settings-link')].find((b) => b.textContent === 'Make this the default')!;
const byDefault = (p: SettingsPanel) => p.element.querySelector<HTMLInputElement>('input[data-setting="maximizeFocusedPaneByDefault"]')!;

describe("Settings' This Tab part", () => {
  it('comes first, with Maximize Focused Pane, off by default', () => {
    const { p } = panel();
    expect(headings(p)[0]).toBe('This Tab');
    expect(group(p).textContent).toContain('Maximize Focused Pane');
    expect(group(p).querySelector<HTMLElement>('[data-key="maximizeFocusedPane"]')!.dataset.searchLabel).toBe('Maximize Focused Pane (This Tab)');
    expect(box(p).checked).toBe(false);
  });

  it('says the other panes keep the Minimum Unfocused Pane Size', () => {
    const { p } = panel();
    expect(group(p).textContent).toContain('Minimum Unfocused Pane Size');
    expect(group(p).textContent).not.toContain('4 rows');
  });

  it('is followed by a Global heading over the rest', () => {
    const { p } = panel();
    expect(headings(p)[1]).toBe('Global');
    expect(headings(p).indexOf('Content')).toBeGreaterThan(1);
  });

  it("shows the selected tab's value, and sets it", () => {
    const { p, thisTab } = panel(true);
    expect(box(p).checked).toBe(true);
    box(p).checked = false;
    box(p).dispatchEvent(new Event('change'));
    expect(thisTab.setMaximizeFocusedPane).toHaveBeenLastCalledWith(false);
  });

  it('is in the table of contents', () => {
    const { p } = panel();
    expect(p.element.querySelector('.settings-toc')?.textContent).toContain('This Tab');
  });

  it("shows the tab's value at each open, and when told another tab is selected", () => {
    const thisTab = { on: false, maximizeFocusedPane: () => thisTab.on, setMaximizeFocusedPane: vi.fn() };
    const p = new SettingsPanel(vi.fn(), { windowOpacity: true, thisTab });
    p.loadValues(parseSettings('{}'));
    thisTab.on = true;
    p.open();
    expect(box(p).checked).toBe(true);
    thisTab.on = false;
    p.loadThisTab();
    expect(box(p).checked).toBe(false);
  });

  it('links to Maximize Focused Pane by Default in Tabs, giving it the keyboard without changing it', () => {
    const { p } = panel();
    expect(link(p)).toBeTruthy();
    link(p).click();
    expect(document.activeElement).toBe(byDefault(p));
    expect(byDefault(p).checked).toBe(false);
  });

  it('clears a search before it goes there', () => {
    const { p } = panel();
    const search = p.element.querySelector<HTMLInputElement>('input.settings-search')!;
    search.value = 'font';
    search.dispatchEvent(new Event('input'));
    link(p).click();
    expect(search.value).toBe('');
    expect(document.activeElement).toBe(byDefault(p));
  });
});
