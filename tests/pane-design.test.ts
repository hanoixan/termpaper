import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async (cmd: string) => (cmd === 'list_shells' ? [{ name: 'Command Prompt', path: 'cmd.exe' }] : [])) }));

import { openPaneConfig, PANEL_SLIDE_MS, slidIn } from '../src/pane-config';
import { SettingsPanel } from '../src/settings-panel';
import { defaultSetting, parseSettings } from '../src/settings';
import { applyPaneHeaderSettings, createPaneHeader, releasePaneHeader } from '../src/pane-header';

const css = (file: string) => readFileSync(resolve(__dirname, '../src/styles', file), 'utf8');

afterEach(() => document.body.replaceChildren());

describe('Pane Settings', () => {
  it('slide in at the pane\'s right, under its bar, with the Settings panel\'s header', async () => {
    const container = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'pane-header';
    Object.defineProperty(bar, 'offsetHeight', { value: 18 });
    container.appendChild(bar);
    document.body.appendChild(container);
    const close = vi.fn();
    await openPaneConfig({ shellPath: 'cmd.exe', startCwd: null, initialCommand: null, container, terminal: { focus: close } }, { restart: vi.fn(), background: () => null, setBackground: vi.fn() });
    const panel = container.querySelector<HTMLElement>('.pane-config')!;
    expect(panel.classList.contains('pane-config-open')).toBe(true);
    expect(panel.style.getPropertyValue('--tp-pane-config-top')).toBe('18px');
    expect(panel.getAttribute('role')).toBe('dialog');
    const header = panel.firstElementChild!;
    expect(header.className).toBe('settings-header pane-config-header');
    expect(header.querySelector('.settings-title')!.textContent).toBe('Pane settings');
    expect(panel.querySelector('.pane-config-done')).toBeNull();
    // Its × closes it, as Settings' does.
    vi.useFakeTimers();
    try {
      header.querySelector<HTMLButtonElement>('.pane-config-close')!.click();
      // It slides out, as Settings does, then goes.
      expect(panel.isConnected).toBe(true);
      expect(panel.classList.contains('pane-config-open')).toBe(false);
      expect(panel.classList.contains('pane-config-closing')).toBe(true);
      panel.dispatchEvent(new Event('transitionend'));
      expect(panel.isConnected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('slide out at the Settings panel\'s speed, gone without a transition\'s end too', async () => {
    vi.useFakeTimers();
    try {
      const container = document.createElement('div');
      document.body.appendChild(container);
      await openPaneConfig({ shellPath: 'cmd.exe', startCwd: null, initialCommand: null, container, terminal: { focus: vi.fn() } }, { restart: vi.fn(), background: () => null, setBackground: vi.fn() });
      const panel = container.querySelector<HTMLElement>('.pane-config')!;
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(panel.classList.contains('pane-config-closing')).toBe(true);
      vi.advanceTimersByTime(PANEL_SLIDE_MS);
      expect(panel.isConnected).toBe(true);
      vi.advanceTimersByTime(100);
      expect(panel.isConnected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    const seconds = (rule: string) => Number(/transition: \w+ ([\d.]+)s ease/.exec(rule)?.[1]);
    const dialogs = /\.pane-config \{[^}]*\}/.exec(css('dialogs.css'))![0];
    const settings = /\.settings-panel \{[^}]*\}/.exec(css('settings.css'))![0];
    expect(seconds(dialogs) * 1000).toBe(PANEL_SLIDE_MS);
    expect(seconds(settings)).toBe(seconds(dialogs));
  });

  it('lie along the pane\'s right side from its bar to its bottom, 370 px wide or the pane\'s width', () => {
    const pane = { left: 0, top: 36, right: 600, bottom: 436, width: 600 };
    expect(slidIn({ left: 230, top: 54, right: 600, bottom: 436, width: 370 }, pane, 54)).toBe(true);
    // As wide as before their table of contents: no.
    expect(slidIn({ left: 320, top: 54, right: 600, bottom: 436, width: 280 }, pane, 54)).toBe(false);
    // Centered, as they were: no.
    expect(slidIn({ left: 115, top: 150, right: 485, bottom: 300, width: 370 }, pane, 54)).toBe(false);
    // Still sliding in.
    expect(slidIn({ left: 460, top: 54, right: 830, bottom: 436, width: 370 }, pane, 54)).toBe(false);
    expect(slidIn({ left: 0, top: 54, right: 200, bottom: 436, width: 200 }, { ...pane, right: 200, width: 200 }, 54)).toBe(true);
  });

  it('are styled to slide in from the right, under the bar', () => {
    const dialogs = css('dialogs.css');
    expect(dialogs).toMatch(/\.pane-config \{[^}]*top: var\(--tp-pane-config-top, 0px\);[^}]*right: 0;[^}]*bottom: 0;[^}]*width: min\(370px, 100%\);[^}]*transform: translateX\(100%\);[^}]*transition: transform 0\.2s ease;/);
    expect(dialogs).toMatch(/\.pane-config\.pane-config-open \{ transform: none; \}/);
    // The Settings panel's width (Pane Settings', with 2 characters more for its table of contents) and slide.
    expect(css('settings.css')).toMatch(/\.settings-panel \{[^}]*width: calc\(370px \+ 2ch\);[^}]*transition: right 0\.2s ease;/);
  });
});

describe('Settings\' pane bar', () => {
  const labels = (panel: SettingsPanel) => [...panel.element.querySelectorAll<HTMLElement>('.settings-label, .settings-row > span:not(.settings-mono)')]
    .map((el) => el.textContent ?? '');

  it("offers the bar's text size, 5 to 24 pt, 9 pt by default, first in Panes, Show Time Last Modified last there, off by default", () => {
    const panel = new SettingsPanel(vi.fn());
    panel.loadValues(parseSettings('{}'));
    const order = labels(panel);
    expect(order).not.toContain('Pane bar height');
    expect(order.indexOf('Show pane bar only on hover')).toBe(order.indexOf('Pane bar text size') + 1);
    expect(order.indexOf('Show Time Last Modified')).toBe(order.indexOf('Remember previous commands') + 1);
    expect(order.indexOf('Tab title size')).toBe(order.indexOf('Show Time Last Modified') + 1);
    expect(order).not.toContain('Pane shows change time');
    expect(panel.element.querySelector('input[data-setting="paneHeaderHeight"]')).toBeNull();
    const slider = panel.element.querySelector<HTMLInputElement>('input[data-setting="paneBarTextSizePt"]')!;
    expect([slider.min, slider.max, slider.value]).toEqual(['5', '24', '9']);
    expect(defaultSetting('paneBarTextSizePt')).toBe(9);
    // The old height is not converted: whatever was saved, the bar has the default 9 pt, and the key is gone.
    for (const old of ['{"paneHeaderHeight": 4}', '{"paneHeaderHeight": 30}']) {
      const s = parseSettings(old);
      expect(s.paneBarTextSizePt).toBe(9);
      expect('paneHeaderHeight' in s).toBe(false);
    }
    expect(parseSettings('{"paneBarTextSizePt": 12}').paneBarTextSizePt).toBe(12);
    expect(parseSettings('{"paneBarTextSizePt": 1}').paneBarTextSizePt).toBe(5);
    expect(parseSettings('{"paneBarTextSizePt": 99}').paneBarTextSizePt).toBe(24);
    expect(defaultSetting('paneShowsTimeModified')).toBe(false);
    expect(panel.element.querySelector<HTMLInputElement>('input[data-setting="paneShowsTimeModified"]')!.checked).toBe(false);
    panel.close();
  });

  it('shows the time where it was, with the setting on', () => {
    const header = createPaneHeader(Date.now());
    applyPaneHeaderSettings(header, parseSettings('{}'));
    expect(header.time.hidden).toBe(true);
    applyPaneHeaderSettings(header, parseSettings('{"paneShowsTimeModified": true}'));
    expect(header.time.hidden).toBe(false);
    // Between the title and the gear, as it was.
    expect([...header.el.children]).toEqual([header.icon, header.title, header.time, header.gear]);
    releasePaneHeader(header);
  });
});
