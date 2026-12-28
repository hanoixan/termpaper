/**
 * Settings > Keyboard: Termpaper's own key bindings (keys/bindings.ts), the keys pipeline asking them
 * (keys/clipboard-keys.ts, keys/font-keys.ts), and the editor with its clash questions (settings-keys.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTIONS, activeActions, Bindings, chordOf, normalChord, parseKeyBindings, shownChord } from '../src/keys/bindings';
import type { KeyPlatform } from '../src/keys/clipboard-keys';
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

const PLATFORMS: readonly KeyPlatform[] = ['windows', 'linux', 'mac'];

describe('the bindings', () => {
  it('have every action of Settings > Keyboard, each with its defaults on Windows, Linux and the Mac', () => {
    const ids = ACTIONS.map((a) => a.id);
    for (const id of ['openSettings', 'openPaneSettings', 'fontBigger', 'copy', 'paste', 'newTab', 'closeTab', 'splitRight', 'focusLeft', 'toggleMaximized'] as const) expect(ids).toContain(id);
    expect(new Bindings({}, 'windows').chords('openSettings')).toEqual(['Ctrl+Comma']);
    expect(new Bindings({}, 'mac').chords('openSettings')).toEqual(['Cmd+Comma']);
    expect(new Bindings({}, 'linux').chords('copy')).toEqual(['Ctrl+Shift+C', 'Ctrl+Insert', 'Ctrl+C']);
    expect(new Bindings({}, 'mac').chords('copy')).toEqual(['Cmd+C']);
  });

  it("give Paste the platform's defaults: Ctrl+V and Ctrl+Shift+V on Windows, Ctrl+Shift+V on Linux, Cmd+V and Ctrl+Shift+V on the Mac", () => {
    expect(new Bindings({}, 'windows').chords('paste')).toEqual(['Ctrl+V', 'Ctrl+Shift+V']);
    expect(new Bindings({}, 'linux').chords('paste')).toEqual(['Ctrl+Shift+V']);
    expect(new Bindings({}, 'mac').chords('paste')).toEqual(['Cmd+V', 'Ctrl+Shift+V']);
  });

  it('spell every default chord the one way a key press is spelled', () => {
    for (const p of PLATFORMS) {
      for (const a of ACTIONS) for (const c of new Bindings({}, p).chords(a.id)) expect(normalChord(c)).toBe(c);
    }
  });

  it('share no key between two actions by default', () => {
    for (const p of PLATFORMS) {
      const all = ACTIONS.flatMap((a) => new Bindings({}, p).chords(a.id));
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('match an unchanged action as it always was, a changed one by its chords alone', () => {
    const builtin = vi.fn(() => true);
    const unchanged = new Bindings({}, 'windows');
    expect(unchanged.matches('fontBigger', key({ key: '+', code: 'NumpadAdd', ctrlKey: true }), builtin)).toBe(true);
    const changed = new Bindings({ fontBigger: ['Ctrl+Shift+F8'] }, 'windows');
    expect(changed.matches('fontBigger', key({ key: '+', code: 'NumpadAdd', ctrlKey: true }), builtin)).toBe(false);
    expect(changed.matches('fontBigger', key({ key: 'F8', code: 'F8', ctrlKey: true, shiftKey: true }), builtin)).toBe(true);
    const unbound = new Bindings({ fontBigger: [] }, 'windows');
    expect(unbound.matches('fontBigger', key({ key: '=', code: 'Equal', ctrlKey: true }), builtin)).toBe(false);
  });

  it('say which action has a key, and which other one would clash', () => {
    const b = new Bindings({ newTab: ['Ctrl+Comma'], openSettings: [] }, 'windows');
    expect(b.actionOf(key({ key: ',', code: 'Comma', ctrlKey: true }))).toBe('newTab');
    expect(b.holder('Ctrl+Comma', 'openSettings')).toBe('newTab');
    expect(b.holder('Ctrl+Comma', 'newTab')).toBeNull();
    expect(b.actionOfChord('Alt+F11')).toBe('toggleMaximized');
  });

  it("leave Copy's Ctrl+C out of the keys always Termpaper's (it is the program's with nothing selected), yet a clash", () => {
    const b = new Bindings({}, 'linux');
    expect(b.actionOf(key({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBeNull();
    expect(b.actionOfChord('Ctrl+C')).toBeNull();
    expect(b.allChords()).not.toContain('Ctrl+C');
    expect(b.allChords()).toContain('Ctrl+Shift+C');
    expect(b.holder('Ctrl+C', 'newTab')).toBe('copy');
  });

  it('add a key to a list, remove one, move one from another action, and revert one, saving only what differs from the defaults', () => {
    const b = new Bindings({}, 'windows');
    const added = b.added('paste', 'Shift+Insert');
    expect(added).toEqual({ paste: ['Ctrl+V', 'Ctrl+Shift+V', 'Shift+Insert'] });
    // A key already in the list: nothing changes.
    expect(b.added('paste', 'Ctrl+V')).toEqual({});
    const removed = new Bindings(added, 'windows').removed('paste', 'Ctrl+V');
    expect(removed).toEqual({ paste: ['Ctrl+Shift+V', 'Shift+Insert'] });
    // Every key removed: an empty list (unbound), saved.
    expect(new Bindings({}, 'windows').removed('closePane', 'Alt+Shift+Delete')).toEqual({ closePane: [] });
    // Back to the defaults' keys, in any order: nothing saved for it.
    const back = new Bindings(new Bindings({}, 'windows').removed('paste', 'Ctrl+V'), 'windows').added('paste', 'Ctrl+V');
    expect(back).toEqual({});
    expect(new Bindings({ paste: [], newTab: ['Ctrl+R'] }, 'windows').reverted('paste')).toEqual({ newTab: ['Ctrl+R'] });
    expect(new Bindings({}, 'windows').moved('Ctrl+Shift+T', 'newTab', 'openSettings'))
      .toEqual({ newTab: [], openSettings: ['Ctrl+Comma', 'Ctrl+Shift+T'] });
  });

  it('are saved as the actions changed, junk left out, read back from settings.json; the older keyBindings is not read', () => {
    expect(parseKeyBindings({ copy: ['ctrl+alt+c', 'nonsense+'], bogus: ['Ctrl+A'], paste: 'Ctrl+V', newTab: [] }))
      .toEqual({ copy: ['Ctrl+Alt+C'], newTab: [] });
    expect(parseSettings('{}').keyBindingLists).toEqual({});
    expect(parseSettings('{"keyBindingLists":{"openSettings":["Ctrl+Shift+F9"]}}').keyBindingLists).toEqual({ openSettings: ['Ctrl+Shift+F9'] });
    const old = parseSettings('{"keyBindings":{"openSettings":["Ctrl+Shift+F9"]},"ctrlVPastes":false}');
    expect(old.keyBindingLists).toEqual({});
    expect('keyBindings' in old).toBe(false);
    expect('ctrlVPastes' in old).toBe(false);
  });
});

describe('the keys pipeline asks the bindings', () => {
  const state = (bindings: Bindings) => ({ platform: 'windows' as const, hasSelection: true, bindings });

  it('copies and pastes with the keys as bound', () => {
    const plain = new Bindings({}, 'windows');
    expect(clipboardKeyOf(key({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }), state(plain))).toBe('copy');
    expect(clipboardKeyOf(key({ key: 'c', code: 'KeyC', ctrlKey: true }), state(plain))).toBe('copy'); // with a selection
    const moved = new Bindings({ copy: ['Ctrl+Alt+C'] }, 'windows');
    expect(clipboardKeyOf(key({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }), state(moved))).toBeNull();
    expect(clipboardKeyOf(key({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true }), state(moved))).toBe('copy');
    expect(clipboardKeyOf(key({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true }), state(moved))).toBe('paste');
  });

  it('makes the font bigger, smaller and as set with the keys as bound', () => {
    const plain = new Bindings({}, 'windows');
    expect(fontKeyBound(key({ key: '=', code: 'Equal', ctrlKey: true }), false, plain)).toBe('bigger');
    const moved = new Bindings({ fontBigger: ['Ctrl+Shift+F8'], fontReset: [] }, 'windows');
    expect(fontKeyBound(key({ key: '=', code: 'Equal', ctrlKey: true }), false, moved)).toBeNull();
    expect(fontKeyBound(key({ key: 'F8', code: 'F8', ctrlKey: true, shiftKey: true }), false, moved)).toBe('bigger');
    expect(fontKeyBound(key({ key: '0', code: 'Digit0', ctrlKey: true }), false, moved)).toBeNull();
    expect(fontKeyBound(key({ key: '-', code: 'Minus', ctrlKey: true }), false, moved)).toBe('smaller');
  });
});

describe('Settings > Keyboard', () => {
  function editor(user = {}, platform: KeyPlatform = 'windows') {
    const section = document.createElement('div');
    document.body.appendChild(section);
    const save = vi.fn();
    const k = new KeyboardSettings(section, save, platform);
    k.load(user);
    const row = (id: string) => section.querySelector<HTMLElement>(`.settings-key-row[data-action="${id}"]`)!;
    const keysOf = (id: string) => [...row(id).querySelectorAll('.settings-key-chord')].map((c) => c.textContent);
    const removeOf = (id: string, chord: string) => row(id).querySelector<HTMLButtonElement>(`.settings-key-binding[data-chord="${chord}"] .settings-key-remove`)!;
    const add = (id: string) => row(id).querySelector<HTMLButtonElement>('.settings-key-add')!;
    const reset = (id: string) => row(id).querySelector<HTMLButtonElement>('.settings-key-reset')!;
    const question = () => section.querySelector<HTMLElement>('.settings-key-clash');
    const pressOn = (el: HTMLElement, init: KeyboardEventInit) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    return { section, save, k, row, keysOf, removeOf, add, reset, question, pressOn };
  }

  it('shows each action as "name [↺] [+]", its keys under it each with its [−] at the left, all in the Tab order', () => {
    const t = editor();
    expect(t.section.querySelectorAll('.settings-key-row')).toHaveLength(activeActions().length);
    const r = t.row('paste');
    const head = r.querySelector('.settings-key-head')!;
    expect([...head.children].map((c) => c.textContent)).toEqual(['Paste', '↺', '+']);
    const lines = [...r.querySelectorAll('.settings-key-list .settings-key-binding')];
    expect(lines.map((l) => [...l.children].map((c) => c.textContent))).toEqual([['−', 'Ctrl+V'], ['−', 'Ctrl+Shift+V']]);
    for (const b of r.querySelectorAll('button')) expect(b.tabIndex).toBe(0);
    // Back to the defaults: nothing to put back.
    expect(t.reset('paste').disabled).toBe(true);
    expect(t.section.querySelector<HTMLButtonElement>('.settings-key-reset-all')!.disabled).toBe(true);
    // A note where the defaults' chords do not say it all; Copy's Ctrl+C says when it copies.
    expect(t.row('splitRight').querySelector('.settings-key-note')!.textContent).toContain('held together');
    expect(t.row('copy').querySelector('.settings-key-binding[data-chord="Ctrl+C"]')!.textContent).toContain('while text is selected');
  });

  it("shows each platform's Paste keys", () => {
    expect(editor({}, 'linux').keysOf('paste')).toEqual(['Ctrl+Shift+V']);
    document.body.replaceChildren();
    expect(editor({}, 'mac').keysOf('paste')).toEqual(['Cmd+V', 'Ctrl+Shift+V']);
  });

  it('adds the next key pressed on +; Esc leaves it as it was', () => {
    const t = editor();
    const add = t.add('openSettings');
    add.click();
    expect(add.textContent).toBe('Press a key…');
    t.pressOn(add, { key: 'Escape' });
    expect(add.textContent).toBe('+');
    expect(t.save).not.toHaveBeenCalled();
    add.click();
    t.pressOn(add, { key: 'Shift', shiftKey: true });
    expect(add.textContent).toBe('Press a key…');
    t.pressOn(add, { key: 'F9', code: 'F9', ctrlKey: true, shiftKey: true });
    expect(t.save).toHaveBeenLastCalledWith({ openSettings: ['Ctrl+Comma', 'Ctrl+Shift+F9'] });
    expect(t.keysOf('openSettings')).toEqual(['Ctrl+,', 'Ctrl+Shift+F9']);
    expect(t.reset('openSettings').disabled).toBe(false);
  });

  it('removes a key with its −, the keyboard going to the next key, and shows None for an empty list', () => {
    const t = editor();
    t.removeOf('paste', 'Ctrl+V').click();
    expect(t.save).toHaveBeenLastCalledWith({ paste: ['Ctrl+Shift+V'] });
    expect(t.keysOf('paste')).toEqual(['Ctrl+Shift+V']);
    expect(document.activeElement).toBe(t.removeOf('paste', 'Ctrl+Shift+V'));
    t.removeOf('paste', 'Ctrl+Shift+V').click();
    expect(t.save).toHaveBeenLastCalledWith({ paste: [] });
    expect(t.row('paste').querySelector('.settings-key-none')!.textContent).toBe('None');
    expect(document.activeElement).toBe(t.add('paste'));
  });

  it('asks before taking a key another of Termpaper\'s actions has, and moves it only once confirmed', () => {
    const t = editor();
    t.k.propose('openSettings', 'Ctrl+Shift+T');
    expect(t.question()!.textContent).toContain('Ctrl+Shift+T is already New tab');
    expect(t.row('openSettings').contains(t.question())).toBe(true);
    expect(t.save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(t.question()!.querySelector('.settings-key-clash-yes'));
    // Cancel (Esc) leaves both as they were.
    t.question()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(t.question()).toBeNull();
    expect(t.save).not.toHaveBeenCalled();
    t.k.propose('openSettings', 'Ctrl+Shift+T');
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-yes')!.click();
    expect(t.save).toHaveBeenLastCalledWith({ newTab: [], openSettings: ['Ctrl+Comma', 'Ctrl+Shift+T'] });
    expect(t.row('newTab').querySelector('.settings-key-none')!.textContent).toBe('None');
  });

  it('asks before taking a key programs commonly use, and keeps it once confirmed; not for Copy\'s Ctrl+C', () => {
    const t = editor();
    t.k.propose('newTab', 'Ctrl+R');
    expect(t.question()!.textContent).toContain("Programs commonly use Ctrl+R: it searches a shell's history");
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-no')!.click();
    expect(t.save).not.toHaveBeenCalled();
    t.k.propose('newTab', 'Ctrl+R');
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-yes')!.click();
    expect(t.save).toHaveBeenLastCalledWith({ newTab: ['Ctrl+Shift+T', 'Ctrl+R'] });
    expect(programClash('A')).toBe('types a character');
    expect(programClash('F5')).toBe("is a program's function key");
    expect(programClash('Ctrl+Shift+F9')).toBeNull();
    // Copy's Ctrl+C removed and added back: no question (it copies only with a selection).
    t.removeOf('copy', 'Ctrl+C').click();
    t.k.propose('copy', 'Ctrl+C');
    expect(t.question()).toBeNull();
    expect(t.save).toHaveBeenLastCalledWith({ newTab: ['Ctrl+Shift+T', 'Ctrl+R'] });
  });

  it('gives Esc to a question or a + waiting for its key, and to Settings only after', () => {
    const t = editor();
    expect(t.k.escape()).toBe(false);
    t.k.propose('newTab', 'Ctrl+R');
    expect(t.k.escape()).toBe(true);
    expect(t.question()).toBeNull();
    const add = t.add('newTab');
    add.click();
    expect(t.k.escape()).toBe(true);
    expect(add.textContent).toBe('+');
    expect(t.k.escape()).toBe(false);
    expect(t.save).not.toHaveBeenCalled();
  });

  it('puts one action back at its defaults with ↺ once confirmed, and all of them with Reset all keys once confirmed', () => {
    const t = editor({ newTab: ['Ctrl+Shift+F7'], paste: ['Ctrl+Shift+V'] });
    t.reset('paste').click();
    expect(t.question()!.textContent).toContain('Put back the default keys of Paste (Ctrl+V, Ctrl+Shift+V)?');
    expect(document.activeElement).toBe(t.question()!.querySelector('.settings-key-clash-yes'));
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-no')!.click();
    expect(t.save).not.toHaveBeenCalled();
    t.reset('paste').click();
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-yes')!.click();
    expect(t.save).toHaveBeenLastCalledWith({ newTab: ['Ctrl+Shift+F7'] });
    expect(t.keysOf('paste')).toEqual(['Ctrl+V', 'Ctrl+Shift+V']);
    expect(t.reset('paste').disabled).toBe(true);
    expect(document.activeElement).toBe(t.add('paste'));
    const all = t.section.querySelector<HTMLButtonElement>('.settings-key-reset-all')!;
    all.click();
    expect(t.question()!.textContent).toContain('every action');
    t.question()!.querySelector<HTMLButtonElement>('.settings-key-clash-yes')!.click();
    expect(t.save).toHaveBeenLastCalledWith({});
    expect(all.disabled).toBe(true);
  });
});
