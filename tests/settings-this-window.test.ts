import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';

function panel(on = false) {
  const thisWindow = { maximizeFocusedPane: vi.fn(() => on), setMaximizeFocusedPane: vi.fn((v: boolean) => { on = v; }) };
  const p = new SettingsPanel(vi.fn(), { windowOpacity: true, thisWindow });
  p.loadValues(parseSettings('{}'));
  return { p, thisWindow };
}

const headings = (p: SettingsPanel) => [...p.element.querySelectorAll('.settings-group-heading')].map((h) => h.textContent);
const box = (p: SettingsPanel) => p.element.querySelector<HTMLInputElement>('.settings-group[data-section="this-window"] input[type="checkbox"]')!;

describe("Settings' This Window part", () => {
  it('comes first, with Maximize Focused Pane, off by default', () => {
    const { p } = panel();
    expect(headings(p)[0]).toBe('This Window');
    const group = p.element.querySelector('.settings-group[data-section="this-window"]')!;
    expect(group.textContent).toContain('Maximize Focused Pane');
    expect(box(p).checked).toBe(false);
  });

  it('is followed by a Global heading over the rest', () => {
    const { p } = panel();
    expect(headings(p)[1]).toBe('Global');
    expect(headings(p).indexOf('Content')).toBeGreaterThan(1);
  });

  it("shows the window's value, and sets it", () => {
    const { p, thisWindow } = panel(true);
    expect(box(p).checked).toBe(true);
    box(p).checked = false;
    box(p).dispatchEvent(new Event('change'));
    expect(thisWindow.setMaximizeFocusedPane).toHaveBeenLastCalledWith(false);
  });

  it('is in the table of contents', () => {
    const { p } = panel();
    expect(p.element.querySelector('.settings-toc')?.textContent).toContain('This Window');
  });

  it("shows the window's value at each open: a restore sets it after the panel loaded", () => {
    const thisWindow = { on: false, maximizeFocusedPane: () => thisWindow.on, setMaximizeFocusedPane: vi.fn() };
    const p = new SettingsPanel(vi.fn(), { windowOpacity: true, thisWindow });
    p.loadValues(parseSettings('{}'));
    thisWindow.on = true;
    p.open();
    expect(box(p).checked).toBe(true);
  });
});
