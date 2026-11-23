/**
 * Settings' cursor (Focused Cursor, Unfocused Cursor): the terminal's cursor as xterm draws it, in the pane
 * with the keyboard and in the others. The blinking bar blinks 500 ms on, 500 ms off (xterm patch 26, its
 * `cursorBlinkInterval`); the faint bar is the bar at a low opacity (patch 27, `faintBar`); the block
 * outline and the invisible cursor are xterm's own `outline` and `none`.
 */
import type { ITerminalOptions } from '@xterm/xterm';

/** Focused Cursor's styles. */
export type FocusedCursor = 'block' | 'bar' | 'blinkingBar';
/** Unfocused Cursor's styles. */
export type UnfocusedCursor = 'none' | 'outline' | 'faintBar' | 'bar';

/** The styles as Settings lists them, in its order. */
export const FOCUSED_CURSORS: readonly { value: FocusedCursor; label: string }[] = [
  { value: 'block', label: 'Block' },
  { value: 'bar', label: 'Vertical Line' },
  { value: 'blinkingBar', label: 'Blinking Vertical Line' },
];
export const UNFOCUSED_CURSORS: readonly { value: UnfocusedCursor; label: string }[] = [
  { value: 'none', label: 'Invisible' },
  { value: 'outline', label: 'Block outline' },
  { value: 'faintBar', label: 'Faint Vertical Line' },
  { value: 'bar', label: 'Vertical Line' },
];

/**
 * The blinking bar's time shown, and time hidden.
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
    cursorStyle: focused === 'block' ? 'block' : 'bar',
    cursorBlink: focused === 'blinkingBar',
    cursorBlinkInterval: BLINK_MS,
    // 'faintBar' is the vendored xterm's (patch 27), not in the npm typings the type check reads.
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
