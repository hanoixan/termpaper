import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';

export function createTerminal(
  container: HTMLElement,
  onAccelerator?: (event: KeyboardEvent) => boolean,
  getRectText?: () => string | null,
  theme?: import('@xterm/xterm').ITheme,
  skipWebgl?: boolean,
  padding = 0,
): {
  terminal: Terminal;
  webglAddon: WebglAddon | null;
  fit: () => void;
} {
  const terminal = new Terminal({
    fontFamily: '"Cascadia Code", "Fira Code", monospace',
    fontSize: 14,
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

  let webglAddon: WebglAddon | null = null;
  if (!skipWebgl) {
    try {
      webglAddon = new WebglAddon();
      terminal.loadAddon(webglAddon);
    } catch {
      webglAddon = null;
    }
  }

  fitAddon.fit();

  const resizeObserver = new ResizeObserver(() => fitAddon.fit());
  resizeObserver.observe(container);

  return { terminal, webglAddon, fit: () => fitAddon.fit() };
}

/**
 * Space between the pane edge and the text. Set on the `.xterm` element because
 * FitAddon subtracts that element's padding when sizing rows and columns;
 * callers re-fit afterwards.
 */
export function applyTerminalPadding(terminal: Terminal, px: number): void {
  if (terminal.element) terminal.element.style.padding = `${px}px`;
}

export function loadWebgl(terminal: Terminal): WebglAddon | null {
  try {
    const addon = new WebglAddon();
    terminal.loadAddon(addon);
    return addon;
  } catch {
    return null;
  }
}
