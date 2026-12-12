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
import { showConsentBar, showIgnoredNotice } from './consent-prompt';
import { collapseAllowed, DeniedRuns, ON_WINDOWS, onPromptMark, RowCollapse, shellKind } from './collapse';
import { getSettings } from './settings';
import { getAudioPages } from './audio/pages';
import { paneResizer } from './pane-resize';
import { PageInput } from './protocol/page-input';
import { consentOf } from './protocol/content-mode';

type Disposable = { dispose(): void };

/** What the services need of their pane. */
interface ServicedPane {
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

interface PaneServices {
  protocol: PaneProtocol;
  /** Input to the pane's pages (RFC 7.4): typed input goes through it, keys to the key page first. */
  pageInput: PageInput;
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

  // Made with the pane's RowCollapse below; the protocol tells it only once output has been fed.
  let deniedRuns: DeniedRuns | null = null;
  const protocol = new PaneProtocol(
    {
      writeTerminal: (data) => pane.writeTerminal(data),
      writePty: (data) => pane.writePty(data),
      metrics,
      requestFrame: (fn) => requestAnimationFrame(fn),
      promptConsent: () => showConsentBar(container, (consent) => protocol.setConsent(consent)),
      contentIgnored: () => { showIgnoredNotice(container); },
      atStream: (fn) => terminal.write('', fn),
      deniedRun: (edge) => terminal.write('', () => deniedRuns?.edge(edge)),
      // A pane in a hidden tab, or a minimized window, shows none of its pages (RFC 3.8).
      viewport: () => terminalViewport(terminal, () => container.isConnected && container.offsetWidth > 0 && !document.hidden),
    },
    realClock,
    consentOf(getSettings().allowPageContent),
  );
  if (pane.consent) protocol.setConsent(pane.consent);
  // Input to the pane's pages (RFC 7.4): the protocol disposes it, as a handler of `ir`.
  const pageInput = new PageInput({
    send: (cmd, keys, payload, scope) => protocol.send(cmd, keys, payload, scope),
    writePty: (data) => pane.writePty(data),
    atStream: (fn) => terminal.write('', fn),
  }, realClock);
  protocol.addHandler(pageInput);
  // Where the pointer is picks the key page; what is on screen too, looked at again at most once a frame.
  let looking = false;
  const lookAgain = () => {
    if (looking) return;
    looking = true;
    requestAnimationFrame(() => {
      looking = false;
      pageInput.refresh();
    });
  };
  const onPointer = (e: PointerEvent) => {
    pageInput.pointerAt({ x: e.clientX, y: e.clientY }, false);
    lookAgain();
  };
  const offPointer = () => pageInput.pointerAt(null);
  container.addEventListener('pointermove', onPointer, true);
  container.addEventListener('pointerleave', offPointer);
  // A page taking or giving back the keyboard (modal focus) changes the key page: none while one has it.
  document.addEventListener('focusin', lookAgain);
  document.addEventListener('focusout', lookAgain);
  const screenMoves = [terminal.onScroll(lookAgain), terminal.onResize(lookAgain), terminal.buffer.onBufferChange(lookAgain)];
  const pointerWatch: Disposable = {
    dispose: () => {
      container.removeEventListener('pointermove', onPointer, true);
      container.removeEventListener('pointerleave', offPointer);
      document.removeEventListener('focusin', lookAgain);
      document.removeEventListener('focusout', lookAgain);
      for (const d of screenMoves) d.dispose();
    },
  };
  // Spec 3: rows l=r items leave, deleted at the next prompt mark where the pane's shell allows it.
  const collapse = new RowCollapse(terminal, {
    allowed: () => collapseAllowed(shellKind(pane.shellPath(), ON_WINDOWS)),
    occupied: (line) => segmentManager.covers(line),
  });
  deniedRuns = new DeniedRuns(terminal, collapse);
  const lineFeed = new LineFeedHandler(segmentManager, protocol, getAudioPages(), {
    collapse,
    input: pageInput,
    // Read at each freeze: changing the setting applies to the next item that ends.
    freeze: (frame, size) => freezeContent(frame, size, getSettings().frozenContentCapture),
  });
  protocol.addHandler(lineFeed);
  const canvas = attachCanvasMode(terminal, protocol, undefined, getAudioPages(), collapse, pageInput);
  // Spec 1.3: a prompt mark ends the output-only scopes whose sc xterm has already parsed; then,
  // after what those ends erase at the mark's place in the stream, the marked rows collapse (spec 3.2).
  // If a draw run is open by then (one opened after the mark), RowCollapse deletes nothing and drops the marks.
  const promptMarks = onPromptMark(terminal.parser, () => {
    protocol.promptMark();
    pageInput.promptMark();
    lineFeed.promptMark();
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
    pageInput,
    lineFeed,
    canvas,
    resizer,
    early: [promptMarks, collapse, resizer, pointerWatch],
    dprWatch: { dispose: () => dprList.removeEventListener('change', onDprChange) },
  };
}
