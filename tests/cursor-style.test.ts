import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { Terminal } from '@xterm/xterm';
import { applyCursor, BLINK_MS, cursorOptions, FOCUSED_CURSORS, UNFOCUSED_CURSORS } from '../src/cursor-style';
import { parseSettings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';

describe('Settings\' cursor', () => {
  it('is a blinking vertical line in the focused pane and a faint one elsewhere by default', () => {
    const s = parseSettings('{}');
    expect(s.focusedCursor).toBe('blinkingBar');
    expect(s.unfocusedCursor).toBe('faintBar');
    expect(cursorOptions(s.focusedCursor, s.unfocusedCursor)).toEqual({ cursorStyle: 'bar', cursorBlink: true, cursorBlinkInterval: 500, cursorInactiveStyle: 'faintBar' });
    expect(BLINK_MS).toBe(500);
  });

  it('draws each style as xterm\'s options', () => {
    expect(cursorOptions('block', 'outline')).toMatchObject({ cursorStyle: 'block', cursorBlink: false, cursorInactiveStyle: 'outline' });
    expect(cursorOptions('bar', 'none')).toMatchObject({ cursorStyle: 'bar', cursorBlink: false, cursorInactiveStyle: 'none' });
    expect(cursorOptions('blinkingBar', 'faintBar')).toMatchObject({ cursorStyle: 'bar', cursorBlink: true, cursorInactiveStyle: 'faintBar' });
  });

  it('takes the default for a style it does not know', () => {
    const s = parseSettings('{"focusedCursor": "underline", "unfocusedCursor": 3}');
    expect(s.focusedCursor).toBe('blinkingBar');
    expect(s.unfocusedCursor).toBe('faintBar');
    expect(parseSettings('{"focusedCursor": "block", "unfocusedCursor": "faintBar"}')).toMatchObject({ focusedCursor: 'block', unfocusedCursor: 'faintBar' });
  });

  it('is set on a terminal, and set again as it changes', () => {
    const term = new Terminal();
    applyCursor(term, parseSettings('{}'));
    expect(term.options).toMatchObject({ cursorStyle: 'bar', cursorBlink: true, cursorBlinkInterval: 500, cursorInactiveStyle: 'faintBar' });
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
    expect(options('Focused Cursor')).toEqual({ labels: ['Block', 'Vertical Line', 'Blinking Vertical Line'], value: 'blinkingBar' });
    expect(options('Unfocused Cursor')).toEqual({ labels: ['Invisible', 'Block outline', 'Faint Vertical Line', 'Vertical Line'], value: 'faintBar' });
    expect(FOCUSED_CURSORS).toHaveLength(3);
    expect(UNFOCUSED_CURSORS).toHaveLength(4);
    panel.close();
  });
});
