import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';
import { setPlatformScrollBar } from '../src/scroll-bar';
import { setPlatformChrome } from '../src/chrome';

const settings = () => parseSettings('{}');
/** The nearest element around a setting's label that holds its control. */
function rowOf(panel: SettingsPanel, label: string): HTMLElement {
  let el = [...panel.element.querySelectorAll('span, div')].find((e) => e.children.length === 0 && e.textContent === label)!.parentElement!;
  while (!el.querySelector('input, select')) el = el.parentElement!;
  return el;
}

describe('the Settings panel', () => {
  it('shows each setting\'s value, drop-down lists included', () => {
    const panel = new SettingsPanel(vi.fn());
    panel.loadValues({ ...settings(), spawnBehavior: 'newTab', frozenContentCapture: 'screen', fontSize: 20, showTabActivity: false });
    expect(rowOf(panel, 'Spawn behavior').querySelector('select')!.value).toBe('newTab');
    expect(rowOf(panel, 'Frozen Content Capture').querySelector('select')!.value).toBe('screen');
    expect(rowOf(panel, 'Font size').querySelector<HTMLInputElement>('input')!.value).toBe('20');
    expect(rowOf(panel, 'Show tab activity').querySelector<HTMLInputElement>('input')!.checked).toBe(false);
  });

  it('reports each change with its setting and a value of its type', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    panel.loadValues(settings());
    const select = rowOf(panel, 'Frozen Content Capture').querySelector('select')!;
    select.value = 'screen';
    select.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('frozenContentCapture', 'screen');
    const box = rowOf(panel, 'Show tab activity').querySelector<HTMLInputElement>('input')!;
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('showTabActivity', false);
    const temperature = rowOf(panel, 'Temperature').querySelector<HTMLInputElement>('input')!;
    temperature.value = '50';
    temperature.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('overrideTemperature', 0.5);
  });

  it('leaves Window opacity out where the window cannot be made see-through (Linux with no compositor)', () => {
    const shown = new SettingsPanel(vi.fn());
    expect(shown.element.textContent).toContain('Window opacity');
    const hidden = new SettingsPanel(vi.fn(), { windowOpacity: false });
    hidden.loadValues(settings());
    expect(hidden.element.textContent).not.toContain('Window opacity');
    // Its section goes with it: no two separators in a row.
    const body = hidden.element.querySelector('.settings-body')!;
    const seps = [...body.children].map((el) => el.classList.contains('settings-separator'));
    expect(seps.some((sep, i) => sep && seps[i + 1])).toBe(false);
  });
});

describe('the scroll bar settings', () => {
  it('show the platform values while unset, and go back to it', () => {
    setPlatformScrollBar({ width: 17, inset: 0, hide: true });
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    panel.loadValues(settings());
    const hide = rowOf(panel, 'Hide scroll bar');
    const box = hide.querySelector<HTMLInputElement>('input')!;
    const system = hide.querySelector<HTMLButtonElement>('button')!;
    expect(box.checked).toBe(true);
    expect(system.disabled).toBe(true);
    const width = rowOf(panel, 'Scroll bar width');
    expect(width.querySelector<HTMLInputElement>('input')!.value).toBe('16');
    expect(width.querySelector('.settings-value')!.textContent).toBe('16px (default)');

    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('hideScrollbar', false);
    panel.loadValues({ ...settings(), hideScrollbar: false, scrollbarWidth: 6 });
    expect(box.checked).toBe(false);
    expect(system.disabled).toBe(false);
    expect(system.textContent).toBe('System: On');
    expect(width.querySelector('.settings-value')!.textContent).toBe('6px');
    system.click();
    expect(changed).toHaveBeenLastCalledWith('hideScrollbar', undefined);
    // A double click on the slider: the platform's width, unset.
    const slider = width.querySelector<HTMLInputElement>('input')!;
    slider.dispatchEvent(new MouseEvent('click', { detail: 2 }));
    expect(changed).toHaveBeenLastCalledWith('scrollbarWidth', undefined);
    expect(slider.value).toBe('16');
  });

  it('are absent from settings.json until set, and taken only of their types', () => {
    const none = parseSettings('{}');
    expect('hideScrollbar' in none || 'scrollbarWidth' in none).toBe(false);
    const set = parseSettings(JSON.stringify({ hideScrollbar: false, scrollbarWidth: 9 }));
    expect(set.hideScrollbar).toBe(false);
    expect(set.scrollbarWidth).toBe(9);
    const wrong = parseSettings(JSON.stringify({ hideScrollbar: 'no', scrollbarWidth: '9' }));
    expect(wrong.hideScrollbar).toBeUndefined();
    expect(wrong.scrollbarWidth).toBeUndefined();
  });
});

describe('parseSettings', () => {
  it('takes a known setting only with its default\'s type', () => {
    const s = parseSettings(JSON.stringify({ fontSize: 18, showTabActivity: 'yes', spawnBehavior: 'newTab', unknown: 1 }));
    expect(s.fontSize).toBe(18);
    expect(s.showTabActivity).toBe(true);
    expect(s.spawnBehavior).toBe('newTab');
    expect('unknown' in s).toBe(false);
  });
});

describe('the Window chrome color setting', () => {
  it('shows the platform\'s colour while unset, and goes back to it', () => {
    setPlatformChrome({ active: '#202020', inactive: '#202020' });
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    panel.loadValues(settings());
    const row = rowOf(panel, 'Window chrome color');
    const picker = row.querySelector<HTMLInputElement>('input[type="color"]')!;
    const system = row.querySelector<HTMLButtonElement>('button')!;
    expect(picker.value).toBe('#202020');
    expect(picker.title).toBe('#202020');
    expect(system.disabled).toBe(true);

    picker.value = '#336699';
    picker.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('windowChromeColor', '#336699');
    panel.loadValues({ ...settings(), windowChromeColor: '#336699' });
    expect(system.disabled).toBe(false);
    expect(system.title).toBe('The system\'s: #202020');
    system.click();
    expect(changed).toHaveBeenLastCalledWith('windowChromeColor', undefined);
  });

  it('is offered whether or not Window opacity is', () => {
    const panel = new SettingsPanel(vi.fn(), { windowOpacity: false });
    expect(panel.element.textContent).toContain('Window chrome color');
  });

  it('is off in the system\'s frame, which has the system\'s colour, and says so', () => {
    setPlatformChrome({ active: '#202020', inactive: '#202020' });
    const panel = new SettingsPanel(vi.fn(), { windowOpacity: true, systemFrame: true });
    panel.loadValues({ ...settings(), windowChromeColor: '#336699' });
    const row = rowOf(panel, 'Window chrome color');
    expect(row.querySelector<HTMLInputElement>('input[type="color"]')!.disabled).toBe(true);
    expect(row.querySelector<HTMLInputElement>('input[type="color"]')!.value).toBe('#202020');
    expect(row.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true);
    expect(panel.element.textContent).toContain('In the system frame, the title bar is the system\'s color.');
  });
});

describe('the Window frame setting', () => {
  it('is Termpaper or System, said to apply at the next start', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    // A run in Termpaper's frame, with Termpaper chosen (the default is the system's).
    panel.loadValues({ ...settings(), windowFrame: 'termpaper' });
    const select = rowOf(panel, 'Window frame').querySelector('select')!;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([['termpaper', 'Termpaper'], ['system', 'System']]);
    expect(select.value).toBe('termpaper');
    expect(rowOf(panel, 'Window frame').nextElementSibling!.textContent).toBe('Applies at the next start.');
    select.value = 'system';
    select.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('windowFrame', 'system');
    // Saved, but not this run's frame: the note says what to do.
    panel.loadValues({ ...settings(), windowFrame: 'system' });
    expect(rowOf(panel, 'Window frame').nextElementSibling!.textContent)
      .toBe('System applies at the next start: close every Termpaper window, then open Termpaper again.');
    // A run in the system's frame, with Termpaper chosen.
    const system = new SettingsPanel(vi.fn(), { windowOpacity: true, systemFrame: true });
    system.loadValues({ ...settings(), windowFrame: 'termpaper' });
    expect(rowOf(system, 'Window frame').nextElementSibling!.textContent)
      .toBe('Termpaper applies at the next start: close every Termpaper window, then open Termpaper again.');
    system.loadValues({ ...settings(), windowFrame: 'system' });
    expect(rowOf(system, 'Window frame').nextElementSibling!.textContent).toBe('Applies at the next start.');
    // The window keeps its frame (read at start): the chrome colour stays on.
    expect(rowOf(panel, 'Window chrome color').querySelector<HTMLInputElement>('input')!.disabled).toBe(false);
  });

  it('offers Mica only where the frame can have it', () => {
    expect(new SettingsPanel(vi.fn()).element.textContent).not.toContain('Mica backdrop');
    const changed = vi.fn();
    const panel = new SettingsPanel(changed, { windowOpacity: true, systemFrame: true, mica: true });
    panel.loadValues(settings());
    const box = rowOf(panel, 'Mica backdrop').querySelector<HTMLInputElement>('input')!;
    expect(box.checked).toBe(false);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('windowMica', true);
  });
});

describe('Settings: copy and paste', () => {
  it('Ctrl+V pastes: the platform\'s while unset (off on Linux), said so, and back to it', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    panel.loadValues(settings());
    const row = rowOf(panel, 'Ctrl+V pastes');
    const box = row.querySelector<HTMLInputElement>('input')!;
    const system = row.querySelector<HTMLButtonElement>('button')!;
    expect(box.checked).toBe(false);
    expect(system.disabled).toBe(true);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('ctrlVPastes', true);
    panel.loadValues({ ...settings(), ctrlVPastes: true });
    expect(box.checked).toBe(true);
    expect(system.textContent).toBe('System: Off');
    system.click();
    expect(changed).toHaveBeenLastCalledWith('ctrlVPastes', undefined);
    expect('ctrlVPastes' in settings()).toBe(false);
    expect(parseSettings('{"ctrlVPastes":"yes"}').ctrlVPastes).toBeUndefined();
  });

  it('the multi-line paste warning (on by default) and Shift+right-click to the program (off by default)', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    panel.loadValues(settings());
    const warn = rowOf(panel, 'Warn before a multi-line paste').querySelector<HTMLInputElement>('input')!;
    const shift = rowOf(panel, 'Shift+right-click goes to the program').querySelector<HTMLInputElement>('input')!;
    expect([warn.checked, shift.checked]).toEqual([true, false]);
    warn.checked = false;
    warn.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('warnMultiLinePaste', false);
    shift.checked = true;
    shift.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('shiftRightClickToProgram', true);
    const osc = rowOf(panel, 'Programs may set the clipboard').querySelector<HTMLInputElement>('input')!;
    expect(osc.checked).toBe(true);
    osc.checked = false;
    osc.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('programsSetClipboard', false);
  });
});
