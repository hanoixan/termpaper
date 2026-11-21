/**
 * The DevTools input events (Input.dispatchKeyEvent, Input.dispatchMouseEvent)
 * for a key chord, typed text, a click or a drag, as a user's keyboard and
 * mouse would make them. Pure: src/harness/input.ts sends them.
 */

/**
 * DevTools modifier bits.
 * @internal Exported for its tests.
 */
export const MOD = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 } as const;

interface KeyEventParams {
  type: 'keyDown' | 'rawKeyDown' | 'keyUp';
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: number;
  text?: string;
  unmodifiedText?: string;
  /** A key held down: the presses after the first, as the keyboard repeats it. */
  autoRepeat?: boolean;
}

interface KeyInfo {
  key: string;
  code: string;
  vk: number;
  /** What the key types, if anything (with no Ctrl, Alt or Meta held). */
  text?: string;
  /** Typed with Shift held (US layout). */
  shift?: boolean;
}

const NAMED: Record<string, Omit<KeyInfo, 'key'>> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9, text: '\t' },
  Escape: { code: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', vk: 8 },
  Delete: { code: 'Delete', vk: 46 },
  Insert: { code: 'Insert', vk: 45 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
  PageUp: { code: 'PageUp', vk: 33 },
  PageDown: { code: 'PageDown', vk: 34 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  Space: { code: 'Space', vk: 32, text: ' ' },
  Control: { code: 'ControlLeft', vk: 17 },
  Shift: { code: 'ShiftLeft', vk: 16 },
  Alt: { code: 'AltLeft', vk: 18 },
  Meta: { code: 'MetaLeft', vk: 91 },
  ContextMenu: { code: 'ContextMenu', vk: 93 },
};
for (let i = 1; i <= 12; i++) NAMED[`F${i}`] = { code: `F${i}`, vk: 111 + i };

/** Punctuation on a US layout: [code, vk, unshifted, shifted]. */
const PUNCTUATION: [string, number, string, string][] = [
  ['Backquote', 192, '`', '~'], ['Minus', 189, '-', '_'], ['Equal', 187, '=', '+'],
  ['BracketLeft', 219, '[', '{'], ['BracketRight', 221, ']', '}'], ['Backslash', 220, '\\', '|'],
  ['Semicolon', 186, ';', ':'], ['Quote', 222, "'", '"'], ['Comma', 188, ',', '<'],
  ['Period', 190, '.', '>'], ['Slash', 191, '/', '?'],
];
const DIGIT_SHIFTED = ')!@#$%^&*(';

/** The key that types `ch`, or null if no key on a US layout does. */
function charKey(ch: string): KeyInfo | null {
  if (/^[a-z]$/.test(ch)) return { key: ch, code: `Key${ch.toUpperCase()}`, vk: ch.toUpperCase().charCodeAt(0), text: ch };
  if (/^[A-Z]$/.test(ch)) return { key: ch, code: `Key${ch}`, vk: ch.charCodeAt(0), text: ch, shift: true };
  if (/^[0-9]$/.test(ch)) return { key: ch, code: `Digit${ch}`, vk: ch.charCodeAt(0), text: ch };
  const digit = DIGIT_SHIFTED.indexOf(ch);
  if (digit >= 0) return { key: ch, code: `Digit${digit}`, vk: 48 + digit, text: ch, shift: true };
  if (ch === ' ') return { key: ' ', code: 'Space', vk: 32, text: ' ' };
  for (const [code, vk, plain, shifted] of PUNCTUATION) {
    if (ch === plain) return { key: ch, code, vk, text: ch };
    if (ch === shifted) return { key: ch, code, vk, text: ch, shift: true };
  }
  return null;
}

function namedKey(name: string): KeyInfo | null {
  const named = NAMED[name];
  if (named) return { key: name === 'Space' ? ' ' : name, ...named };
  return name.length === 1 ? charKey(name) : null;
}

const MODIFIER_ORDER: [keyof typeof MOD, string][] = [['Ctrl', 'Control'], ['Alt', 'Alt'], ['Shift', 'Shift'], ['Meta', 'Meta']];

function down(k: KeyInfo, modifiers: number): KeyEventParams {
  const types = k.text !== undefined && (modifiers & (MOD.Ctrl | MOD.Alt | MOD.Meta)) === 0;
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers };
  return types ? { type: 'keyDown', ...base, text: k.text, unmodifiedText: k.text } : { type: 'rawKeyDown', ...base };
}

function up(k: KeyInfo, modifiers: number): KeyEventParams {
  return { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers };
}

/** A chord such as "Ctrl+A", "Alt+Shift+ArrowLeft" or "Escape": modifiers down, the key, all up in reverse. */
export function chordEvents(chord: string): KeyEventParams[] {
  const parts = chord.split('+').filter((p, i, all) => p !== '' || (i > 0 && all[i - 1] === ''));
  const last = chord.endsWith('++') ? '+' : parts[parts.length - 1];
  if (!last) throw new Error(`no key in chord "${chord}"`);
  const held = new Set(parts.slice(0, -1).map((p) => (p === 'Control' ? 'Ctrl' : p)));
  for (const m of held) if (!(m in MOD)) throw new Error(`unknown modifier "${m}" in "${chord}"`);
  let name = last;
  if (/^[a-zA-Z]$/.test(name)) name = held.has('Shift') ? name.toUpperCase() : name.toLowerCase();
  const key = namedKey(name);
  if (!key) throw new Error(`unknown key "${last}" in "${chord}"`);
  const events: KeyEventParams[] = [];
  let mods = 0;
  const pressed: [number, KeyInfo][] = [];
  for (const [mod, keyName] of MODIFIER_ORDER) {
    if (!held.has(mod)) continue;
    mods |= MOD[mod];
    const k = namedKey(keyName)!;
    events.push(down(k, mods));
    pressed.push([MOD[mod], k]);
  }
  events.push(down(key, mods), up(key, mods));
  for (const [bit, k] of pressed.reverse()) {
    mods &= ~bit;
    events.push(up(k, mods));
  }
  return events;
}

/**
 * The key `name` held down for `presses` presses (the first, then the keyboard's repeats), then
 * released: as a user holding Enter makes it.
 */
export function heldKeyEvents(name: string, presses: number): KeyEventParams[] {
  const key = namedKey(name);
  if (!key) throw new Error(`unknown key "${name}"`);
  const first = down(key, 0);
  const events: KeyEventParams[] = [first];
  for (let i = 1; i < presses; i++) events.push({ ...first, autoRepeat: true });
  events.push(up(key, 0));
  return events;
}

/** `text` typed key by key: a line break as Enter, a character no key types by its text alone. */
export function textEvents(text: string): KeyEventParams[] {
  const events: KeyEventParams[] = [];
  for (const ch of text) {
    if (ch === '\n' || ch === '\r') {
      events.push(...chordEvents('Enter'));
      continue;
    }
    const k = charKey(ch) ?? { key: ch, code: '', vk: 0, text: ch };
    const mods = k.shift ? MOD.Shift : 0;
    events.push(down(k, mods), up(k, mods));
  }
  return events;
}

export interface Point {
  x: number;
  y: number;
}

interface MouseEventParams {
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased';
  x: number;
  y: number;
  button: 'none' | 'left' | 'right' | 'middle';
  buttons: number;
  clickCount: number;
  modifiers: number;
}

export type Button = 'left' | 'right' | 'middle';
const BUTTON_BIT: Record<Button, number> = { left: 1, right: 2, middle: 4 };

export interface ClickOptions {
  button?: Button;
  /** 2 for a double click. */
  count?: number;
  modifiers?: number;
}

/** A click (or several, counted) at `p`: the pointer moves there, then presses and releases. */
export function clickEvents(p: Point, opts: ClickOptions = {}): MouseEventParams[] {
  const button = opts.button ?? 'left';
  const modifiers = opts.modifiers ?? 0;
  const events: MouseEventParams[] = [{ type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0, clickCount: 0, modifiers }];
  for (let n = 1; n <= (opts.count ?? 1); n++) {
    events.push({ type: 'mousePressed', x: p.x, y: p.y, button, buttons: BUTTON_BIT[button], clickCount: n, modifiers });
    events.push({ type: 'mouseReleased', x: p.x, y: p.y, button, buttons: 0, clickCount: n, modifiers });
  }
  return events;
}

/** A left-button drag from `from` to `to`, through `steps` evenly spaced moves. */
export function dragEvents(from: Point, to: Point, steps = 8, modifiers = 0): MouseEventParams[] {
  const at = (i: number): Point => ({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
  const events: MouseEventParams[] = [
    { type: 'mouseMoved', ...from, button: 'none', buttons: 0, clickCount: 0, modifiers },
    { type: 'mousePressed', ...from, button: 'left', buttons: 1, clickCount: 1, modifiers },
  ];
  for (let i = 1; i <= steps; i++) events.push({ type: 'mouseMoved', ...at(i), button: 'left', buttons: 1, clickCount: 0, modifiers });
  events.push({ type: 'mouseReleased', ...to, button: 'left', buttons: 0, clickCount: 1, modifiers });
  return events;
}

export function centerOf(r: { left: number; top: number; width: number; height: number }): Point {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** A screen point (logical pixels) in the client area of a window whose client area starts at `origin`. */
export function toClient(screen: Point, origin: Point): Point {
  return { x: screen.x - origin.x, y: screen.y - origin.y };
}
