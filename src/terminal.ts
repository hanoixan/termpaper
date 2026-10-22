import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { ITextureProvider } from './canvas/provider';
import { ContextBudget, loadOrDispose, PaneRenderer } from './pane-renderer';

export const DEFAULT_FONT_FAMILY = 'Cascadia Code';
export const DEFAULT_FONT_SIZE = 14;
export const MIN_FONT_SIZE = 6;
export const MAX_FONT_SIZE = 48;

/** The chosen family, with fallbacks in case it isn't installed. */
export function fontStack(family: string): string {
  const quoted = family ? `"${family.replace(/"/g, '')}", ` : '';
  return `${quoted}"Cascadia Code", "Fira Code", monospace`;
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
  });

  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.loadAddon(new WebLinksAddon());

  terminal.open(container);
  applyTerminalPadding(terminal, padding);

  terminal.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    // Let accelerator see both keydown and keyup for chord tracking
    if (onAccelerator && onAccelerator(event)) return false;
    if (event.type !== 'keydown') return true;
    if (event.ctrlKey && event.key === 'c' && !event.shiftKey && !event.altKey) {
      // Rectangle selection takes priority
      if (getRectText) {
        const rectText = getRectText();
        if (rectText !== null) {
          navigator.clipboard.writeText(rectText).catch(() => {});
          return false;
        }
      }
      if (terminal.hasSelection()) {
        navigator.clipboard.writeText(terminal.getSelection()).catch(() => {});
        terminal.clearSelection();
        return false;
      }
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
    create: () => loadOrDispose((a) => terminal.loadAddon(a), new WebglAddon(options.preserveDrawingBuffer)),
    // A new addon starts with no canvas textures: draw every row, which uploads each canvas again.
    reupload: () => terminal.refresh(0, terminal.rows - 1),
    changed: (mode, why, notable) => {
      const line = `${mode}: ${why}`;
      options.log?.(line);
      if (notable) console.warn(`[RENDER] ${line}`);
      else console.debug(`[RENDER] ${line}`);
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
 * Space between the pane edge and the text. Set on the `.xterm` element because
 * FitAddon subtracts that element's padding when sizing rows and columns;
 * callers re-fit afterwards.
 */
export function applyTerminalPadding(terminal: Terminal, px: number): void {
  if (terminal.element) terminal.element.style.padding = `${px}px`;
}
