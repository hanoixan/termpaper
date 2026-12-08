import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { Terminal } from '@xterm/xterm';
import { applyCursor, BLINK_MS, cursorOptions, FOCUSED_CURSORS, UNFOCUSED_CURSORS } from '../src/cursor-style';
import { parseSettings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';

describe('Settings\' cursor', () => {
  it('is a horizontal line in the focused pane and a faint one elsewhere by default', () => {
    const s = parseSettings('{}');
    expect(s.focusedCursor).toBe('underline');
    expect(s.unfocusedCursor).toBe('faintUnderline');
    expect(cursorOptions(s.focusedCursor, s.unfocusedCursor)).toEqual({ cursorStyle: 'underline', cursorBlink: false, cursorBlinkInterval: 500, cursorInactiveStyle: 'faintUnderline' });
    expect(BLINK_MS).toBe(500);
  });

  it('draws each style as xterm\'s options', () => {
    expect(cursorOptions('block', 'outline')).toMatchObject({ cursorStyle: 'block', cursorBlink: false, cursorInactiveStyle: 'outline' });
    expect(cursorOptions('bar', 'none')).toMatchObject({ cursorStyle: 'bar', cursorBlink: false, cursorInactiveStyle: 'none' });
    expect(cursorOptions('blinkingBar', 'faintBar')).toMatchObject({ cursorStyle: 'bar', cursorBlink: true, cursorInactiveStyle: 'faintBar' });
    expect(cursorOptions('underline', 'underline')).toMatchObject({ cursorStyle: 'underline', cursorBlink: false, cursorInactiveStyle: 'underline' });
    expect(cursorOptions('blinkingUnderline', 'faintUnderline')).toEqual({ cursorStyle: 'underline', cursorBlink: true, cursorBlinkInterval: BLINK_MS, cursorInactiveStyle: 'faintUnderline' });
  });

  it('takes the default for a style it does not know', () => {
    const s = parseSettings('{"focusedCursor": "faintUnderline", "unfocusedCursor": 3}');
    expect(s.focusedCursor).toBe('underline');
    expect(s.unfocusedCursor).toBe('faintUnderline');
    expect(parseSettings('{"focusedCursor": "blinkingUnderline", "unfocusedCursor": "blinkingBar"}')).toMatchObject({ focusedCursor: 'blinkingUnderline', unfocusedCursor: 'faintUnderline' });
  });

  it('keeps a saved choice of the vertical line styles', () => {
    expect(parseSettings('{"focusedCursor": "block", "unfocusedCursor": "faintBar"}')).toMatchObject({ focusedCursor: 'block', unfocusedCursor: 'faintBar' });
    expect(parseSettings('{"focusedCursor": "blinkingBar", "unfocusedCursor": "bar"}')).toMatchObject({ focusedCursor: 'blinkingBar', unfocusedCursor: 'bar' });
  });

  it('is set on a terminal, and set again as it changes', () => {
    const term = new Terminal();
    applyCursor(term, parseSettings('{}'));
    expect(term.options).toMatchObject({ cursorStyle: 'underline', cursorBlink: false, cursorBlinkInterval: 500, cursorInactiveStyle: 'faintUnderline' });
    applyCursor(term, parseSettings('{"focusedCursor": "blinkingUnderline"}'));
    expect(term.options).toMatchObject({ cursorStyle: 'underline', cursorBlink: true, cursorInactiveStyle: 'faintUnderline' });
    applyCursor(term, parseSettings('{"focusedCursor": "block", "unfocusedCursor": "none"}'));
    expect(term.options).toMatchObject({ cursorStyle: 'block', cursorBlink: false, cursorInactiveStyle: 'none' });
    term.dispose();
  });

  it('is a section of its own between Clipboard and Font, listing the styles in order', () => {
    const panel = new SettingsPanel(vi.fn());
    panel.loadValues(parseSettings('{}'));
    const body = panel.element.querySelector('.settings-body')!;
    const sections = [...body.querySelectorAll<HTMLElement>(':scope > .settings-group')].map((g) => g.dataset.section);
    expect(sections.slice(sections.indexOf('cursor') - 1, sections.indexOf('cursor') + 2)).toEqual(['clipboard', 'cursor', 'font']);
    const cursor = body.querySelector<HTMLElement>('.settings-group[data-section="cursor"]')!;
    expect(cursor.querySelector('.settings-group-heading')!.textContent).toBe('Cursor');
    expect([...cursor.querySelectorAll<HTMLElement>('[data-search-label]')].map((r) => r.dataset.searchLabel)).toEqual(['Focused Cursor', 'Unfocused Cursor']);
    const options = (label: string) => {
      const row = [...body.querySelectorAll<HTMLElement>('[data-search-label]')].find((r) => r.dataset.searchLabel === label)!;
      const select = row.querySelector('select')!;
      return { labels: [...select.options].map((o) => o.textContent), value: select.value };
    };
    expect(options('Focused Cursor')).toEqual({ labels: ['Block', 'Vertical Line', 'Blinking Vertical Line', 'Horizontal Line', 'Blinking Horizontal Line'], value: 'underline' });
    expect(options('Unfocused Cursor')).toEqual({ labels: ['Invisible', 'Block outline', 'Faint Vertical Line', 'Vertical Line', 'Faint Horizontal Line', 'Horizontal Line'], value: 'faintUnderline' });
    expect(FOCUSED_CURSORS.map((c) => c.value)).toEqual(['block', 'bar', 'blinkingBar', 'underline', 'blinkingUnderline']);
    expect(UNFOCUSED_CURSORS.map((c) => c.value)).toEqual(['none', 'outline', 'faintBar', 'bar', 'faintUnderline', 'underline']);
    panel.close();
  });
});
