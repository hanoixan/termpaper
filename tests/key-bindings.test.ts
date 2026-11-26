/**
 * Settings > Keyboard: Termpaper's own key bindings (keys/bindings.ts), the keys pipeline asking them
 * (keys/clipboard-keys.ts, keys/font-keys.ts), and the editor with its clash questions (settings-keys.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTIONS, Bindings, chordOf, normalChord, parseKeyBindings, shownChord } from '../src/keys/bindings';
import { clipboardKeyOf } from '../src/keys/clipboard-keys';
import { fontKeyBound } from '../src/keys/font-keys';
import { KeyboardSettings, programClash } from '../src/settings-keys';
import { parseSettings } from '../src/settings';

const key = (init: Partial<KeyboardEvent> & { key: string; code?: string }) => ({
  code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init,
}) as Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

afterEach(() => {
  document.body.replaceChildren();
});

describe('a chord', () => {
  it('names letters, digits and punctuation by their place, other keys by name, modifiers in one order', () => {
    expect(chordOf(key({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+T');
    expect(chordOf(key({ key: 'с', code: 'KeyC', ctrlKey: true }))).toBe('Ctrl+C'); // a Russian layout's C key
    expect(chordOf(key({ key: ',', code: 'Comma', metaKey: true }))).toBe('Cmd+Comma');
    expect(chordOf(key({ key: '<', code: 'Comma', ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+Comma');
    expect(chordOf(key({ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }))).toBe('Alt+ArrowLeft');
    expect(chordOf(key({ key: 'F11', code: 'F11', altKey: true }))).toBe('Alt+F11');
    expect(chordOf(key({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull();
  });

  it('is spelled one way, and shown with its key\'s face', () => {
    expect(normalChord('shift+ctrl+t')).toBe('Ctrl+Shift+T');
    expect(normalChord('Cmd+Comma')).toBe('Cmd+Comma');
    expect(normalChord('Ctrl+Ctrl+A')).toBeNull();
    expect(normalChord('Ctrl+Shift')).toBeNull();
    expect(normalChord('Hyper+A')).toBeNull();
    expect(shownChord('Ctrl+Shift+Comma')).toBe('Ctrl+Shift+,');
    expect(shownChord('Alt+ArrowLeft')).toBe('Alt+←');
  });
});

describe('the bindings', () => {
  it('have every action of Settings > Keyboard, each with its defaults on Windows and Linux and on the Mac', () => {
    const ids = ACTIONS.map((a) => a.id);
    for (const id of ['openSettings', 'openPaneSettings', 'fontBigger', 'copy', 'paste', 'newTab', 'closeTab', 'splitRight', 'focusLeft', 'toggleMaximized'] as const) expect(ids).toContain(id);
    expect(new Bindings({}, false).chords('openSettings')).toEqual(['Ctrl+Comma']);
    expect(new Bindings({}, true).chords('openSettings')).toEqual(['Cmd+Comma']);
    expect(new Bindings({}, false).chords('copy')).toEqual(['Ctrl+Shift+C', 'Ctrl+Insert']);
  });

  it('spell every default chord the one way a key press is spelled', () => {
    for (const mac of [false, true]) {
      for (const a of ACTIONS) for (const c of new Bindings({}, mac).chords(a.id)) expect(normalChord(c)).toBe(c);
    }
  });

  it('share no key between two actions by default', () => {
    for (const mac of [false, true]) {
      const all = ACTIONS.flatMap((a) => new Bindings({}, mac).chords(a.id));
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('match an unchanged action as it always was, a changed one by its chords alone', () => {
    const builtin = vi.fn(() => true);
    const unchanged = new Bindings({}, false);
    expect(unchanged.matches('fontBigger', key({ key: '+', code: 'NumpadAdd', ctrlKey: true }), builtin)).toBe(true);
    const changed = new Bindings({ fontBigger: ['Ctrl+Shift+F8'] }, false);
    expect(changed.matches('fontBigger', key({ key: '+', code: 'NumpadAdd', ctrlKey: true }), builtin)).toBe(false);
    expect(changed.matches('fontBigger', key({ key: 'F8', code: 'F8', ctrlKey: true, shiftKey: true }), builtin)).toBe(true);
    const unbound = new Bindings({ fontBigger: [] }, false);
    expect(unbound.matches('fontBigger', key({ key: '=', code: 'Equal', ctrlKey: true }), builtin)).toBe(false);
  });

  it('say which action has a key, and which other one would clash', () => {
    const b = new Bindings({ newTab: ['Ctrl+Comma'], openSettings: [] }, false);
    expect(b.actionOf(key({ key: ',', code: 'Comma', ctrlKey: true }))).toBe('newTab');
    expect(b.holder('Ctrl+Comma', 'openSettings')).toBe('newTab');
    expect(b.holder('Ctrl+Comma', 'newTab')).toBeNull();
    expect(b.actionOfChord('Alt+F11')).toBe('toggleMaximized');
  });

  it('are saved as the actions changed, junk left out, and read back from settings.json', () => {
    expect(parseKeyBindings({ copy: ['ctrl+alt+c', 'nonsense+'], bogus: ['Ctrl+A'], paste: 'Ctrl+V', newTab: [] }))
      .toEqual({ copy: ['Ctrl+Alt+C'], newTab: [] });
    expect(parseSettings('{}').keyBindings).toEqual({});
    expect(parseSettings('{"keyBindings":{"openSettings":["Ctrl+Shift+F9"]}}').keyBindings).toEqual({ openSettings: ['Ctrl+Shift+F9'] });
  });
});

describe('the keys pipeline asks the bindings', () => {
  const state = (bindings: Bindings) => ({ platform: 'windows' as const, ctrlVPastes: true, hasSelection: true, bindings });

  it('copies and pastes with the keys as bound', () => {
    const plain = new Bindings({}, false);
    expect(clipboardKeyOf(key({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }), state(plain))).toBe('copy');
    expect(clipboardKeyOf(key({ key: 'c', code: 'KeyC', ctrlKey: true }), state(plain))).toBe('copy'); // with a selection
    const moved = new Bindings({ copy: ['Ctrl+Alt+C'] }, false);
    expect(clipboardKeyOf(key({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }), state(moved))).toBeNull();
    expect(clipboardKeyOf(key({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true }), state(moved))).toBe('copy');
    expect(clipboardKeyOf(key({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true }), state(moved))).toBe('paste');
  });

  it('makes the font bigger, smaller and as set with the keys as bound', () => {
    const plain = new Bindings({}, false);
    expect(fontKeyBound(key({ key: '=', code: 'Equal', ctrlKey: true }), false, plain)).toBe('bigger');
    const moved = new Bindings({ fontBigger: ['Ctrl+Shift+F8'], fontReset: [] }, false);
    expect(fontKeyBound(key({ key: '=', code: 'Equal', ctrlKey: true }), false, moved)).toBeNull();
    expect(fontKeyBound(key({ key: 'F8', code: 'F8', ctrlKey: true, shiftKey: true }), false, moved)).toBe('bigger');
    expect(fontKeyBound(key({ key: '0', code: 'Digit0', ctrlKey: true }), false, moved)).toBeNull();
    expect(fontKeyBound(key({ key: '-', code: 'Minus', ctrlKey: true }), false, moved)).toBe('smaller');
  });
});

describe('Settings > Keyboard', () => {
  function editor(user = {}) {
    const section = document.createElement('div');
    document.body.appendChild(section);
    const save = vi.fn();
    const k = new KeyboardSettings(section, save);
    k.load(user);
    const row = (id: string) => section.querySelector<HTMLElement>(`.settings-key-row[data-action="${id}"]`)!;
    const question = () => section.querySelector<HTMLElement>('.settings-key-clash');
    const pressOn = (el: HTMLElement, init: KeyboardEventInit) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    return { section, save, k, row, question, pressOn };
  }

  it('shows each action with its keys, and Change, Unbind and Default in the Tab order', () => {
    const t = editor();
    expect(t.section.querySelectorAll('.settings-key-row')).toHaveLength(ACTIONS.length);
    const r = t.row('openSettings');
    expect(r.querySelector('.settings-key-chords')!.textContent).toMatch(/^(Ctrl|Cmd)\+,$/);
    for (const b of r.querySelectorAll('button')) expect(b.tabIndex).toBe(0);
    expect((r.querySelector('.settings-key-reset') as HTMLButtonElement).disabled).toBe(true);
    expect(t.row('splitRight').querySelector('.settings-key-chords')!.textContent).toContain('held together');
  });

  it('takes the next key pressed on Change; Esc leaves it as it was', () => {
    const t = editor();
    const change = t.row('openSettings').querySelector<HTMLButtonElement>('.settings-key-change')!;
    change.click();
    expect(change.textContent).toBe('Press a key…');
    t.pressOn(change, { key: 'Escape' });
    expect(change.textContent).toBe('Change');
    expect(t.save).not.toHaveBeenCalled();
    change.click();
    t.pressOn(change, { key: 'Shift', shiftKey: true });
    expect(change.textContent).toBe('Press a key…');
    t.pressOn(change, { key: 'F9', code: 'F9', ctrlKey: true, shiftKey: true });
    expect(t.save).toHaveBeenLastCalledWith({ openSettings: ['Ctrl+Shift+F9'] });
    expect(t.row('openSettings').querySelector('.settings-key-chords')!.textContent).toBe('Ctrl+Shift+F9');
  });

  it('asks before taking a key another of Termpaper\'s actions has, and resolves it only by unbinding it there', () => {
    const t = editor();
    t.k.propose('openSettings', 'Ctrl+Shift+T');
    expect(t.question()!.textContent).toContain('Ctrl+Shift+T is already New tab');
    expect(t.save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(t.question()!.querySelector('.settings-key-clash-yes'));
    // Cancel (Esc) leaves both as they were.
    t.question()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(t.question()).toBeNull();
    expect(t.save).not.toHaveBeenCalled();
    t.k.propose('openSettings', 'Ctrl+Shift+T');
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-yes')!.click();
    expect(t.save).toHaveBeenLastCalledWith({ newTab: [], openSettings: ['Ctrl+Shift+T'] });
    expect(t.row('newTab').querySelector('.settings-key-chords')!.textContent).toBe('None');
  });

  it('asks before taking a key programs commonly use, and keeps it once confirmed', () => {
    const t = editor();
    t.k.propose('newTab', 'Ctrl+R');
    expect(t.question()!.textContent).toContain("Programs commonly use Ctrl+R: it searches a shell's history");
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-no')!.click();
    expect(t.save).not.toHaveBeenCalled();
    t.k.propose('newTab', 'Ctrl+R');
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-yes')!.click();
    expect(t.save).toHaveBeenLastCalledWith({ newTab: ['Ctrl+R'] });
    expect(programClash('A')).toBe('types a character');
    expect(programClash('F5')).toBe("is a program's function key");
    expect(programClash('Ctrl+Shift+F9')).toBeNull();
  });

  it('gives Esc to a question or a Change waiting for its key, and to Settings only after', () => {
    const t = editor();
    expect(t.k.escape()).toBe(false);
    t.k.propose('newTab', 'Ctrl+R');
    expect(t.k.escape()).toBe(true);
    expect(t.question()).toBeNull();
    const change = t.row('newTab').querySelector<HTMLButtonElement>('.settings-key-change')!;
    change.click();
    expect(t.k.escape()).toBe(true);
    expect(change.textContent).toBe('Change');
    expect(t.k.escape()).toBe(false);
    expect(t.save).not.toHaveBeenCalled();
  });

  it('unbinds one, puts one back, and puts them all back', () => {
    const t = editor({ newTab: ['Ctrl+Shift+F7'], copy: ['Ctrl+Alt+C'] });
    t.row('closeTab').querySelector<HTMLButtonElement>('.settings-key-unbind')!.click();
    expect(t.save).toHaveBeenLastCalledWith({ newTab: ['Ctrl+Shift+F7'], copy: ['Ctrl+Alt+C'], closeTab: [] });
    t.row('newTab').querySelector<HTMLButtonElement>('.settings-key-reset')!.click();
    expect(t.save).toHaveBeenLastCalledWith({ copy: ['Ctrl+Alt+C'], closeTab: [] });
    t.section.querySelector<HTMLButtonElement>('.settings-key-reset-all')!.click();
    expect(t.save).toHaveBeenLastCalledWith({});
  });
});
