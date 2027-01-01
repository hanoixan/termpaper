/**
 * A pane's xterm terminal: made with Termpaper's options, fonts and keys, its WebGL renderer (pane-renderer.ts),
 * and fitted to its box whenever that resizes.
 */
import { followDrawing, noteWritten, onEveryDrawing } from './late-frames';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { attachLinks } from './links';
import type { ITextureProvider } from './canvas/provider';
import { ContextBudget, loadOrDispose, PaneRenderer } from './pane-renderer';
import { log } from './log';
import { TEXT_GUTTER_PX } from './scroll-bar';
import { timed } from './frame-trace';
import { isExperimentalEnabled } from './experimental';
import { getSettings } from './settings';
import { memoryRows } from './scrollback';
import { applyScreen, replaceClipped, type ScreenRule } from './terminal-screen';

const DEFAULT_FONT_FAMILY = 'Cascadia Code';
const DEFAULT_FONT_SIZE = 14;
/** @internal Exported for its tests. */
export const MIN_FONT_SIZE = 6;
/** @internal Exported for its tests. */
export const MAX_FONT_SIZE = 48;

/**
 * Termpaper's own symbol font (styles/base.css): arrows, technical symbols such as Claude Code's ⏵,
 * shapes, dingbats and Braille, from Noto Sans Symbols 2. Every stack ends with it before the generic
 * family, so a glyph no font of the system has still shows.
 */
const SYMBOLS_FAMILY = 'Termpaper Symbols';

/** The chosen family, with fallbacks in case it isn't installed, then the symbols. */
export function fontStack(family: string): string {
  const quoted = family ? `"${family.replace(/"/g, '')}", ` : '';
  return `${quoted}"Cascadia Code", "Fira Code", "${SYMBOLS_FAMILY}", monospace`;
}

/**
 * The symbol font, loaded before the first pane draws: a canvas draws a glyph in whatever font is loaded
 * at the time, and draws it again only when its row changes. At most `ms`, then without it.
 */
export function loadSymbolFont(ms = 1000): Promise<void> {
  const loaded = document.fonts.load(`16px "${SYMBOLS_FAMILY}"`, '\u23f5').then(() => undefined);
  const late = new Promise<void>((resolve) => setTimeout(resolve, ms));
  return Promise.race([loaded, late]).catch((e) => log.warn('font', 'the symbol font did not load:', e));
}

/**
 * A pane's font size is the Settings size plus the pane's own Ctrl+wheel
 * offset, clamped. Returns the clamped size and the offset that produces it,
 * so zooming past a limit doesn't build up offset that must be undone.
 */
export function paneFontSize(base: number, offset: number): { size: number; offset: number } {
  const size = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, base + offset));
  return { size, offset: size - base };
}

/** The ConPTY the panes run in (Windows), as xterm's windowsPty takes it; null elsewhere. */
let conptyBuild: number | null = null;

/**
 * Windows: the build of the ConPTY the panes run in (lib.rs `conpty_build`). xterm then grows a screen
 * taller as ConPTY does, blank rows added at its bottom. Without it xterm pulled rows back out of its
 * scrollback, moving the screen's lines down under ConPTY, whose screen keeps its top: the line editor's
 * next redraw, by ConPTY's absolute cursor moves, landed on a row xterm had filled with an older line and
 * left that line's tail beside it (the soak's stale characters, 2026-11-13: a pty capture replayed through
 * xterm drew 10 of 55 cycles wrong, as the soak saw them).
 */
export function setConptyBuild(build: number | null): void {
  conptyBuild = build;
}

/** @internal Exported for its tests. */
export function terminalOptions(build: number | null): { windowsPty?: { backend: 'conpty'; buildNumber: number } } {
  return build ? { windowsPty: { backend: 'conpty', buildNumber: build } } : {};
}

/**
 * Settings' colors on a terminal: the overrides as its color transform, and `theme` (`themeText` its
 * JSON) only when it changed. A new theme puts back the colors a program set (OSC 4, 10, 11, 12), which
 * the overrides apply to, so a change of the overrides alone must leave it.
 */
export function applyColors(terminal: Terminal, theme: ITheme, themeText: string, transform: ((rgb: number) => number) | undefined): void {
  terminal.setColorTransform(transform);
  if (JSON.stringify(terminal.options.theme) !== themeText) terminal.options.theme = theme;
}

export function createTerminal(
  container: HTMLElement,
  onAccelerator?: (event: KeyboardEvent) => boolean,
  theme?: ITheme,
  transparentBackground = false,
  padding = 0,
  font: { family: string; size: number } = { family: DEFAULT_FONT_FAMILY, size: DEFAULT_FONT_SIZE },
  /**
   * A keydown or keyup for the program, encoded by the caller and given to `via` (the terminal's own input, so
   * its onData hands it on): true when it was (xterm then leaves the key).
   */
  encodeKey?: (event: KeyboardEvent, via: (data: string, user: boolean) => void) => boolean,
  /** The color overrides as a color transform (settings.ts terminalColorTransform), set before the renderer is made. */
  colorTransform?: (rgb: number) => number,
  /** How the screen follows the box (terminal-screen.ts), asked at each fit; fitted when not given. */
  screenRule?: () => ScreenRule,
): {
  terminal: Terminal;
  /** The pane's renderer: WebGL, recreated after a lost context, released while its tab is hidden. */
  renderer: PaneRenderer<ITextureProvider>;
  fit: () => void;
  holdFit: (until: Promise<unknown>) => void;
} {
  const terminal = new Terminal({
    fontFamily: fontStack(font.family),
    fontSize: font.size,
    theme: theme ?? { background: '#1e1e2e' },
    allowTransparency: true,
    // A right click is the program's when it reads the mouse, else nothing: on macOS xterm's default
    // would select the word under it, for a menu no longer shown there (the pane menu is the gear's).
    rightClickSelectsWord: false,
    // Option+drag selects past a program's mouse reporting on the Mac, as Shift+drag does everywhere
    // (vendor/xterm PATCHES.md 26).
    macOptionClickForcesSelection: true,
    // The rows kept in memory (scrollback.ts); older ones go to the pane's scrollback store.
    scrollback: memoryRows(getSettings().scrollbackLines),
    ...terminalOptions(conptyBuild),
    // Command blocks' marks and folds (experimental) use xterm's decorations and folds, which it calls proposed.
    ...(isExperimentalEnabled('commandBlocks') ? { allowProposedApi: true } : {}),
  });

  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  // Links, the web links found in the text and OSC 8's, open with the system at a Ctrl+click (links.ts).
  attachLinks(terminal);

  // Before open: the renderer's first atlas is made in the overrides' colors, not made again at once.
  terminal.setColorTransform(colorTransform);
  terminal.open(container);
  reserveScrollBarGutter(terminal);
  applyTerminalPadding(terminal, padding);

  terminal.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    // Termpaper's own keys (the copy and paste keys among them: keys/clipboard-keys.ts), both keydown and keyup.
    if (onAccelerator && onAccelerator(event)) return false;
    // A key left by Termpaper's own keys, encoded as the program asked (keys/pane-keys.ts), or xterm's.
    if (encodeKey && encodeKey(event, (data, user) => terminal.input(data, user))) return false;
    return true;
  });

  const renderer = attachRenderer(terminal, { transparent: transparentBackground });

  // Disconnected with the terminal: addons are disposed with it.
  const fitting = observeFit(container, () => {
    const proposed = fitAddon.proposeDimensions();
    if (!proposed || Number.isNaN(proposed.cols) || Number.isNaN(proposed.rows)) return;
    applyScreen(terminal, proposed, screenRule?.() ?? { fitting: true });
  });
  terminal.loadAddon({ activate: () => {}, dispose: fitting.dispose });
  fitting.fit();
  // A clipped screen (Maximize Focused Pane) placed again for its new text, at most once a frame.
  let placeDue = 0;
  const clippedText = terminal.onWriteParsed(() => {
    if (placeDue || !terminal.element?.parentElement?.classList.contains('screen-clipped')) return;
    placeDue = requestAnimationFrame(() => { placeDue = 0; replaceClipped(terminal); });
  });
  terminal.loadAddon({ activate: () => {}, dispose: () => { clippedText.dispose(); if (placeDue) cancelAnimationFrame(placeDue); } });

  return { terminal, renderer, fit: fitting.fit, holdFit: fitting.hold };
}

/** This window's WebGL contexts, shared by its panes (pane-renderer.ts). */
export const windowContexts = new ContextBudget();

/**
 * A pane's renderer (pane-renderer.ts) for an opened terminal: WebGL addons made
 * and loaded into it, the window's budget, used when the pane is focused, and
 * disposed with the terminal (as an addon, so in xterm's own disposal order).
 */
export function attachRenderer(
  terminal: Terminal,
  options: { transparent: boolean; preserveDrawingBuffer?: boolean; budget?: ContextBudget; log?: (line: string) => void },
): PaneRenderer<ITextureProvider> {
  const renderer = new PaneRenderer<ITextureProvider>({
    create: () => timed('context', () => loadOrDispose((a) => terminal.loadAddon(a), new WebglAddon(options.preserveDrawingBuffer))),
    // A new addon starts with no canvas textures: draw every row, which uploads each canvas again.
    reupload: () => terminal.refresh(0, terminal.rows - 1),
    changed: (mode, why, notable) => {
      const line = `${mode}: ${why}`;
      options.log?.(line);
      if (notable) log.warn('render', line);
      else if (import.meta.env.DEV) console.debug(`[render] ${line}`);
    },
    budget: options.budget ?? windowContexts,
  }, { transparent: options.transparent });
  terminal.textarea?.addEventListener('focus', () => renderer.touch());
  // Under WSLg a drawing shows only once the next frame is drawn: one more follows it (late-frames.ts). Every
  // drawing, the focus's and its blur's among them, not only the new content's that `onRender` tells.
  const drawn = onEveryDrawing(terminal, (rows) => followDrawing(terminal, rows));
  const parsed = terminal.onWriteParsed(() => noteWritten(terminal));
  terminal.loadAddon({ activate: () => {}, dispose: () => { drawn.dispose(); parsed.dispose(); renderer.dispose(); } });
  return renderer;
}

/**
 * Fit the pane to `container` whenever it resizes. Never while the container
 * has no size or the document is hidden: a minimized window lays its panes out
 * at 0 px, and FitAddon makes a 0-px pane 2x1, which would go to the pty and
 * make the shell reflow. Fits again when the document is shown. `fit` is the
 * guarded fit, for callers' own refits; `dispose` stops watching.
 * @internal Exported for its tests.
 */
export function observeFit(container: HTMLElement, fit: () => void): { fit: () => void; dispose: () => void; hold: (until: Promise<unknown>) => void } {
  let held = 0;
  const guarded = () => {
    if (held > 0 || document.hidden || container.clientWidth === 0 || container.clientHeight === 0) return;
    fit();
  };
  const resizeObserver = new ResizeObserver(guarded);
  resizeObserver.observe(container);
  const onVisibility = () => guarded();
  document.addEventListener('visibilitychange', onVisibility);
  return {
    fit: guarded,
    // No fit until `until` settles (a carried buffer parsed at its old size), then one.
    hold: (until) => {
      held++;
      const release = () => {
        held--;
        guarded();
      };
      // Settled either way: a rejection releases the hold too, and is not left unhandled.
      until.then(release, release);
    },
    dispose: () => {
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

/**
 * The space FitAddon leaves at the terminal's right for a scroll bar: TEXT_GUTTER_PX (scroll-bar.ts). With
 * the engine's scroll bar hidden xterm measures none and takes its fallback, the same 15; it is set here
 * all the same, so the panes keep it should the style that hides the engine's bar not apply. Set after
 * the terminal is opened (xterm measures it then), before its first fit.
 */
function reserveScrollBarGutter(terminal: Terminal): void {
  const viewport = (terminal as unknown as { _core?: { viewport?: { scrollBarWidth: number } } })._core?.viewport;
  if (viewport) viewport.scrollBarWidth = TEXT_GUTTER_PX;
}

/**
 * Space between the pane edge and the text. Set on the `.xterm` element because
 * FitAddon subtracts that element's padding when sizing rows and columns;
 * callers re-fit afterwards.
 */
export function applyTerminalPadding(terminal: Terminal, px: number): void {
  if (terminal.element) terminal.element.style.padding = `${px}px`;
}
