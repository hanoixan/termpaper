/**
 * A pane's own input and titles, wired to its terminal and element: the
 * titles and folder its shell reports (OSC 0, 1, 2, 7 and 9;9), Ctrl+wheel
 * zoom, and Ctrl+drag rectangle selection.
 */
import type { IDisposable, Terminal } from '@xterm/xterm';
import { parseOsc7, parseOsc9Cwd } from './cwd';
import { cellMetrics } from './cell-metrics';
import { paneFontSize } from './terminal';
import { getSettings } from './settings';
import type { SelectionCursor } from './selection-cursor';

/** What a shell reports of a pane: its titles and folder. */
export interface TitledPane {
  terminal: Terminal;
  tabTitle: string | null;
  windowTitle: string | null;
  /** Working directory last reported by the shell, if any. */
  cwd: string | null;
}

/** The shell's titles and folder reports, kept on `pane`; `changed` after each change. Their handlers' disposables. */
export function wireTitleHandlers(pane: TitledPane, changed: () => void): IDisposable[] {
  const { parser } = pane.terminal;
  // Working directory reports: OSC 7 (file://host/path) and OSC 9;9 (path).
  // The tab shows the folder when the shell set no title, so a change retitles it.
  const setCwd = (cwd: string | null): boolean => {
    if (cwd === null) return false;
    if (cwd !== pane.cwd) {
      pane.cwd = cwd;
      changed();
    }
    return true;
  };
  return [
    // OSC 0: set both tab title and window title
    parser.registerOscHandler(0, (data) => {
      pane.tabTitle = data || null;
      pane.windowTitle = data || null;
      changed();
      return false;
    }),
    // OSC 1: set tab/icon title only
    parser.registerOscHandler(1, (data) => {
      pane.tabTitle = data || null;
      changed();
      return false;
    }),
    // OSC 2: set window title only
    parser.registerOscHandler(2, (data) => {
      pane.windowTitle = data || null;
      changed();
      return false;
    }),
    parser.registerOscHandler(7, (data) => (setCwd(parseOsc7(data)), false)),
    parser.registerOscHandler(9, (data) => (setCwd(parseOsc9Cwd(data)), false)),
  ];
}

/** A pane Ctrl+wheel zooms. */
export interface ZoomedPane {
  container: HTMLElement;
  terminal: Terminal;
  /** Points relative to the Settings font size. */
  fontOffset: number;
  fit(): void;
  protocol: { resized(): void };
}

/** Ctrl+wheel zooms this pane's font: up is bigger, down is smaller. */
export function wireZoom(pane: ZoomedPane): void {
  pane.container.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || e.deltaY === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const { size, offset } = paneFontSize(getSettings().fontSize, pane.fontOffset + (e.deltaY < 0 ? 1 : -1));
    pane.fontOffset = offset;
    if (pane.terminal.options.fontSize !== size) {
      pane.terminal.options.fontSize = size;
      pane.fit();
      pane.protocol.resized();
    }
  }, { passive: false, capture: true });
}

/**
 * Ctrl+drag selects a rectangle of cells (`cursor`'s mouse rectangle). The
 * document is listened to while the drag lasts, and not after `signal` aborts.
 */
export function wireRectSelection(container: HTMLElement, terminal: Terminal, cursor: SelectionCursor, signal: AbortSignal): void {
  let drag: AbortController | null = null;
  signal.addEventListener('abort', () => drag?.abort());

  container.addEventListener('mousedown', (e) => {
    if (!e.ctrlKey || e.altKey || e.shiftKey) return;
    const dims = cellMetrics(terminal);
    if (!dims) return;
    const screen = container.querySelector('.xterm-screen');
    if (!screen) return;
    const rect = screen.getBoundingClientRect();
    const col = Math.floor((e.clientX - rect.left) / dims.width);
    const row = Math.floor((e.clientY - rect.top) / dims.height) + terminal.buffer.active.viewportY;
    cursor.startMouseRect(col, row);
    e.preventDefault();
    if (drag) return;
    drag = new AbortController();
    const listening = { signal: drag.signal };

    document.addEventListener('mousemove', (e) => {
      const dims = cellMetrics(terminal);
      if (!dims) return;
      const screen = container.querySelector('.xterm-screen');
      if (!screen) return;
      const rect = screen.getBoundingClientRect();
      const buf = terminal.buffer.active;
      const col = Math.max(0, Math.min(Math.floor((e.clientX - rect.left) / dims.width), terminal.cols - 1));
      const row = Math.max(0, Math.min(Math.floor((e.clientY - rect.top) / dims.height) + buf.viewportY, buf.baseY + terminal.rows - 1));
      cursor.updateMouseRect(col, row);
    }, listening);

    document.addEventListener('mouseup', () => {
      drag?.abort();
      drag = null;
      cursor.finishMouseRect();
    }, listening);
  });
}
