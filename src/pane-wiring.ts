/**
 * A pane's own input and titles, wired to its terminal and element: the
 * titles and folder its shell reports (OSC 0, 1, 2, 7 and 9;9), Ctrl+wheel
 * zoom, and Ctrl+drag rectangle selection.
 */
import type { IDisposable, Terminal } from '@xterm/xterm';
import { parseOsc7, parseOsc9Cwd } from './cwd';
import { cellMetrics } from './cell-metrics';
import { movedPast } from './click-slop';
import { paneFontSize } from './terminal';
import { getSettings } from './settings';
import type { SelectionCursor } from './selection-cursor';
import { WheelLog, WheelZoom } from './wheel-zoom';
import { log } from './log';

/** What a shell reports of a pane: its titles and folder. */
interface TitledPane {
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

/** A pane Ctrl+wheel and the font size keys zoom. */
interface ZoomedPane {
  container: HTMLElement;
  terminal: Terminal;
  /** Points relative to the Settings font size. */
  fontOffset: number;
  fit(): void;
  protocol: { resized(): void };
  /** The strip over the pane's bottom while it is scrolled back: it takes the pane's font. */
  miniSplit?: { update(): void };
  /** Its tree told of the new cells (Maximize Focused Pane: the pane's minimum follows its font). */
  zoomed?: () => void;
}

/**
 * The pane's font at `offset` points from the Settings size, within the limits (paneFontSize): one Ctrl+wheel
 * step or font size key (keys/font-keys.ts) is a point. The pane fits its new cells, and its mini split follows.
 */
export function zoomPane(pane: ZoomedPane, offset: number): void {
  const { size, offset: kept } = paneFontSize(getSettings().fontSize, offset);
  pane.fontOffset = kept;
  if (pane.terminal.options.fontSize === size) return;
  pane.terminal.options.fontSize = size;
  pane.fit();
  pane.protocol.resized();
  pane.miniSplit?.update();
  pane.zoomed?.();
}

/**
 * Ctrl+wheel zooms this pane's font: up is bigger, down is smaller, a point a notch by the distance turned
 * (wheel-zoom.ts). Each gesture's turns go to the log as one info line (Settings' Detailed log).
 */
export function wireZoom(pane: ZoomedPane): void {
  const zoom = new WheelZoom();
  const turns = new WheelLog((line) => log.info('zoom', line));
  let later: ReturnType<typeof setTimeout> | null = null;
  // A notch the rate held back, taken when its time comes (wheel-zoom.ts).
  const flushLater = (now: number) => {
    if (later !== null) clearTimeout(later);
    later = null;
    const wait = zoom.waiting(now);
    if (wait === null) return;
    later = setTimeout(() => {
      later = null;
      const points = zoom.flush(performance.now());
      turns.held(points);
      if (points) zoomPane(pane, pane.fontOffset + points);
    }, wait);
  };
  pane.container.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || e.deltaY === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const points = zoom.turn(e, pane.container.clientHeight);
    turns.note(e, points);
    if (points) zoomPane(pane, pane.fontOffset + points);
    flushLater(e.timeStamp);
  }, { passive: false, capture: true });
}

/**
 * Whether a press starts a rectangle selection: Ctrl+drag, or on macOS (`mac`) Option+Cmd+drag, since a
 * Ctrl+click is the right button there (pane-right-click.ts).
 * @internal Exported for its tests.
 */
export function startsRectSelection(e: Pick<MouseEvent, 'button' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>, mac: boolean): boolean {
  if (e.button !== 0 || e.shiftKey) return false;
  return mac ? e.altKey && e.metaKey && !e.ctrlKey : e.ctrlKey && !e.altKey;
}

/**
 * Ctrl+drag (Option+Cmd+drag on macOS: `mac`) selects a rectangle of cells (`cursor`'s mouse rectangle). The
 * document is listened to while the drag lasts, and not after `signal` aborts. A press that never went past the
 * click's slop (click-slop.ts, the link's own rule) selects nothing, the rectangle dropped at its release:
 * Ctrl+click is a link's click (links.ts), and a rectangle left behind would take the next Ctrl+C from the
 * program.
 */
export function wireRectSelection(container: HTMLElement, terminal: Terminal, cursor: SelectionCursor, signal: AbortSignal, mac: () => boolean = () => false): void {
  let drag: AbortController | null = null;
  signal.addEventListener('abort', () => drag?.abort());

  container.addEventListener('mousedown', (e) => {
    if (!startsRectSelection(e, mac())) return;
    const dims = cellMetrics(terminal);
    if (!dims) return;
    const screen = container.querySelector('.xterm-screen');
    if (!screen) return;
    const rect = screen.getBoundingClientRect();
    const col = Math.floor((e.clientX - rect.left) / dims.width);
    const row = Math.floor((e.clientY - rect.top) / dims.height) + terminal.buffer.active.viewportY;
    cursor.startMouseRect(col, row);
    const pressed = { x: e.clientX, y: e.clientY };
    let moved = false;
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
      if (movedPast(pressed, e)) moved = true;
      cursor.updateMouseRect(col, row);
    }, listening);

    document.addEventListener('mouseup', (e) => {
      drag?.abort();
      drag = null;
      // Moved by the release's own place too: xterm's selection may have kept the moves from this listener.
      if (movedPast(pressed, e)) moved = true;
      if (moved) cursor.finishMouseRect();
      else cursor.exit();
    }, listening);
  });
}
