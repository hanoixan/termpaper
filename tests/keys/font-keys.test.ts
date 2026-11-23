/**
 * The font size keys (src/keys/font-keys.ts): Ctrl++ (with Shift or not, the number pad's too), Ctrl+- and
 * Ctrl+0, Cmd's on macOS; a release is taken only when its press was.
 */
import { describe, it, expect, vi } from 'vitest';
import { FontKeys, fontKeyOf, offsetAfter } from '../../src/keys/font-keys';
import { down, up, type Mods } from './key-event';
import { zoomPane } from '../../src/pane-wiring';
import { MAX_FONT_SIZE, MIN_FONT_SIZE } from '../../src/terminal';
import { getSettings } from '../../src/settings';

const off = (key: string, code: string, mods: Mods, mac = false) => fontKeyOf(down(key, code, mods), mac);

describe('fontKeyOf', () => {
  it('Ctrl with + or = (Shift or not, the number pad\'s +): bigger', () => {
    expect(off('=', 'Equal', { ctrl: true })).toBe('bigger');
    expect(off('+', 'Equal', { ctrl: true, shift: true })).toBe('bigger');
    expect(off('+', 'NumpadAdd', { ctrl: true })).toBe('bigger');
    expect(off('+', 'BracketRight', { ctrl: true })).toBe('bigger'); // a layout with + on a key of its own (German)
  });

  it('Ctrl with - (the number pad\'s too): smaller; Ctrl+_ stays the program\'s', () => {
    expect(off('-', 'Minus', { ctrl: true })).toBe('smaller');
    expect(off('-', 'NumpadSubtract', { ctrl: true })).toBe('smaller');
    expect(off('_', 'Minus', { ctrl: true, shift: true })).toBeNull();
  });

  it('Ctrl with 0 (the top row\'s, the number pad\'s): the Settings size; Ctrl+) is not it', () => {
    expect(off('0', 'Digit0', { ctrl: true })).toBe('reset');
    expect(off('0', 'Numpad0', { ctrl: true })).toBe('reset');
    expect(off(')', 'Digit0', { ctrl: true, shift: true })).toBeNull();
    expect(off('à', 'Digit0', { ctrl: true })).toBe('reset'); // AZERTY: 0 takes Shift, its key is still 0's
  });

  it("on other layouts: German Shift+0 (=) and JIS Shift+- (=) are bigger, AZERTY's - (its 6 key) stays the program's (Ctrl+^)", () => {
    expect(off('=', 'Digit0', { ctrl: true, shift: true })).toBe('bigger');
    expect(off('=', 'Minus', { ctrl: true, shift: true })).toBe('bigger');
    expect(off('-', 'Digit6', { ctrl: true })).toBeNull();
    expect(off('-', 'NumpadSubtract', { ctrl: true })).toBe('smaller'); // AZERTY's way to smaller
  });

  it('not without Ctrl, nor with Alt (AltGr) or the Windows key', () => {
    expect(off('=', 'Equal', {})).toBeNull();
    expect(off('=', 'Equal', { ctrl: true, alt: true })).toBeNull();
    expect(off('=', 'Equal', { ctrl: true, meta: true })).toBeNull();
    expect(off('a', 'KeyA', { ctrl: true })).toBeNull();
    expect(off('1', 'Digit1', { ctrl: true })).toBeNull();
  });

  it('on macOS Cmd instead: Ctrl\'s stay the program\'s', () => {
    expect(off('=', 'Equal', { meta: true }, true)).toBe('bigger');
    expect(off('-', 'Minus', { meta: true }, true)).toBe('smaller');
    expect(off('0', 'Digit0', { meta: true }, true)).toBe('reset');
    expect(off('=', 'Equal', { ctrl: true }, true)).toBeNull();
    expect(off('=', 'Equal', { ctrl: true, meta: true }, true)).toBeNull();
    expect(off('=', 'Equal', { meta: true, alt: true }, true)).toBeNull();
  });
});

describe('offsetAfter', () => {
  it('is a point a press, and 0 for the reset', () => {
    expect(offsetAfter(2, 'bigger')).toBe(3);
    expect(offsetAfter(2, 'smaller')).toBe(1);
    expect(offsetAfter(-4, 'reset')).toBe(0);
  });
});

/** A real keyboard event, from key-event.ts's fields. */
const real = (e: ReturnType<typeof down>) => {
  const k = new KeyboardEvent(e.type, { key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat, cancelable: true });
  return k;
};

describe('FontKeys', () => {
  it('takes a font key\'s press (repeats too) and its release, its default prevented; leaves the rest', () => {
    const act = vi.fn();
    const keys = new FontKeys(() => false, act);
    const press = real(down('=', 'Equal', { ctrl: true }));
    expect(keys.handle(press)).toBe(true);
    expect(press.defaultPrevented).toBe(true);
    expect(keys.handle(real(down('=', 'Equal', { ctrl: true, repeat: true })))).toBe(true);
    // Released after Ctrl was: still the font key's.
    const release = real(up('=', 'Equal'));
    expect(keys.handle(release)).toBe(true);
    expect(release.defaultPrevented).toBe(true);
    expect(act.mock.calls.map(([k]) => k)).toEqual(['bigger', 'bigger']);
    expect(keys.handle(real(down('a', 'KeyA', { ctrl: true })))).toBe(false);
  });

  it('leaves a release whose press it did not take (= pressed alone, released with Ctrl down)', () => {
    const keys = new FontKeys(() => false, () => {});
    expect(keys.handle(real(down('=', 'Equal')))).toBe(false);
    expect(keys.handle(real(up('=', 'Equal', { ctrl: true })))).toBe(false);
  });

  it("a press whose release never came (macOS sends none while Cmd is down) does not take a later key's release", () => {
    const keys = new FontKeys(() => true, () => {});
    expect(keys.handle(real(down('=', 'Equal', { meta: true })))).toBe(true);
    // Cmd let go, no keyup for =; then a plain = , which goes to the program, press and release.
    expect(keys.handle(real(down('=', 'Equal')))).toBe(false);
    expect(keys.handle(real(up('=', 'Equal')))).toBe(false);
  });

  it('keeps the repeats of a taken press once Ctrl is let go, and their release', () => {
    const act = vi.fn();
    const keys = new FontKeys(() => false, act);
    expect(keys.handle(real(down('=', 'Equal', { ctrl: true })))).toBe(true);
    const repeat = real(down('=', 'Equal', { repeat: true }));
    expect(keys.handle(repeat)).toBe(true);
    expect(repeat.defaultPrevented).toBe(true);
    expect(keys.handle(real(up('=', 'Equal')))).toBe(true);
    expect(act).toHaveBeenCalledTimes(1);
    // A repeat of a press it never took is left.
    expect(keys.handle(real(down('=', 'Equal', { repeat: true })))).toBe(false);
  });

  it('forgets its presses when the pane loses the keyboard (clear): their releases are left', () => {
    const keys = new FontKeys(() => false, () => {});
    keys.handle(real(down('=', 'Equal', { ctrl: true })));
    keys.clear();
    expect(keys.handle(real(up('=', 'Equal')))).toBe(false);
  });

  it('asks which keyboard it is at each key (Cmd on macOS)', () => {
    let mac = true;
    const act = vi.fn();
    const keys = new FontKeys(() => mac, act);
    expect(keys.handle(real(down('=', 'Equal', { ctrl: true })))).toBe(false);
    expect(keys.handle(real(down('=', 'Equal', { meta: true })))).toBe(true);
    mac = false;
    expect(keys.handle(real(down('0', 'Digit0', { ctrl: true })))).toBe(true);
    expect(act.mock.calls.map(([k]) => k)).toEqual(['bigger', 'reset']);
  });
});

describe('zoomPane', () => {
  const pane = () => ({
    container: document.createElement('div'),
    terminal: { options: { fontSize: getSettings().fontSize } } as never,
    fontOffset: 0,
    fit: vi.fn(),
    protocol: { resized: vi.fn() },
    miniSplit: { update: vi.fn() },
  });

  it('sizes the font, fits the pane, tells its pages, and the mini split follows', () => {
    const p = pane();
    zoomPane(p, 2);
    expect((p.terminal as { options: { fontSize: number } }).options.fontSize).toBe(getSettings().fontSize + 2);
    expect(p.fontOffset).toBe(2);
    expect(p.fit).toHaveBeenCalledTimes(1);
    expect(p.protocol.resized).toHaveBeenCalledTimes(1);
    expect(p.miniSplit.update).toHaveBeenCalledTimes(1);
  });

  it('keeps within the wheel\'s limits, building up no offset past them', () => {
    const p = pane();
    zoomPane(p, 1000);
    expect((p.terminal as { options: { fontSize: number } }).options.fontSize).toBe(MAX_FONT_SIZE);
    zoomPane(p, offsetAfter(p.fontOffset, 'smaller'));
    expect((p.terminal as { options: { fontSize: number } }).options.fontSize).toBe(MAX_FONT_SIZE - 1);
    zoomPane(p, -1000);
    expect((p.terminal as { options: { fontSize: number } }).options.fontSize).toBe(MIN_FONT_SIZE);
    const fits = p.fit.mock.calls.length;
    zoomPane(p, p.fontOffset - 1); // at the limit already: nothing changes
    expect(p.fit.mock.calls.length).toBe(fits);
  });
});
