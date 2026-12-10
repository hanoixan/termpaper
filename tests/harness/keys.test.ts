// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MOD, chordEvents, clickEvents, dragEvents, heldKeyEvents, textEvents, toClient, centerOf } from '../../src/harness/events';

describe('heldKeyEvents', () => {
  it('is the press, the keyboard\'s repeats, then the release', () => {
    const e = heldKeyEvents('Enter', 3);
    expect(e.map((k) => [k.type, k.key, k.text, k.autoRepeat ?? false])).toEqual([
      ['keyDown', 'Enter', '\r', false], ['keyDown', 'Enter', '\r', true], ['keyDown', 'Enter', '\r', true], ['keyUp', 'Enter', undefined, false],
    ]);
  });
});

describe('chordEvents', () => {
  it('presses Ctrl, then the key with Ctrl held (no text), then lets go in reverse', () => {
    const e = chordEvents('Ctrl+A');
    expect(e.map((k) => [k.type, k.key, k.modifiers])).toEqual([
      ['rawKeyDown', 'Control', MOD.Ctrl],
      ['rawKeyDown', 'a', MOD.Ctrl],
      ['keyUp', 'a', MOD.Ctrl],
      ['keyUp', 'Control', 0],
    ]);
    expect(e[1]).toMatchObject({ code: 'KeyA', windowsVirtualKeyCode: 65 });
    expect(e[1].text).toBeUndefined();
  });

  it('holds several modifiers, each added as it goes down', () => {
    const e = chordEvents('Alt+Shift+ArrowLeft');
    expect(e.map((k) => [k.type, k.key, k.modifiers])).toEqual([
      ['rawKeyDown', 'Alt', MOD.Alt],
      ['rawKeyDown', 'Shift', MOD.Alt | MOD.Shift],
      ['rawKeyDown', 'ArrowLeft', MOD.Alt | MOD.Shift],
      ['keyUp', 'ArrowLeft', MOD.Alt | MOD.Shift],
      ['keyUp', 'Shift', MOD.Alt],
      ['keyUp', 'Alt', 0],
    ]);
    expect(e[2]).toMatchObject({ code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  });

  it('gives a lone key that types its text on key down', () => {
    expect(chordEvents('Enter')).toEqual([
      { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0, text: '\r', unmodifiedText: '\r' },
      { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 },
    ]);
    expect(chordEvents('Escape')[0]).toMatchObject({ type: 'rawKeyDown', key: 'Escape', windowsVirtualKeyCode: 27 });
    expect(chordEvents('F5')[0]).toMatchObject({ key: 'F5', code: 'F5', windowsVirtualKeyCode: 116 });
  });

  it('takes Shift with a letter as the capital', () => {
    expect(chordEvents('Ctrl+Shift+c')[2]).toMatchObject({ key: 'C', code: 'KeyC', windowsVirtualKeyCode: 67 });
  });

  it('refuses a key it does not know', () => {
    expect(() => chordEvents('Ctrl+Nope')).toThrow(/Nope/);
    expect(() => chordEvents('')).toThrow();
  });
});

describe('textEvents', () => {
  it('types each character as a key down with its text and a key up', () => {
    const e = textEvents('aZ:');
    expect(e.map((k) => [k.type, k.key, k.text, k.modifiers])).toEqual([
      ['keyDown', 'a', 'a', 0], ['keyUp', 'a', undefined, 0],
      ['keyDown', 'Z', 'Z', MOD.Shift], ['keyUp', 'Z', undefined, MOD.Shift],
      ['keyDown', ':', ':', MOD.Shift], ['keyUp', ':', undefined, MOD.Shift],
    ]);
    expect(e[4]).toMatchObject({ code: 'Semicolon', windowsVirtualKeyCode: 186 });
  });

  it('types a line break as Enter, and any other character by its text alone', () => {
    const e = textEvents('\né');
    expect(e[0]).toMatchObject({ type: 'keyDown', key: 'Enter', text: '\r' });
    expect(e[2]).toMatchObject({ type: 'keyDown', key: 'é', text: 'é', windowsVirtualKeyCode: 0 });
  });
});

describe('mouse events', () => {
  it('clicks as a move, then a press and a release per click', () => {
    const e = clickEvents({ x: 10, y: 20 }, { count: 2 });
    expect(e.map((m) => [m.type, m.clickCount, m.buttons])).toEqual([
      ['mouseMoved', 0, 0], ['mousePressed', 1, 1], ['mouseReleased', 1, 0], ['mousePressed', 2, 1], ['mouseReleased', 2, 0],
    ]);
    expect(e[1]).toMatchObject({ x: 10, y: 20, button: 'left' });
    expect(clickEvents({ x: 0, y: 0 }, { button: 'right' })[1]).toMatchObject({ button: 'right', buttons: 2 });
  });

  it('drags with the button held through evenly spaced moves to the end point', () => {
    const e = dragEvents({ x: 0, y: 0 }, { x: 100, y: 40 }, 4);
    expect(e.map((m) => [m.type, m.x, m.y, m.buttons])).toEqual([
      ['mouseMoved', 0, 0, 0], ['mousePressed', 0, 0, 1],
      ['mouseMoved', 25, 10, 1], ['mouseMoved', 50, 20, 1], ['mouseMoved', 75, 30, 1], ['mouseMoved', 100, 40, 1],
      ['mouseReleased', 100, 40, 0],
    ]);
    expect(e[2].button).toBe('left');
  });
});

describe('geometry', () => {
  it('finds a rectangle\'s center, and a screen point in a window\'s client area', () => {
    expect(centerOf({ left: 10, top: 20, width: 30, height: 40 })).toEqual({ x: 25, y: 40 });
    expect(toClient({ x: 1150, y: 75 }, { x: 60, y: 60 })).toEqual({ x: 1090, y: 15 });
  });
});
