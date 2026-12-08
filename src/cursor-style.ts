/**
 * Settings' cursor (Focused Cursor, Unfocused Cursor): the terminal's cursor as xterm draws it, in the pane
 * with the keyboard and in the others. The horizontal line is xterm's `underline`, the vertical one its `bar`;
 * a blinking line blinks 500 ms on, 500 ms off (xterm patch 28, its `cursorBlinkInterval`); a faint line is
 * the line at a low opacity (patch 29, `faintBar` and `faintUnderline`); the block outline and the invisible
 * cursor are xterm's own `outline` and `none`.
 */
import type { ITerminalOptions } from '@xterm/xterm';

/** Focused Cursor's styles. */
export type FocusedCursor = 'block' | 'bar' | 'blinkingBar' | 'underline' | 'blinkingUnderline';
/** Unfocused Cursor's styles. */
export type UnfocusedCursor = 'none' | 'outline' | 'faintBar' | 'bar' | 'faintUnderline' | 'underline';

/** The styles as Settings lists them, in its order. */
export const FOCUSED_CURSORS: readonly { value: FocusedCursor; label: string }[] = [
  { value: 'block', label: 'Block' },
  { value: 'bar', label: 'Vertical Line' },
  { value: 'blinkingBar', label: 'Blinking Vertical Line' },
  { value: 'underline', label: 'Horizontal Line' },
  { value: 'blinkingUnderline', label: 'Blinking Horizontal Line' },
];
export const UNFOCUSED_CURSORS: readonly { value: UnfocusedCursor; label: string }[] = [
  { value: 'none', label: 'Invisible' },
  { value: 'outline', label: 'Block outline' },
  { value: 'faintBar', label: 'Faint Vertical Line' },
  { value: 'bar', label: 'Vertical Line' },
  { value: 'faintUnderline', label: 'Faint Horizontal Line' },
  { value: 'underline', label: 'Horizontal Line' },
];

/**
 * A blinking line's time shown, and time hidden.
 * @internal Exported for its tests.
 */
export const BLINK_MS = 500;

/** `value` where it is one of `styles`, else `fallback` (a hand-edited settings.json). */
export function cursorChoice<T extends string>(value: unknown, styles: readonly { value: T }[], fallback: T): T {
  return styles.some((s) => s.value === value) ? (value as T) : fallback;
}

/**
 * The terminal options that draw the cursor as the settings have it.
 * @internal Exported for its tests.
 */
export function cursorOptions(focused: FocusedCursor, unfocused: UnfocusedCursor): Pick<ITerminalOptions, 'cursorStyle' | 'cursorBlink' | 'cursorBlinkInterval' | 'cursorInactiveStyle'> {
  return {
    cursorStyle: focused === 'block' ? 'block' : focused === 'underline' || focused === 'blinkingUnderline' ? 'underline' : 'bar',
    cursorBlink: focused === 'blinkingBar' || focused === 'blinkingUnderline',
    cursorBlinkInterval: BLINK_MS,
    // 'faintBar' and 'faintUnderline' are the vendored xterm's (patch 29), not in the npm typings the type check reads.
    cursorInactiveStyle: unfocused as ITerminalOptions['cursorInactiveStyle'],
  };
}

/** A terminal's cursor as the settings have it: only what changed is set (each set redraws). */
export function applyCursor(terminal: { options: ITerminalOptions }, settings: { focusedCursor: FocusedCursor; unfocusedCursor: UnfocusedCursor }): void {
  const want = cursorOptions(settings.focusedCursor, settings.unfocusedCursor);
  for (const key of Object.keys(want) as (keyof typeof want)[]) {
    if (terminal.options[key] !== want[key]) (terminal.options as Record<string, unknown>)[key] = want[key];
  }
}
