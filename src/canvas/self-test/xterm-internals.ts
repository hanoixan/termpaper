import type { Terminal } from '@xterm/xterm';

/** A colour as xterm's theme service keeps it: RGBA packed into one number. */
interface PackedColor {
  rgba: number;
}

/**
 * What two GPU scenes read inside the vendored xterm, which no API gives: the theme's colours as the
 * renderer blends them, whether the renderer counts the terminal focused, whether the cursor is drawn yet,
 * and every render, redraws included (Terminal.onRender skips the redraw-only renders canvas frames are).
 * Self-test code only, typed in this one place, so a fork that moves them (vendor/xterm/PATCHES.md) fails
 * the type check here.
 */
export interface XtermInternals {
  _themeService: {
    colors: Record<'selectionBackgroundTransparent' | 'selectionInactiveBackgroundTransparent' | 'cursor' | 'cursorAccent', PackedColor>;
  };
  _coreBrowserService: { isFocused: boolean };
  _renderService: { onRender(listener: () => void): { dispose(): void } };
  coreService: { isCursorInitialized: boolean };
}

export function xtermInternals(terminal: Terminal): XtermInternals {
  return (terminal as unknown as { _core: XtermInternals })._core;
}
