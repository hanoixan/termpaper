import { Terminal } from '@xterm/xterm';
import { ON_WINDOWS } from './collapse';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { ITextureProvider } from './canvas/provider';
import { ContextBudget, loadOrDispose, PaneRenderer } from './pane-renderer';
import { copySelection } from './clipboard';
import { log } from './log';
import { TEXT_GUTTER_PX } from './scroll-bar';
import { timed } from './frame-trace';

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

export function createTerminal(
  container: HTMLElement,
  onAccelerator?: (event: KeyboardEvent) => boolean,
  getRectText?: () => string | null,
  theme?: import('@xterm/xterm').ITheme,
  transparentBackground = false,
  padding = 0,
  font: { family: string; size: number } = { family: DEFAULT_FONT_FAMILY, size: DEFAULT_FONT_SIZE },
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
    // Under ConPTY (every pane on Windows), the normal buffer is resized when a full-screen program
    // ends, from its old size to the new, as ConPTY's console host resizes its main buffer: reflowed at
    // each refit meanwhile, the two went apart and the shell's next prompt left stale characters (the
    // soak's font-size toggles, 2026-11-12; vendored patch 25).
    deferNormalResizeOnAltScreen: ON_WINDOWS,
  });

  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.loadAddon(new WebLinksAddon());

  terminal.open(container);
  reserveScrollBarGutter(terminal);
  applyTerminalPadding(terminal, padding);

  terminal.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    // Let accelerator see both keydown and keyup for chord tracking
    if (onAccelerator && onAccelerator(event)) return false;
    if (event.type !== 'keydown') return true;
    // Ctrl+C copies a selection (a rectangle selection first); with none, it goes to the program.
    if (event.ctrlKey && event.key === 'c' && !event.shiftKey && !event.altKey) {
      if (copySelection(getRectText ? getRectText() : null, terminal)) return false;
    }
    return true;
  });

  const renderer = attachRenderer(terminal, { transparent: transparentBackground });

  // Disconnected with the terminal: addons are disposed with it.
  const fitting = observeFit(container, () => fitAddon.fit());
  terminal.loadAddon({ activate: () => {}, dispose: fitting.dispose });
  fitting.fit();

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
  terminal.loadAddon({ activate: () => {}, dispose: () => renderer.dispose() });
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
