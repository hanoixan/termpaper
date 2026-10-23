/**
 * What a pane runs on top of its terminal: the Termpaper protocol (RFC) with
 * its line feed content and canvas address mode, row collapse at prompt
 * marks (spec 3), the pseudo console's size and the device pixel ratio watch.
 */
import type { Terminal } from '@xterm/xterm';
import type { SegmentManager } from './segment-manager';
import { PaneProtocol, realClock } from './protocol/pane-protocol';
import { terminalViewport } from './protocol/live-pages';
import { freezeContent } from './freeze';
import { LineFeedHandler } from './protocol/handlers/line-feed';
import { attachCanvasMode, CanvasMode } from './canvas/attach';
import { PaneMetrics, ptyPixelSize } from './protocol/metadata';
import { cellMetrics } from './cell-metrics';
import { showConsentBar } from './consent-prompt';
import { collapseAllowed, ON_WINDOWS, onPromptMark, RowCollapse, shellKind } from './collapse';
import { getSettings } from './settings';
import { getAudioPages } from './audio/pages';
import { paneResizer } from './pane-resize';

type Disposable = { dispose(): void };

/** What the services need of their pane. */
export interface ServicedPane {
  sessionId: string;
  terminal: Terminal;
  container: HTMLElement;
  segmentManager: SegmentManager;
  /** Output for the screen (the protocol's text, after its own sequences). */
  writeTerminal(data: Uint8Array): void;
  /** Input to the pane's process. */
  writePty(data: string | Uint8Array): void;
  /** The pane's shell, which says whether rows may collapse. */
  shellPath(): string | null;
  /** The user's Allow or Deny carried with the pane, if any. */
  consent?: 'y' | 'n' | null;
}

export interface PaneServices {
  protocol: PaneProtocol;
  lineFeed: LineFeedHandler;
  canvas: CanvasMode;
  /** Sends the pane's size to its pseudo console: a burst of requests sends the last only. */
  resizer: ReturnType<typeof paneResizer>;
  /** Prompt marks, collapse and the resizer: released before the protocol. */
  early: Disposable[];
  /** Stops watching the device pixel ratio: released after the protocol. */
  dprWatch: Disposable;
}

export function createPaneServices(pane: ServicedPane): PaneServices {
  const { terminal, segmentManager, container } = pane;
  const metrics = (): PaneMetrics => {
    const cell = cellMetrics(terminal) ?? { width: 0, height: segmentManager.getRowHeight() };
    const size = segmentManager.getWindowSize();
    return {
      rows: terminal.rows,
      cols: terminal.cols,
      cellWidth: cell.width,
      cellHeight: cell.height,
      dpr: window.devicePixelRatio || 1,
      widthPx: size.widthPx,
      heightPx: size.heightPx,
    };
  };

  const protocol = new PaneProtocol(
    {
      writeTerminal: (data) => pane.writeTerminal(data),
      writePty: (data) => pane.writePty(data),
      metrics,
      requestFrame: (fn) => requestAnimationFrame(fn),
      promptConsent: () => showConsentBar(container, (consent) => protocol.setConsent(consent)),
      atStream: (fn) => terminal.write('', fn),
      // A pane in a hidden tab, or a minimized window, shows none of its pages (RFC 3.8).
      viewport: () => terminalViewport(terminal, () => container.isConnected && container.offsetWidth > 0 && !document.hidden),
    },
    realClock,
    getSettings().alwaysAllowContent ? 'y' : 'p',
  );
  if (pane.consent) protocol.setConsent(pane.consent);
  // Spec 3: rows l=r items leave, deleted at the next prompt mark where the pane's shell allows it.
  const collapse = new RowCollapse(terminal, {
    allowed: () => collapseAllowed(shellKind(pane.shellPath(), ON_WINDOWS)),
    occupied: (line) => segmentManager.covers(line),
  });
  const lineFeed = new LineFeedHandler(segmentManager, protocol, getAudioPages(), {
    collapse,
    // Read at each freeze: changing the setting applies to the next item that ends.
    freeze: (frame, size) => freezeContent(frame, size, getSettings().frozenContentCapture),
  });
  protocol.addHandler(lineFeed);
  const canvas = attachCanvasMode(terminal, protocol, undefined, getAudioPages(), collapse);
  // Spec 1.3: a prompt mark ends the output-only scopes whose sc xterm has already parsed; then,
  // after what those ends erase at the mark's place in the stream, the marked rows collapse (spec 3.2).
  // If a draw run is open by then (one opened after the mark), RowCollapse deletes nothing and drops the marks.
  const promptMarks = onPromptMark(terminal.parser, () => {
    protocol.promptMark();
    terminal.write('', () => collapse.promptMark());
  });

  const resizer = paneResizer(pane.sessionId, () => ({ rows: terminal.rows, cols: terminal.cols, ...ptyPixelSize(metrics()) }));

  // Device pixel ratio changes (moving to another monitor, OS zoom).
  const dprQuery = () => matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  let dprList = dprQuery();
  const onDprChange = () => {
    dprList.removeEventListener('change', onDprChange);
    dprList = dprQuery();
    dprList.addEventListener('change', onDprChange);
    resizer.request();
    protocol.resized();
  };
  dprList.addEventListener('change', onDprChange);

  return {
    protocol,
    lineFeed,
    canvas,
    resizer,
    early: [promptMarks, collapse, resizer],
    dprWatch: { dispose: () => dprList.removeEventListener('change', onDprChange) },
  };
}
