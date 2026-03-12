import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';

export function createTerminal(
  container: HTMLElement,
  onAccelerator?: (event: KeyboardEvent) => boolean,
): {
  terminal: Terminal;
} {
  const terminal = new Terminal({
    fontFamily: '"Cascadia Code", "Fira Code", monospace',
    fontSize: 14,
    theme: { background: '#1e1e2e' },
  });

  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.loadAddon(new WebLinksAddon());

  terminal.open(container);

  terminal.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
    // Let accelerator see both keydown and keyup for chord tracking
    if (onAccelerator && onAccelerator(event)) return false;
    if (event.type !== 'keydown') return true;
    if (event.ctrlKey && event.key === 'c' && !event.shiftKey && !event.altKey) {
      if (terminal.hasSelection()) {
        navigator.clipboard.writeText(terminal.getSelection()).catch(() => {});
        terminal.clearSelection();
        return false;
      }
    }
    return true;
  });

  try {
    terminal.loadAddon(new WebglAddon());
  } catch {
    // WebGL not available — canvas renderer is the default
  }

  fitAddon.fit();

  const resizeObserver = new ResizeObserver(() => fitAddon.fit());
  resizeObserver.observe(container);

  return { terminal };
}
