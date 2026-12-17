import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';
import { labelMatches, searchTerms, stem, SYNONYMS } from '../src/settings-search';

const finds = (phrase: string, label: string) => labelMatches(label, searchTerms(phrase));

describe('the search\'s words', () => {
  it('finds the background sound setting by audio words, and the webpage row by Browse and its pages', () => {
    for (const phrase of ['music', 'audio', 'spectrum', 'visualizer', 'sound reactive']) expect(finds(phrase, 'Backgrounds may react to sound')).toBe(true);
    for (const phrase of ['browse', 'screensaver', 'shader']) expect(finds(phrase, 'Background webpage')).toBe(true);
  });

  it('stem their endings', () => {
    expect(stem('colors')).toBe('color');
    expect(stem('colored')).toBe('color');
    expect(stem('blinking')).toBe('blink');
    expect(stem('modified')).toBe('modify');
    expect(stem('padding')).toBe('pad');
    expect(stem('scrolling')).toBe('scroll');
    expect(stem('splits')).toBe('split');
    expect(stem('boxes')).toBe('box');
    expect(stem('focus')).toBe('focus');
  });

  it('find a label by a word, a part of one, a stem or a synonym', () => {
    expect(finds('pane', 'Equal pane sizes on split/close')).toBe(true);
    expect(finds('backg', 'Background color')).toBe(true);
    expect(finds('panes', 'Pane bar text size')).toBe(true);
    // The owner's: panel for pane, color for color, bar for split, picture for image, foreground for color.
    expect(finds('panel', 'Pane bar text size')).toBe(true);
    expect(finds('color', 'Background color')).toBe(true);
    expect(finds('colors', 'Default text color')).toBe(true);
    expect(finds('bar', 'Mini split rows')).toBe(true);
    expect(finds('picture', 'Background image')).toBe(true);
    expect(finds('foreground', 'Default text color')).toBe(true);
    expect(finds('blinking caret', 'Focused Cursor')).toBe(true);
    expect(finds('blinking', 'Focused Cursor')).toBe(true);
    expect(finds('transparency', 'Window opacity')).toBe(true);
    expect(finds('xyzzy', 'Window opacity')).toBe(false);
  });

  it('find with any word of the phrase, the ones that say nothing alone left out', () => {
    expect(finds('the font', 'Font size')).toBe(true);
    expect(finds('xyzzy font', 'Font size')).toBe(true);
    // "on" alone is no part of Font.
    expect(finds('show on', 'Font')).toBe(false);
    expect(searchTerms('')).toEqual([]);
    expect(searchTerms('  ')).toEqual([]);
  });

  it('have synonyms for the labels\' words, in lower case', () => {
    for (const [key, words] of Object.entries(SYNONYMS)) {
      expect(key).toBe(key.toLowerCase());
      for (const w of words) expect(w).toBe(w.toLowerCase());
    }
  });
});

describe('Settings\' search', () => {
  const made: SettingsPanel[] = [];
  afterEach(() => {
    for (const p of made.splice(0)) p.close();
    document.body.replaceChildren();
  });
  const panel = () => {
    const p = new SettingsPanel(vi.fn());
    p.loadValues(parseSettings('{}'));
    document.body.appendChild(p.element);
    made.push(p);
    return p;
  };
  const search = (p: SettingsPanel) => p.element.querySelector<HTMLInputElement>('.settings-header .settings-search')!;
  const type = (p: SettingsPanel, text: string) => {
    search(p).value = text;
    search(p).dispatchEvent(new Event('input'));
  };
  /** Shown as the search leaves it (jsdom lays nothing out): no ancestor left out or hidden. */
  const shown = (el: Element, p: SettingsPanel) => {
    for (let at: Element | null = el; at && at !== p.element; at = at.parentElement) {
      if (at.classList.contains('settings-search-hidden')) return false;
      if (at.hasAttribute('hidden') && !at.classList.contains('settings-search-open')) return false;
    }
    return true;
  };
  /** What shows in the body, in order: each setting's label, and | for a divider. */
  const view = (p: SettingsPanel) => [...p.element.querySelectorAll<HTMLElement>('.settings-body [data-search-label], .settings-body .settings-separator')]
    .filter((el) => shown(el, p))
    .map((el) => (el.classList.contains('settings-separator') ? '|' : el.dataset.searchLabel));

  it('sits right of the Settings title, before its ×', () => {
    const p = panel();
    const header = p.element.querySelector('.settings-header')!;
    expect([...header.children].map((c) => c.className)).toEqual(['settings-title', 'settings-search', 'settings-close']);
    expect(search(p).type).toBe('text');
    expect(search(p).autocomplete).toBe('off');
  });

  it('shows only what it finds, a divider between what is in different sections', () => {
    const p = panel();
    const all = view(p).length;
    type(p, 'color');
    // Color override's heading found: all of it.
    expect(view(p)).toEqual(['Default text color', 'Background color', 'Color override', 'Temperature', 'Saturation', 'Brightness', 'Contrast', '|', 'Focus outline color', 'Focus outline custom color', '|', 'Window chrome color']);
    type(p, 'font');
    // The font's keys too, in Settings > Keyboard (its Key bindings fold-out, opened and shown with them).
    expect(view(p)).toEqual(['Key bindings', 'Font bigger', 'Font smaller', 'Font size from Settings', '|', 'Font', 'Font size']);
    type(p, 'opacity mute');
    expect(view(p)).toEqual(['Background opacity', '|', 'Window opacity', '|', 'Mute at window start']);
    type(p, '');
    expect(view(p)).toHaveLength(all);
  });

  it('finds full screen mode and previous commands by their words and synonyms', () => {
    const p = panel();
    for (const phrase of ['fullscreen', 'menu bar', 'kiosk', 'maximized']) {
      type(p, phrase);
      expect(view(p)).toContain('Hide menu bar when maximized');
    }
    for (const phrase of ['history', 'previous', 'recent commands']) {
      type(p, phrase);
      expect(view(p)).toContain('Remember previous commands');
    }
  });

  it('opens a section to show what it found in it', () => {
    const p = panel();
    const section = [...p.element.querySelectorAll<HTMLElement>('.settings-expander')].find((h) => h.textContent === 'Color override')!.nextElementSibling as HTMLElement;
    expect(section.hidden).toBe(true);
    type(p, 'saturation');
    expect(view(p)).toEqual(['Color override', 'Saturation']);
    expect(shown(section, p)).toBe(true);
    // Its heading found: all of it.
    type(p, 'override');
    expect(view(p)).toEqual(['Color override', 'Temperature', 'Saturation', 'Brightness', 'Contrast']);
    type(p, '');
    expect(shown(section, p)).toBe(false);
  });

  it('finds Settings > Keyboard\'s key bindings whole by their name, and by an action\'s label its row alone, opening them', () => {
    const p = panel();
    const block = p.element.querySelector<HTMLElement>('.settings-group[data-section="keyboard"] [data-key="keyBindingLists"] + .settings-section')!;
    // Closed until a search finds something in them.
    expect(shown(block, p)).toBe(false);
    const rows = [...block.querySelectorAll<HTMLElement>('.settings-key-row')];
    expect(rows.length).toBeGreaterThan(3);
    for (const phrase of ['keyboard', 'shortcut']) {
      type(p, phrase);
      expect(shown(block, p)).toBe(true);
      expect(rows.every((r) => shown(r, p))).toBe(true);
      expect(shown(block.querySelector('.settings-key-reset-all')!, p)).toBe(true);
    }
    type(p, 'new tab');
    expect(shown(block, p)).toBe(true);
    expect(rows.filter((r) => shown(r, p)).map((r) => r.dataset.searchLabel)).toContain('New tab');
    expect(rows.some((r) => !shown(r, p))).toBe(true);
    type(p, 'opacity');
    expect(shown(block, p)).toBe(false);
    type(p, '');
    expect(shown(block, p)).toBe(false);
  });

  it('shows a setting\'s hint with it, and says when nothing is found', () => {
    const p = panel();
    type(p, 'page content');
    const hint = p.element.querySelector<HTMLElement>('[data-search-label="Allow Page Content"] + .settings-hint')!;
    expect(shown(hint, p)).toBe(true);
    const empty = p.element.querySelector<HTMLElement>('.settings-search-empty')!;
    expect(empty.hidden).toBe(true);
    type(p, 'xyzzy');
    expect(view(p)).toEqual([]);
    expect(empty.hidden).toBe(false);
  });

  it('leaves an Esc that ends an input method\'s composition to it', () => {
    const p = panel();
    p.open();
    search(p).focus();
    type(p, 'font');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
    expect(search(p).value).toBe('font');
    expect(p.element.classList.contains('settings-panel-open')).toBe(true);
  });

  it('is cleared by Esc in it, and as the panel closes', () => {
    const p = panel();
    p.open();
    search(p).focus();
    type(p, 'font');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(search(p).value).toBe('');
    expect(p.element.classList.contains('settings-panel-open')).toBe(true);
    type(p, 'font');
    p.close();
    expect(search(p).value).toBe('');
    expect(p.element.querySelector('.settings-search-hidden')).toBeNull();
  });
});

describe('Allow Page Content found by its words and its choices', () => {
  it.each(['allow', 'page content', 'consent', 'ask', 'ignore', 'graphics', 'inline', 'canvas', 'prompt'])('"%s" finds it', (phrase) => {
    expect(finds(phrase, 'Allow Page Content')).toBe(true);
  });
});

describe('Settings > Keyboard\'s key bindings found by their words', () => {
  it.each(['keyboard', 'keys', 'shortcut', 'hotkey', 'binding', 'keybinding', 'rebind', 'chord'])('"%s" finds them', (phrase) => {
    expect(finds(phrase, 'Key bindings')).toBe(true);
  });
});
