/**
 * The keyboard in Settings and Pane Settings (settings-keynav.ts): selection, moved by the arrows between the
 * table of contents and the settings, and a text field's typing, given by Enter or a printable key and taken
 * back by Esc.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const SHELLS = [{ name: 'Command Prompt', path: 'cmd.exe' }];
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async (cmd: string) => (cmd === 'list_shells' ? SHELLS : cmd === 'list_monospace_fonts' ? [] : null)) }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';
import { openPaneConfig } from '../src/pane-config';
import { isPrintable, KeyNav } from '../src/settings-keynav';

const made: SettingsPanel[] = [];
afterEach(() => {
  for (const p of made.splice(0)) p.close();
  document.body.replaceChildren();
});

/** `key` pressed where the keyboard is; whether something took it (its default prevented). */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(e);
  return e.defaultPrevented;
}

const active = () => document.activeElement as HTMLElement;
/** The setting the keyboard is on (its row's), or the TOC entry's section, or the element's class. */
const at = () => {
  const el = active();
  if (el.classList.contains('settings-toc-item')) return `toc:${el.dataset.section}`;
  return el.closest<HTMLElement>('[data-key]')?.dataset.key ?? el.className;
};

function settings() {
  const panel = new SettingsPanel(vi.fn());
  made.push(panel);
  panel.loadValues(parseSettings('{}'));
  document.body.appendChild(panel.element);
  panel.open();
  const search = panel.element.querySelector<HTMLInputElement>('.settings-search')!;
  return { panel, search };
}

describe('Settings from the keyboard', () => {
  it('opens with its search selected: no typing until a key starts it', () => {
    const { search } = settings();
    expect(active()).toBe(search);
    expect(search.dataset.keynav).toBe('selected');
    expect(search.readOnly).toBe(true);
  });

  it('a printable key on the selected search types it there and searches', () => {
    const { panel, search } = settings();
    press('t');
    expect(search.value).toBe('t');
    expect(search.dataset.keynav).toBe('typing');
    // Typing, the field's own keys (the engine puts them in: here, as it would).
    for (const k of 'ab') {
      expect(press(k)).toBe(false);
      search.setRangeText(k, search.value.length, search.value.length, 'end');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(search.value).toBe('tab');
    expect(search.dataset.keynav).toBe('typing');
    expect(search.readOnly).toBe(false);
    const shown = [...panel.element.querySelectorAll<HTMLElement>('.settings-toc-item')].filter((b) => !b.hidden).map((b) => b.dataset.section);
    expect(shown).toContain('tabs');
    expect(shown).not.toContain('font');
  });

  it('Esc while typing gives back the selection, the phrase kept; then clears it; then closes', () => {
    const { panel, search } = settings();
    press('x');
    press('Escape');
    expect(active()).toBe(search);
    expect(search.dataset.keynav).toBe('selected');
    expect(search.value).toBe('x');
    press('Escape');
    expect(search.value).toBe('');
    expect(panel.element.classList.contains('settings-panel-open')).toBe(true);
    press('Escape');
    expect(panel.element.classList.contains('settings-panel-open')).toBe(false);
  });

  it('Enter on the selected search gives it typing; Enter again commits and selects it', () => {
    const { search } = settings();
    expect(press('Enter')).toBe(true);
    expect(search.dataset.keynav).toBe('typing');
    press('Enter');
    expect(active()).toBe(search);
    expect(search.dataset.keynav).toBe('selected');
  });

  it('a pointer press on a field gives it typing at once', () => {
    const { search } = settings();
    search.blur();
    search.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    search.focus();
    expect(search.dataset.keynav).toBe('typing');
  });

  it('a pointer press gives typing even where the field gets no focus event (a window without the system focus)', () => {
    const { search } = settings();
    search.value = 'old';
    search.blur();
    // The window has not the system's focus: the field takes the keyboard, and no focusin reaches the panel.
    const hush = (e: Event) => e.stopPropagation();
    document.addEventListener('focusin', hush, true);
    search.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    search.focus();
    search.select();
    document.removeEventListener('focusin', hush, true);
    // The first key: the field's own (the engine puts it over the selection), not appended at the end.
    expect(press('n')).toBe(false);
    expect(search.dataset.keynav).toBe('typing');
    expect(search.value).toBe('old');
  });

  it('a field being typed in is still typed in once the window has the focus again', () => {
    const { search } = settings();
    search.blur();
    search.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    search.focus();
    expect(search.dataset.keynav).toBe('typing');
    // The window loses the system's focus (the field loses the keyboard to no element), and has it again.
    search.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    search.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(search.dataset.keynav).toBe('typing');
    expect(search.readOnly).toBe(false);
    expect(press('n')).toBe(false);
  });

  it('a field left for another element, or pressed off, is selected again when it is arrived at', () => {
    const { panel, search } = settings();
    press('x');
    expect(search.dataset.keynav).toBe('typing');
    // Lost to no element (the window), then a press elsewhere: forgotten.
    search.blur();
    const other = panel.element.querySelector<HTMLElement>('.settings-toc-item')!;
    other.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    expect(search.dataset.keynav).toBeUndefined();
    search.focus();
    expect(search.dataset.keynav).toBe('selected');
  });

  it('Down from the search goes to the first setting, then down and up the settings, and Up from the first back', () => {
    const { search } = settings();
    expect(press('ArrowDown')).toBe(true);
    // This Tab's checkbox is off (no tab here): its Make this the default link is the first control.
    expect(at()).toBe('settings-link');
    press('ArrowDown');
    expect(at()).toBe('allowPageContent');
    press('ArrowDown');
    expect(at()).toBe('frozenContentCapture');
    press('ArrowDown');
    // The Keyboard section's Key bindings fold-out (closed: its keys are not on the way).
    expect(at()).toBe('keyBindingLists');
    press('ArrowUp');
    press('ArrowUp');
    expect(at()).toBe('allowPageContent');
    press('ArrowUp');
    expect(at()).toBe('settings-link');
    press('ArrowUp');
    expect(active()).toBe(search);
    expect(search.dataset.keynav).toBe('selected');
  });

  it('skips what is hidden: a closed fold-out, the other background type', () => {
    const { panel } = settings();
    const keys: string[] = [];
    press('ArrowDown');
    for (let i = 0, last: Element | null = null; i < 400 && last !== active(); i++) {
      last = active();
      keys.push(at());
      press('ArrowDown');
    }
    expect(keys).toContain('defaultTextColor');
    expect(keys).not.toContain('overrideTemperature');
    expect(keys).not.toContain('backgroundPageUrl');
    expect(keys).toContain('backgroundImagePath');
    expect(keys.some((k) => k.includes('settings-key-'))).toBe(false);
    // Opened, Color override's sliders are on the way.
    const override = [...panel.element.querySelectorAll<HTMLButtonElement>('.settings-expander')].find((h) => h.textContent === 'Color override')!;
    override.click();
    override.focus();
    press('ArrowDown');
    expect(at()).toBe('overrideTemperature');
  });

  it('Left goes to the section in the table of contents, Right into a section, Up from the first entry to the search', () => {
    const { panel, search } = settings();
    press('ArrowDown');
    // This Tab's checkbox is off (no tab here): the first control is its link, then Content's.
    press('ArrowDown');
    press('ArrowLeft');
    expect(at()).toBe('toc:page-content');
    press('ArrowDown');
    expect(at()).toBe('toc:keyboard');
    press('ArrowDown');
    expect(at()).toBe('toc:clipboard');
    press('ArrowRight');
    expect(panel.element.querySelector('.settings-group[data-section="clipboard"]')!.contains(active())).toBe(true);
    expect(active()).toBe(panel.element.querySelector('.settings-group[data-section="clipboard"] input'));
    press('ArrowLeft');
    expect(at()).toBe('toc:clipboard');
    press('ArrowUp');
    press('ArrowUp');
    expect(at()).toBe('toc:page-content');
    press('ArrowUp');
    press('ArrowUp');
    expect(at()).toBe('toc:this-tab');
    press('ArrowUp');
    expect(active()).toBe(search);
    press('ArrowLeft');
    expect(active().classList.contains('settings-toc-item')).toBe(true);
  });

  it('a slider keeps Left and Right; Up and Down still move on', () => {
    const { panel } = settings();
    const slider = panel.element.querySelector<HTMLInputElement>('input[data-setting="fontSize"]')!;
    slider.focus();
    expect(press('ArrowRight')).toBe(false);
    expect(press('ArrowLeft')).toBe(false);
    expect(active()).toBe(slider);
    press('ArrowDown');
    expect(at()).toBe('terminalPadding');
  });

  it('Enter ticks a selected box, as Space does', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    made.push(panel);
    panel.loadValues(parseSettings('{}'));
    document.body.appendChild(panel.element);
    panel.open();
    const box = panel.element.querySelector<HTMLInputElement>('input[data-setting="warnMultiLinePaste"]')!;
    const was = box.checked;
    box.focus();
    expect(press('Enter')).toBe(true);
    expect(box.checked).toBe(!was);
    expect(changed).toHaveBeenCalledWith('warnMultiLinePaste', !was);
  });

  it('leaves a + waiting for its key alone', () => {
    const { panel } = settings();
    panel.element.querySelector<HTMLButtonElement>('[data-key="keyBindingLists"]')!.click();
    const add = panel.element.querySelector<HTMLButtonElement>('.settings-key-add')!;
    add.focus();
    add.click();
    press('ArrowDown');
    // The arrow was the key taken (its question asks about it): the keyboard stays with the row.
    expect(active().closest('.settings-key-row, .settings-key-clash')).not.toBeNull();
  });
});

describe('Pane Settings from the keyboard', () => {
  function pane() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    return { shellPath: 'cmd.exe', startCwd: null as string | null, initialCommand: null as string | null, container, terminal: { focus: vi.fn() } };
  }
  const panel = () => document.querySelector<HTMLElement>('.pane-config')!;

  it('Down from the shell selects Starting folder; a key types in it; Esc selects it again; Esc closes', async () => {
    const leaf = pane();
    await openPaneConfig(leaf, { restart: vi.fn(), background: () => null, setBackground: vi.fn() });
    expect(active().classList.contains('pane-config-shell')).toBe(true);
    press('ArrowDown');
    const field = active() as HTMLInputElement;
    expect(field.closest<HTMLElement>('[data-key]')!.dataset.key).toBe('startCwd');
    expect(field.dataset.keynav).toBe('selected');
    press('x');
    expect(field.value).toBe('x');
    expect(field.dataset.keynav).toBe('typing');
    // Typing: the arrows are the field's.
    expect(press('ArrowDown')).toBe(false);
    expect(active()).toBe(field);
    press('Escape');
    expect(panel().classList.contains('pane-config-open')).toBe(true);
    expect(active()).toBe(field);
    expect(field.dataset.keynav).toBe('selected');
    press('Enter');
    expect(field.dataset.keynav).toBe('typing');
    press('Enter');
    expect(field.dataset.keynav).toBe('selected');
    expect(panel().classList.contains('pane-config-open')).toBe(true);
    press('ArrowLeft');
    expect(at()).toBe('toc:shell');
    press('ArrowDown');
    expect(at()).toBe('toc:background');
    press('ArrowRight');
    expect(active().closest<HTMLElement>('[data-key]')!.dataset.key).toBe('background.type');
    press('Escape');
    expect(panel().classList.contains('pane-config-closing')).toBe(true);
  });
});

describe('a printable key', () => {
  it('is one character, with no Ctrl, Alt or Cmd; AltGr (Ctrl+Alt) gives one too', () => {
    const k = (key: string, init: KeyboardEventInit = {}) => isPrintable(new KeyboardEvent('keydown', { key, ...init }));
    expect(k('a')).toBe(true);
    expect(k(' ')).toBe(true);
    expect(k('A', { shiftKey: true })).toBe(true);
    expect(k('@', { ctrlKey: true, altKey: true })).toBe(true);
    expect(k('a', { ctrlKey: true })).toBe(false);
    expect(k('a', { altKey: true })).toBe(false);
    expect(k('a', { metaKey: true })).toBe(false);
    expect(k('Enter')).toBe(false);
    expect(k('ArrowDown')).toBe(false);
  });

  it('a field not typed in is not typing', () => {
    expect(KeyNav.typing(document.createElement('input'))).toBe(false);
    expect(KeyNav.typing(null)).toBe(false);
  });
});
