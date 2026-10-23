import { invoke } from '@tauri-apps/api/core';
import { Terminal } from '@xterm/xterm';
import { createTerminal, paneFontSize } from './terminal';
import type { PaneRenderer } from './pane-renderer';
import type { ITextureProvider } from './canvas/provider';
import { SerializeAddon } from '@xterm/addon-serialize';
import { SegmentManager } from './segment-manager';
import { PaneProtocol, realClock } from './protocol/pane-protocol';
import { terminalViewport } from './protocol/live-pages';
import { freezeContent } from './freeze';
import { LineFeedHandler } from './protocol/handlers/line-feed';
import { attachCanvasMode, CanvasMode } from './canvas/attach';
import { PaneMetrics, ptyPixelSize } from './protocol/metadata';
import { SelectionCursor } from './selection-cursor';
import { cellMetrics } from './cell-metrics';
import { showConsentBar } from './consent-prompt';
import { collapseAllowed, ON_WINDOWS, onPromptMark, RowCollapse, shellKind } from './collapse';
import { computeTerminalTheme, getSettings, applyViewportBackgrounds } from './settings';
import { listShells, pickShell } from './shell-picker';
import { parseOsc7, parseOsc9Cwd } from './cwd';
import { normalizeSizes } from './layout';
import { focusSizes } from './focus-size';
import type { PathStep } from './focus-size';
import { restoredScrollback, SCROLLBACK_LINES } from './scrollback';
import type { LayoutNode } from './layout';
import { tabLabel } from './titles';
import { createPaneHeader, applyPaneHeaderSettings, setPaneHeaderTitle, notePaneActivity } from './pane-header';
import type { PaneHeader } from './pane-header';
import { openPaneConfig } from './pane-config';
import { MiniSplit } from './mini-split';
import { appendAudioSection } from './audio/menu';
import { getWindowAudio } from './audio/window-audio';
import { getAudioPages } from './audio/pages';
import { focusedFrameOf } from './frame-focus';
import { forgetExited, hasExited, markExited } from './process-exit';
import { failedPaneNotice, isEnter } from './failed-pane';
import { PaneInput, sessionInput } from './input-progress';
import { markingParsed, startOutput } from './output-flow';
import { INPUT_HOLD_MAX_MS, paneResizer } from './pane-resize';
import type { OutputStream } from './output-flow';
import type { PaneSession, SpawnFailure } from './failed-pane';
import { spawnSession } from './session';
import type { PaneMeta } from './session';
import { copySelection } from './clipboard';

/** A divider's thickness in px: `.split-divider`'s flex basis in the CSS (tests/divider-width.test.ts). */
export const DIVIDER_PX = 4;
/** How much of its split Alt+Shift+Arrow moves to a pane at each press. */
const RESIZE_STEP = 0.05;
/** The least share of its split a pane keeps by keyboard; dragged smaller, it closes. */
const MIN_PANE_SHARE = 0.05;
/** Shown sizes this close to the user's are the user's (rounding in the focus sizes). */
const SIZE_EPSILON = 1e-9;
/** A pane's initial command is typed once its shell's output has been quiet this long. */
const INITIAL_COMMAND_QUIET_MS = 300;
/** The pane menu keeps this far inside the window. */
const MENU_MARGIN_PX = 4;

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

export interface ViewLeaf extends PaneMeta {
  kind: 'leaf';
  /** Stable pane id, kept across restarts and given to the shell as TERMPAPER_PANE_ID. */
  paneId: string;
  sessionId: string;
  terminal: Terminal;
  segmentManager: SegmentManager;
  /** The Termpaper protocol for this pane (RFC). */
  protocol: PaneProtocol;
  /** Line feed mode content in this pane. */
  lineFeed: LineFeedHandler;
  /** Canvas address mode in this pane (RFC 9). */
  canvas: CanvasMode;
  /** Stops watching for device pixel ratio changes. */
  disposeDprWatch: () => void;
  processOutput: (data: Uint8Array) => void;
  container: HTMLElement;
  parent: SplitNode | null;
  tabTitle: string | null;
  windowTitle: string | null;
  selectionCursor: SelectionCursor;
  titleDisposables: { dispose(): void }[];
  /** The pane's renderer (terminal.ts): WebGL kept alive across lost contexts, released in hidden tabs. */
  renderer: PaneRenderer<ITextureProvider>;
  /** Re-fit rows and columns after padding or font changes. */
  fit: () => void;
  /** Ctrl+wheel zoom for this pane, in points relative to the Settings font size. */
  fontOffset: number;
  /** Working directory last reported by the shell (OSC 7 or OSC 9;9), if any. */
  cwd: string | null;
  /** Serializes the buffer, with colours, for the session file. */
  serializer: SerializeAddon;
  /** True when output arrived since the scrollback was last saved. */
  outputSinceSnapshot: boolean;
  /** A placeholder's (its shell failed to start): the history it was restored with, saved as is. */
  keptScrollback?: string | null;
  /** A placeholder's: what failed to start, and why. */
  failed?: SpawnFailure;
  header: PaneHeader;
  /** Live strip over the bottom of the pane while it is scrolled back. */
  miniSplit: MiniSplit;
  /** The pane's input: in order, a big paste in chunks, its progress shown, Esc and Ctrl+C dropping its rest. */
  input: PaneInput;
  /**
   * Take the session's output into this pane, through a channel of its own
   * (again, for a session taken back after a tear-off that did not happen).
   */
  startOutput(): void;
  /** Take no more of it. */
  stopOutput(): void;
}

/** How a new leaf starts: its id and configuration, and what to restore into it. */
export interface LeafOptions {
  paneId?: string;
  startCwd?: string | null;
  command?: string | null;
  /** Type `command` into the shell once it has started. */
  runCommand?: boolean;
  /** Folder last reported, shown until the shell reports one. */
  cwd?: string | null;
  /** Serialized buffer from the last session, written above the new prompt. */
  scrollback?: string | null;
  /** The user's Allow or Deny, carried with a pane torn off from another window: not asked again. */
  consent?: 'y' | 'n' | null;
  /** A pane torn off from another window: its buffer, written back as it was (no restored marker). */
  carriedScrollback?: string | null;
  /** The torn-off pane's size, which its buffer is parsed at before the pane takes its new size. */
  carriedSize?: { cols: number; rows: number };
  /** A pane torn off after its process exited: it has no session; `notice` shows if its buffer did not come. */
  exited?: { code: number | null; notice: string };
  /** The pane's shell failed to start: a placeholder saying so, where Enter starts the default shell. */
  failed?: SpawnFailure;
}

/**
 * What a new leaf writes before anything else, and whether it then starts its
 * session's output (for a session adopted from another window, the output
 * held while it moved, then live output). A placeholder or an exited pane
 * has no session to start.
 */
export function leafStartup(opts: Pick<LeafOptions, 'scrollback' | 'carriedScrollback' | 'carriedSize' | 'failed' | 'exited'>): {
  write: string[];
  startOutput: boolean;
  /** The size to parse `write` at first (a carried buffer's), then the pane fits its place. */
  size?: { cols: number; rows: number };
} {
  const write: string[] = [];
  if (opts.carriedScrollback) write.push(opts.carriedScrollback);
  else if (opts.scrollback) write.push(restoredScrollback(opts.scrollback));
  if (opts.failed) write.push(failedPaneNotice(opts.failed.shell, opts.failed.error));
  else if (opts.exited && !opts.carriedScrollback) write.push(opts.exited.notice);
  const startOutput = !opts.failed && !opts.exited;
  return opts.carriedScrollback && opts.carriedSize ? { write, startOutput, size: opts.carriedSize } : { write, startOutput };
}

/**
 * A pane's history as saved: its buffer, with colours; for a placeholder,
 * the history it was restored with, without the notice of what failed (its
 * shell is retried at each start, and the notices would pile up).
 */
export function paneHistory(leaf: Pick<ViewLeaf, 'keptScrollback'> & { serializer: Pick<SerializeAddon, 'serialize'> }): string | null {
  if (leaf.keptScrollback !== undefined) return leaf.keptScrollback;
  return leaf.serializer.serialize({ scrollback: SCROLLBACK_LINES, excludeModes: true, excludeAltBuffer: true });
}

/** Display name of a shell program: `C:\x\pwsh.exe` gives `pwsh`. */
export function shellDisplayName(shellPath: string | null): string {
  if (!shellPath) return 'Terminal';
  return shellPath.replace(/\\/g, '/').split('/').pop()!.replace(/\.exe$/i, '') || shellPath;
}

export function paneTitle(leaf: ViewLeaf): string {
  return tabLabel({ shell: shellDisplayName(leaf.shellPath), cwd: leaf.cwd, tabTitle: leaf.tabTitle, windowTitle: leaf.windowTitle });
}

export interface SplitNode {
  kind: 'split';
  direction: 'horizontal' | 'vertical';
  children: ViewNode[];
  /** The user's sizes: what is saved, and what dividers and keyboard resizing change. */
  sizes: number[];
  /** Sizes shown instead while the focused pane is enlarged (see focus-size.ts). */
  shown?: number[];
  dividers: HTMLElement[];
  container: HTMLElement;
  parent: SplitNode | null;
}

export type ViewNode = ViewLeaf | SplitNode;

/** Fractions that divide a split container equally among `n` children. */
export function equalSizes(n: number): number[] {
  return Array.from({ length: n }, () => 1 / n);
}

export interface SplitViewCallbacks {
  onLeafCreated: (leaf: ViewLeaf) => void;
  onLeafRemoved: (leaf: ViewLeaf) => void;
  onLeafTitleChanged: (leaf: ViewLeaf) => void;
  onFocusedLeafChanged: (leaf: ViewLeaf | null) => void;
  onLeafActivity: (leaf: ViewLeaf, data: Uint8Array) => void;
  onLeafBell: (leaf: ViewLeaf) => void;
  /** The leaf's session was released to another window: its output here has all arrived. */
  onLeafHeld: (leaf: ViewLeaf) => void;
  /** The leaf's process exited, with its code (null if unknown). */
  onLeafExit: (leaf: ViewLeaf, code: number | null) => void;
}

// ---------------------------------------------------------------------------
// Context menu (single shared instance)
// ---------------------------------------------------------------------------

let contextMenu: HTMLElement | null = null;
/** While the menu shows: what hides it (a click or a right click elsewhere, Escape). */
let menuDismissal: AbortController | null = null;

function getContextMenu(): HTMLElement {
  if (contextMenu) return contextMenu;
  contextMenu = document.createElement('div');
  contextMenu.className = 'split-context-menu';
  document.body.appendChild(contextMenu);
  return contextMenu;
}

function hideContextMenu(): void {
  if (contextMenu) contextMenu.style.display = 'none';
  menuDismissal?.abort();
  menuDismissal = null;
}

/** The menu shows: a click, another right click or Escape anywhere hides it. */
function dismissContextMenuOnInput(): void {
  if (menuDismissal) return;
  menuDismissal = new AbortController();
  const { signal } = menuDismissal;
  document.addEventListener('click', hideContextMenu, { signal });
  document.addEventListener('contextmenu', () => hideContextMenu(), { signal });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideContextMenu();
  }, { signal });
}

// ---------------------------------------------------------------------------
// SplitViewTree
// ---------------------------------------------------------------------------

export type NavigationDirection = 'up' | 'down' | 'left' | 'right';

export class SplitViewTree {
  private rootContainer: HTMLElement;
  private callbacks: SplitViewCallbacks;
  private _root: ViewNode | null = null;
  private __focusedLeaf: ViewLeaf | null = null;
  private _heldArrows = new Set<string>();
  private _pickingShell = false;
  private __focusedIframeId: string | null = null;
  /** What the tree listens with on the window and the document, until it is disposed. */
  private listening = new AbortController();

  private get _focusedLeaf(): ViewLeaf | null { return this.__focusedLeaf; }
  private set _focusedLeaf(leaf: ViewLeaf | null) {
    const changed = this.__focusedLeaf !== leaf;
    if (changed) {
      this.__focusedLeaf?.container.classList.remove('split-view-leaf-focused');
    }
    this.__focusedLeaf = leaf;
    this.updateFocusHighlight();
    this.applyFocusSizes();
    if (changed) this.callbacks.onFocusedLeafChanged(leaf);
  }

  /**
   * Show the focused pane at least the share of the tab set by the
   * focusMinWidth and focusMinHeight settings, by showing the splits above it
   * at other sizes. The user's sizes are left as they are.
   */
  applyFocusSizes(): void {
    const { focusMinWidth, focusMinHeight } = getSettings();
    const path: SplitNode[] = [];
    const steps: PathStep[] = [];
    if (focusMinWidth > 0 || focusMinHeight > 0) {
      let child: ViewNode | null = this.__focusedLeaf;
      while (child?.parent) {
        const parent: SplitNode = child.parent;
        const index = parent.children.indexOf(child);
        if (index < 0 || parent.sizes.length !== parent.children.length) break;
        path.unshift(parent);
        steps.unshift({ direction: parent.direction, sizes: parent.sizes, index });
        child = parent;
      }
    }
    const shown = focusSizes(steps, focusMinWidth / 100, focusMinHeight / 100);
    const visit = (node: ViewNode | null): void => {
      if (!node || node.kind !== 'split') return;
      const i = path.indexOf(node);
      const next = i >= 0 && shown[i].some((s, k) => Math.abs(s - node.sizes[k]) > SIZE_EPSILON) ? shown[i] : undefined;
      if (String(next) !== String(node.shown)) {
        node.shown = next;
        this.applyLayout(node);
      }
      node.children.forEach(visit);
    };
    visit(this._root);
  }

  /** Make what a split shows its user's sizes, before they are resized by hand. */
  private keepShownSizes(node: SplitNode): void {
    if (!node.shown) return;
    node.sizes = node.shown;
    node.shown = undefined;
  }

  private get _focusedIframeId(): string | null { return this.__focusedIframeId; }
  private set _focusedIframeId(id: string | null) {
    this.__focusedIframeId = id;
    this.__focusedLeaf?.segmentManager.setFocusedIframe(id);
    this.updateFocusHighlight();
  }

  private updateFocusHighlight(): void {
    const leaf = this.__focusedLeaf;
    if (leaf) {
      leaf.container.classList.toggle('split-view-leaf-focused', this.__focusedIframeId === null);
    }
  }

  onEdgeNavigation: ((direction: NavigationDirection) => void) | null = null;
  onCloseLastPane: (() => void) | null = null;
  /** "Save Window as Preset…" was chosen in the pane menu at (x, y). */
  onSavePreset: ((x: number, y: number) => void) | null = null;
  /** "Save Tab as Template…" was chosen in the pane menu at (x, y). */
  onSaveTemplate: ((x: number, y: number) => void) | null = null;

  clearFocusHighlight(): void {
    this.__focusedLeaf?.container.classList.remove('split-view-leaf-focused');
    this.__focusedLeaf?.segmentManager.setFocusedIframe(null);
  }

  get root(): ViewNode | null {
    return this._root;
  }

  get focusedLeaf(): ViewLeaf | null {
    return this.__focusedLeaf;
  }

  constructor(rootContainer: HTMLElement, callbacks: SplitViewCallbacks) {
    this.rootContainer = rootContainer;
    this.callbacks = callbacks;

    window.addEventListener('message', (event) => {
      const { type, name, data } = event.data ?? {};
      // Only from the page the user is typing into: any page can post this, at load or from a timer,
      // to move the keyboard to another item (its own fake prompt), resize panes or go full screen (RFC 11.3).
      if (type === 'termpaper' && name === '_nav_key' && focusedFrameOf(event.source)) {
        this.handleIframeNavKey(event.source as Window, data?.key, data?.shiftKey);
      }
    }, { signal: this.listening.signal });
  }

  createLeaf(sessionId: string, parentContainer: HTMLElement, shellPath: string | null = null, opts: LeafOptions = {}): ViewLeaf {
    const self = this;
    if (opts.failed) markExited(sessionId);
    if (opts.exited) markExited(sessionId, opts.exited.code);
    const container = document.createElement('div');
    container.className = 'split-view-leaf';
    container.style.backgroundColor = getSettings().backgroundColor;
    parentContainer.appendChild(container);

    /** What the pane listens with outside its own elements, until it is disposed. */
    const listening = new AbortController();
    const segmentManager = new SegmentManager(container);
    const input = new PaneInput(container, sessionInput(sessionId), () => !hasExited(sessionId));
    // Esc while a paste drains stops it, and goes no further (capture: before xterm has it).
    container.addEventListener('keydown', (e) => input.handleKey(e), true);
    /** Input to the pane's process (nothing once it has exited). */
    const send = (data: string | Uint8Array) => input.send(data);
    const header = createPaneHeader();
    applyPaneHeaderSettings(header, getSettings());
    container.prepend(header.el);
    const xtermContainer = segmentManager.getActiveContainer();
    // We need a forward reference to leaf for the accelerator callback.
    // leafRef is assigned after the leaf object is constructed below.
    let leafRef: ViewLeaf | null = null;
    const hasBackgroundImage = !!getSettings().backgroundImagePath;
    const { terminal, renderer, fit, holdFit } = createTerminal(
      xtermContainer,
      (e) => {
        if (leafRef) return this.handleKeyAccelerator(e, leafRef);
        return false;
      },
      () => leafRef ? leafRef.selectionCursor.getRectText() : null,
      computeTerminalTheme(),
      hasBackgroundImage,
      getSettings().terminalPadding,
      { family: getSettings().fontFamily, size: paneFontSize(getSettings().fontSize, 0).size },
    );
    segmentManager.init(terminal);
    const serializer = new SerializeAddon();
    terminal.loadAddon(serializer);

    // Apply background image to the new terminal's viewport
    if (hasBackgroundImage) {
      requestAnimationFrame(() => applyViewportBackgrounds());
    }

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
            writeTerminal: (data) => {
              notePaneActivity(header, data);
              self.callbacks.onLeafActivity(leafRef!, data);
              terminal.write(data);
              leafRef?.miniSplit.write(data);
            },
            writePty: (data) => send(data),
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
        if (opts.consent) protocol.setConsent(opts.consent);
        // Spec 3: rows l=r items leave, deleted at the next prompt mark where the pane's shell allows it.
        const collapse = new RowCollapse(terminal, {
          allowed: () => collapseAllowed(shellKind(leafRef ? leafRef.shellPath : shellPath, ON_WINDOWS)),
          occupied: (line) => segmentManager.covers(line),
        });
        const lineFeed = new LineFeedHandler(segmentManager, protocol, getAudioPages(), {
          collapse,
          // Read at each freeze: changing the setting applies to the next item that ends.
          freeze: (frame, size) => freezeContent(frame, size, getSettings().frozenContentCapture),
        });
        protocol.addHandler(lineFeed);
        const canvas = attachCanvasMode(terminal, protocol, undefined, getAudioPages(), collapse);
        renderer.setTextureProvider(canvas.provider);
        // Spec 1.3: a prompt mark ends the output-only scopes whose sc xterm has already parsed; then,
        // after what those ends erase at the mark's place in the stream, the marked rows collapse (spec 3.2).
        // If a draw run is open by then (one opened after the mark), RowCollapse deletes nothing and drops the marks.
        const promptMarks = onPromptMark(terminal.parser, () => {
          protocol.promptMark();
          terminal.write('', () => collapse.promptMark());
        });

        // A burst of resizes (a divider or the window dragged) sends the pty its last size only.
        const resizer = paneResizer(sessionId, () => ({ rows: terminal.rows, cols: terminal.cols, ...ptyPixelSize(metrics()) }));
        const resizePty = () => resizer.request();

        // Device pixel ratio changes (moving to another monitor, OS zoom).
        const dprQuery = () => matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        let dprList = dprQuery();
        const onDprChange = () => {
          dprList.removeEventListener('change', onDprChange);
          dprList = dprQuery();
          dprList.addEventListener('change', onDprChange);
          resizePty();
          protocol.resized();
        };
        dprList.addEventListener('change', onDprChange);


    // The pane's initial command is typed once the shell's startup output has
    // gone quiet, so it lands at the prompt rather than racing the shell.
    let pendingCommand = opts.runCommand ? opts.command ?? null : null;
    let commandTimer: ReturnType<typeof setTimeout> | null = null;

    const processOutput = (data: Uint8Array) => {
      protocol.feed(data);
      if (pendingCommand !== null) {
        if (commandTimer) clearTimeout(commandTimer);
        commandTimer = setTimeout(() => {
          if (pendingCommand !== null) send(pendingCommand + '\r');
          pendingCommand = null;
        }, INITIAL_COMMAND_QUIET_MS);
      }
    };

    // Wire terminal input/resize
    terminal.onData((data) => {
      if (opts.failed) {
        if (isEnter(data) && leafRef) void this.startDefaultShell(leafRef);
        return;
      }
      send(data);
    });

    terminal.onResize(() => {
      resizePty();
      // ConPTY lays out what it echoes at the size it has: input it got before the new size would be
      // drawn for the old one, on rows xterm has already rewrapped (a command typed just after a window
      // narrowed landed a row or two off). So the pane's input waits until the size has reached ConPTY
      // (for INPUT_HOLD_MAX_MS at most: a long drag sends no size until it stops, so during one the hold
      // re-arms every INPUT_HOLD_MAX_MS and input goes in between, laid out for whatever size ConPTY has).
      if (ON_WINDOWS) input.holdUntil(resizer.settled(), INPUT_HOLD_MAX_MS);
      protocol.resized();
    });

    // The session's output, paced: acknowledged as xterm parses it (see output-flow.ts).
    let stream: OutputStream | null = null;
    /** Streams replaced by a newer one, still delivering what was on its way. */
    const retired = new Set<OutputStream>();
    const startOutputStream = () => {
      // Taken back before its held mark came: what was on its way still arrives.
      const previous = stream;
      if (previous) {
        previous.retire();
        retired.add(previous);
        void previous.ended.then(() => retired.delete(previous));
      }
      stream = startOutput(sessionId, markingParsed({
        output: (data) => processOutput(data),
        whenParsed: (fn) => protocol.afterFeed(fn),
        foreground: (pgid) => protocol.foregroundChanged(pgid),
        held: () => { if (leafRef) self.callbacks.onLeafHeld(leafRef); },
        exit: (code) => { if (leafRef) self.callbacks.onLeafExit(leafRef, code); },
      }, () => {
        // Its saved history changes once xterm has the output in its buffer.
        if (leafRef) leafRef.outputSinceSnapshot = true;
      }), previous?.ended);
    };

    const selectionCursor = new SelectionCursor(terminal, container);
    const miniSplit = new MiniSplit(terminal, container, serializer, {
      input: (data) => send(data),
      onKey: (e) => (leafRef ? this.handleMiniSplitKey(e, leafRef) : false),
      onFocus: () => {
        this._focusedIframeId = null;
        if (leafRef) this._focusedLeaf = leafRef;
      },
    });

    const leaf: ViewLeaf = {
      kind: 'leaf',
      paneId: opts.paneId ?? crypto.randomUUID(),
      sessionId,
      shellPath,
      terminal,
      segmentManager,
      protocol,
      lineFeed,
      canvas,
      disposeDprWatch: () => dprList.removeEventListener('change', onDprChange),
      processOutput,
      container,
      parent: null,
      tabTitle: null,
      windowTitle: null,
      selectionCursor,
      titleDisposables: [promptMarks, collapse, resizer, { dispose: () => listening.abort() }],
      renderer,
      fit,
      fontOffset: 0,
      cwd: opts.cwd ?? null,
      startCwd: opts.startCwd ?? null,
      initialCommand: opts.command ?? null,
      serializer,
      outputSinceSnapshot: false,
      ...(opts.failed ? { keptScrollback: opts.scrollback ?? null, failed: opts.failed } : {}),
      header,
      miniSplit,
      input,
      startOutput: startOutputStream,
      stopOutput: () => {
        stream?.dispose();
        for (const s of retired) s.dispose();
      },
    };

    leafRef = leaf;
    setPaneHeaderTitle(header, paneTitle(leaf));
    const titleChanged = () => {
      setPaneHeaderTitle(header, paneTitle(leaf));
      this.callbacks.onLeafTitleChanged(leaf);
    };
    header.el.addEventListener('mousedown', (e) => {
      if (e.button === 0) requestAnimationFrame(() => terminal.focus());
    });

    // OSC 0: set both tab title and window title
    leaf.titleDisposables.push(
      terminal.parser.registerOscHandler(0, (data) => {
        leaf.tabTitle = data || null;
        leaf.windowTitle = data || null;
        titleChanged();
        return false;
      }),
    );

    // OSC 1: set tab/icon title only
    leaf.titleDisposables.push(
      terminal.parser.registerOscHandler(1, (data) => {
        leaf.tabTitle = data || null;
        titleChanged();
        return false;
      }),
    );

    // OSC 2: set window title only
    leaf.titleDisposables.push(
      terminal.parser.registerOscHandler(2, (data) => {
        leaf.windowTitle = data || null;
        titleChanged();
        return false;
      }),
    );

    // Working directory reports: OSC 7 (file://host/path) and OSC 9;9 (path).
    // The tab shows the folder when the shell set no title, so a change retitles it.
    const setCwd = (cwd: string | null): boolean => {
      if (cwd === null) return false;
      if (cwd !== leaf.cwd) {
        leaf.cwd = cwd;
        titleChanged();
      }
      return true;
    };
    leaf.titleDisposables.push(
      terminal.parser.registerOscHandler(7, (data) => (setCwd(parseOsc7(data)), false)),
      terminal.parser.registerOscHandler(9, (data) => (setCwd(parseOsc9Cwd(data)), false)),
    );

    // Bell handler
    terminal.onBell(() => this.callbacks.onLeafBell(leaf));

    // Track focus — xterm.js textarea receives focus events
    const textarea = terminal.textarea;
    if (textarea) {
      textarea.addEventListener('focus', () => {
        this._focusedIframeId = null;
        this._focusedLeaf = leaf;
      });
    }

    // Track iframe focus
    segmentManager.onIframeFocused = (iframeId) => {
      this._focusedLeaf = leaf;
      this._focusedIframeId = iframeId;
    };

    // Context menu
    // Ctrl+wheel zooms this pane's font: up is bigger, down is smaller.
    container.addEventListener('wheel', (e) => {
      if (!e.ctrlKey || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const { size, offset } = paneFontSize(getSettings().fontSize, leaf.fontOffset + (e.deltaY < 0 ? 1 : -1));
      leaf.fontOffset = offset;
      if (terminal.options.fontSize !== size) {
        terminal.options.fontSize = size;
        leaf.fit();
        protocol.resized();
      }
    }, { passive: false, capture: true });

    container.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.showContextMenu(e.clientX, e.clientY, leaf);
    });

    // Ctrl+drag rectangle selection: the document is listened to while the drag lasts.
    let rectDrag: AbortController | null = null;
    listening.signal.addEventListener('abort', () => rectDrag?.abort());

    container.addEventListener('mousedown', (e) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const dims = cellMetrics(terminal);
      if (!dims) return;
      const screen = container.querySelector('.xterm-screen');
      if (!screen) return;
      const rect = screen.getBoundingClientRect();
      const col = Math.floor((e.clientX - rect.left) / dims.width);
      const row = Math.floor((e.clientY - rect.top) / dims.height) + terminal.buffer.active.viewportY;
      selectionCursor.startMouseRect(col, row);
      e.preventDefault();
      if (rectDrag) return;
      rectDrag = new AbortController();
      const { signal } = rectDrag;

      document.addEventListener('mousemove', (e) => {
        const dims = cellMetrics(terminal);
        if (!dims) return;
        const screen = container.querySelector('.xterm-screen');
        if (!screen) return;
        const rect = screen.getBoundingClientRect();
        const buf = terminal.buffer.active;
        const col = Math.max(0, Math.min(Math.floor((e.clientX - rect.left) / dims.width), terminal.cols - 1));
        const row = Math.max(0, Math.min(Math.floor((e.clientY - rect.top) / dims.height) + buf.viewportY, buf.baseY + terminal.rows - 1));
        selectionCursor.updateMouseRect(col, row);
      }, { signal });

      document.addEventListener('mouseup', () => {
        rectDrag?.abort();
        rectDrag = null;
        selectionCursor.finishMouseRect();
      }, { signal });
    });

    if (this._root === null) {
      this._root = leaf;
    }

    this._focusedLeaf = leaf;
    this.callbacks.onLeafCreated(leaf);

    const startup = leafStartup(opts);
    if (startup.size) {
      // A torn-off pane: its buffer is parsed at the size its pseudo console has, then the pane fits
      // its new place, so both reflow alike, as for a live resize.
      terminal.resize(startup.size.cols, startup.size.rows);
    }
    // The pane's first size goes at once: the shell starts at 80x24 until then.
    resizer.now();

    for (const data of startup.write) terminal.write(data);
    // No fit before the carried buffer is parsed (fits come from a resize observer, never this synchronous code).
    if (startup.size) holdFit(new Promise<void>((parsed) => terminal.write('', parsed)));
    if (!startup.startOutput) return leaf;

    // The leaf is registered and its terminal wired, so its output can start now.
    // Starting earlier would drop ConPTY's startup cursor query and hang the shell.
    // Don't start it later either: the bundled ConPTY opens with ESC[6n and DA1
    // (ESC[c) and holds the shell's output until xterm answers through onData
    // (wired above), giving up after about a second. Answered here, the reply
    // goes back within ~35 ms of the first output.
    leaf.startOutput();

    return leaf;
  }

  /**
   * Ask which shell the new pane should run, defaulting to this pane's, then
   * split. Escape or a click elsewhere cancels without splitting.
   */
  async requestSplit(leaf: ViewLeaf, direction: 'horizontal' | 'vertical'): Promise<ViewLeaf | null> {
    if (this._pickingShell) return null;
    this._pickingShell = true;
    try {
      const shells = await listShells();
      if (shells.length === 0) return await this.split(leaf, direction);
      const choice = await pickShell(leaf.container, shells, leaf.shellPath, 'New pane: terminal type');
      if (!choice) {
        leaf.terminal.focus();
        return null;
      }
      return await this.split(leaf, direction, choice.path);
    } finally {
      this._pickingShell = false;
    }
  }

  async split(leaf: ViewLeaf, direction: 'horizontal' | 'vertical', shellPath: string | null = leaf.shellPath): Promise<ViewLeaf> {
    const paneId = crypto.randomUUID();
    const { sessionId: newSessionId } = await spawnSession(shellPath, { paneId });

    const parent = leaf.parent;

    // Same direction as parent → insert as sibling
    if (parent && parent.direction === direction) {
      const idx = parent.children.indexOf(leaf);
      const oldSize = parent.sizes[idx];
      const halfSize = oldSize / 2;

      const divider = createDivider(direction);

      // Create new leaf — insert into DOM after the existing leaf
      const newLeaf = this.createLeaf(newSessionId, parent.container, shellPath, { paneId });
      // Position in DOM: leaf.container, then divider, then newLeaf.container
      leaf.container.after(divider, newLeaf.container);

      newLeaf.parent = parent;

      // Insert into arrays after idx
      parent.children.splice(idx + 1, 0, newLeaf);
      parent.sizes.splice(idx, 1, halfSize, halfSize);
      if (getSettings().equalizePanes) parent.sizes = equalSizes(parent.children.length);
      parent.dividers.splice(idx, 0, divider);

      this.applyLayout(parent);
      this.wireDivider(parent, divider);

      requestAnimationFrame(() => newLeaf.terminal.focus());
      return newLeaf;
    }

    // Different direction (or leaf is root) → wrap in new SplitNode
    const splitContainer = document.createElement('div');
    splitContainer.className = `split-container ${direction}`;

    const divider = createDivider(direction);

    // Replace leaf's container in the DOM with the split container
    const parentEl = leaf.container.parentElement!;
    parentEl.replaceChild(splitContainer, leaf.container);

    // Reparent existing leaf as first child
    splitContainer.appendChild(leaf.container);
    splitContainer.appendChild(divider);

    // Create new leaf as second child
    const newLeaf = this.createLeaf(newSessionId, splitContainer, shellPath, { paneId });

    // Build split node
    const splitNode: SplitNode = {
      kind: 'split',
      direction,
      children: [leaf, newLeaf],
      sizes: [0.5, 0.5],
      dividers: [divider],
      container: splitContainer,
      parent: parent,
    };

    leaf.parent = splitNode;
    newLeaf.parent = splitNode;

    // Replace in tree
    if (this._root === leaf) {
      this._root = splitNode;
    } else if (parent) {
      this.replaceChild(parent, leaf, splitNode);
    }

    this.applyLayout(splitNode);
    this.wireDivider(splitNode, divider);

    requestAnimationFrame(() => newLeaf.terminal.focus());
    return newLeaf;
  }

  /** The tree as saved in session and preset files. */
  captureLayout(): LayoutNode | null {
    const capture = (node: ViewNode): LayoutNode => node.kind === 'leaf'
      ? { type: 'pane', id: node.paneId, shell: node.shellPath, startCwd: node.startCwd, cwd: node.cwd, command: node.initialCommand }
      : { type: 'split', direction: node.direction, sizes: normalizeSizes(node.sizes, node.children.length), children: node.children.map(capture) };
    return this._root ? capture(this._root) : null;
  }

  /**
   * Build an empty tree from a saved layout. Every pane's session must already
   * be spawned, in `sessions` by pane id (a failed one becomes a placeholder);
   * `scrollback` holds saved history by pane id. `carried` adds to a pane's
   * options (a tab torn off from another window).
   */
  buildLayout(layout: LayoutNode, sessions: Map<string, PaneSession>, scrollback: Record<string, string>, runCommands: boolean, carried?: (paneId: string) => LeafOptions): void {
    const build = (node: LayoutNode, parentEl: HTMLElement, parent: SplitNode | null): ViewNode => {
      if (node.type === 'pane') {
        const session = sessions.get(node.id)!;
        const leaf = this.createLeaf(session.sessionId, parentEl, node.shell, {
          paneId: node.id, startCwd: node.startCwd, command: node.command, runCommand: runCommands,
          cwd: node.cwd, scrollback: scrollback[node.id] ?? null, failed: session.failed,
          ...(carried?.(node.id) ?? {}),
        });
        leaf.parent = parent;
        return leaf;
      }
      const container = document.createElement('div');
      container.className = `split-container ${node.direction}`;
      parentEl.appendChild(container);
      const split: SplitNode = { kind: 'split', direction: node.direction, children: [], sizes: [...node.sizes], dividers: [], container, parent };
      node.children.forEach((child, i) => {
        if (i > 0) {
          const divider = createDivider(node.direction);
          container.appendChild(divider);
          split.dividers.push(divider);
        }
        split.children.push(build(child, container, split));
      });
      this.applyLayout(split);
      for (const divider of split.dividers) this.wireDivider(split, divider);
      return split;
    };
    this._root = build(layout, this.rootContainer, null);
  }

  private _startingDefault = new Set<ViewLeaf>();

  /**
   * Enter in a placeholder pane (its shell failed to start): start the
   * default shell in its place, keeping the pane's id, folder and history.
   * If that fails too, the placeholder says so and Enter tries again.
   */
  private async startDefaultShell(placeholder: ViewLeaf): Promise<void> {
    if (this._startingDefault.has(placeholder)) return;
    this._startingDefault.add(placeholder);
    try {
      const cwd = placeholder.cwd ?? placeholder.startCwd;
      let sessionId: string;
      try {
        ({ sessionId } = await spawnSession(null, { paneId: placeholder.paneId, cwd, startCwd: placeholder.startCwd }));
      } catch (e) {
        placeholder.terminal.write(failedPaneNotice(null, e instanceof Error ? e.message : String(e)));
        return;
      }
      // Closed while the shell started: it has no pane.
      if (!this.getAllLeaves().includes(placeholder)) {
        invoke('close_session', { sessionId }).catch(() => {});
        return;
      }
      const history = paneHistory(placeholder);
      const leaf = this.createLeaf(sessionId, placeholder.container.parentElement!, null, {
        paneId: placeholder.paneId, startCwd: placeholder.startCwd, cwd: placeholder.cwd, scrollback: history,
      });
      placeholder.container.before(leaf.container);
      leaf.parent = placeholder.parent;
      if (this._root === placeholder) this._root = leaf;
      else if (placeholder.parent) this.replaceChild(placeholder.parent, placeholder, leaf);
      disposeLeafParts(placeholder);
      this.callbacks.onLeafRemoved(placeholder);
      if (leaf.parent) this.applyLayout(leaf.parent);
      this._focusedLeaf = leaf;
      requestAnimationFrame(() => leaf.terminal.focus());
    } finally {
      this._startingDefault.delete(placeholder);
    }
  }

  /** Make the pane with this id the focused one, if it is in this tree. */
  focusPane(paneId: string): void {
    const leaf = this.getAllLeaves().find((l) => l.paneId === paneId);
    if (leaf) this._focusedLeaf = leaf;
  }

  /** Close a pane as the user does: remove it, or close the tab if it is the last one. */
  closePane(leaf: ViewLeaf): void {
    if (this._root !== leaf || leaf.parent !== null) {
      this.removeLeaf(leaf);
    } else if (this.onCloseLastPane) {
      this.onCloseLastPane();
    }
  }

  removeLeaf(leaf: ViewLeaf): void {
    this.disposeLeaf(leaf);

    const parent = leaf.parent;
    if (!parent) {
      // Was the only leaf
      this._root = null;
      return;
    }

    const idx = parent.children.indexOf(leaf);
    const N = parent.children.length;

    // Remove divider and redistribute size
    if (idx < N - 1) {
      // Not last child: remove divider to the right
      parent.dividers[idx].remove();
      parent.dividers.splice(idx, 1);
      parent.sizes[idx + 1] += parent.sizes[idx];
    } else {
      // Last child: remove divider to the left
      parent.dividers[idx - 1].remove();
      parent.dividers.splice(idx - 1, 1);
      parent.sizes[idx - 1] += parent.sizes[idx];
    }

    parent.children.splice(idx, 1);
    parent.sizes.splice(idx, 1);
    if (getSettings().equalizePanes) parent.sizes = equalSizes(parent.children.length);

    // Determine focus target before potential collapse
    let focusNode: ViewNode;

    // Collapse if only 1 child remains
    if (parent.children.length === 1) {
      const survivor = parent.children[0];
      survivor.parent = parent.parent;

      const survivorContainer = survivor.container;
      survivorContainer.style.flex = '';
      parent.container.replaceWith(survivorContainer);

      if (this._root === parent) {
        this._root = survivor;
      } else if (parent.parent) {
        this.replaceChild(parent.parent, parent, survivor);
        this.applyLayout(parent.parent);
      }

      focusNode = survivor;
    } else {
      // Re-layout remaining children
      this.applyLayout(parent);
      focusNode = parent.children[Math.min(idx, parent.children.length - 1)];
    }

    const firstLeaf = this.findFirstLeaf(focusNode);
    if (firstLeaf) {
      this._focusedLeaf = firstLeaf;
      requestAnimationFrame(() => firstLeaf.terminal.focus());
    }
  }

  /** Close every pane, and its session: the tab is closing. */
  dispose(): void {
    this.listening.abort();
    if (this._root) {
      this.disposeNode(this._root);
      this._root = null;
    }
    this._focusedLeaf = null;
  }

  /** Release everything the tree holds in this window, keeping every pane's session (they go with the tab). */
  detach(): void {
    this.listening.abort();
    for (const leaf of this.getAllLeaves()) disposeLeafParts(leaf);
  }

  // -------------------------------------------------------------------------
  // Keyboard accelerators
  // -------------------------------------------------------------------------

  /**
   * A key typed in a pane's mini split. Alt+Up goes back to the pane, Escape
   * closes the strip and scrolls the pane to the bottom; other Alt keys work
   * as they do in the pane. Returns true when the key must not reach the shell.
   */
  private handleMiniSplitKey(event: KeyboardEvent, leaf: ViewLeaf): boolean {
    const plainAlt = event.altKey && !event.ctrlKey && !event.shiftKey;
    if (event.type === 'keydown' && plainAlt && event.key === 'ArrowUp') {
      leaf.terminal.focus();
      return true;
    }
    if (event.type === 'keydown' && event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.shiftKey) {
      leaf.miniSplit.close();
      leaf.terminal.scrollToBottom();
      leaf.terminal.focus();
      return true;
    }
    if (!event.altKey || event.key === '`') return false;
    return this.handleKeyAccelerator(event, leaf);
  }

  handleKeyAccelerator(event: KeyboardEvent, leaf: ViewLeaf): boolean {
    // Alt+`: enter selection cursor mode
    if (event.type === 'keydown' && event.altKey && event.key === '`'
        && !event.ctrlKey && !event.shiftKey) {
      if (!leaf.selectionCursor.active) {
        leaf.selectionCursor.enter();
        return true;
      }
    }

    // Route non-Alt keys to selection cursor when active
    if (leaf.selectionCursor.active && !event.altKey) {
      if (event.type === 'keydown') {
        return leaf.selectionCursor.handleKey(event);
      }
      // Suppress keyup for nav keys to prevent PTY echo
      return true;
    }

    if (!event.altKey) return false;

    // Alt+F11: suppress xterm processing, let it bubble to document for fullscreen toggle
    if (event.key === 'F11') return true;

    // Handle keyup: remove arrow from held set
    if (event.type === 'keyup') {
      const dir = this.arrowToDirection(event.key);
      if (dir) this._heldArrows.delete(event.key);
      return false;
    }

    // Shift+Alt+Delete → remove pane (or close tab if last pane)
    if (event.shiftKey && event.key === 'Delete') {
      this.closePane(leaf);
      return true;
    }

    const dir = this.arrowToDirection(event.key);
    if (!dir) return false;

    if (event.shiftKey) {
      // Track held arrow for chord detection
      this._heldArrows.add(event.key);

      // Check for chord splits
      if (this._heldArrows.has('ArrowLeft') && this._heldArrows.has('ArrowRight')) {
        this._heldArrows.clear();
        this.requestSplit(leaf, 'horizontal');
        return true;
      }
      if (this._heldArrows.has('ArrowUp') && this._heldArrows.has('ArrowDown')) {
        this._heldArrows.clear();
        this.requestSplit(leaf, 'vertical');
        return true;
      }

      // Alt+Shift+Arrow → resize
      this.resizeInDirection(leaf, dir);
    } else {
      // Alt+Down from a scrolled-back pane goes to its mini split.
      if (dir === 'down' && leaf.miniSplit.isOpen) {
        leaf.miniSplit.focus();
        return true;
      }
      // Alt+Arrow → navigate
      if (dir === 'up') {
        // Alt+Up from terminal: try to focus bottom-most visible iframe first
        const visibleIframes = leaf.segmentManager.getVisibleIframesSorted();
        if (visibleIframes.length > 0) {
          const target = visibleIframes[visibleIframes.length - 1];
          this._focusedIframeId = target.id;
          leaf.segmentManager.focusIframe(target.id);
          return true;
        }
      }
      // Cross-pane navigation
      const neighbor = this.findNeighbor(leaf, dir);
      if (neighbor) {
        this._focusedIframeId = null;
        this._focusedLeaf = neighbor;
        if (dir === 'down') {
          // Entering from above: land on top-most iframe if any
          const iframes = neighbor.segmentManager.getVisibleIframesSorted();
          if (iframes.length > 0) {
            this._focusedIframeId = iframes[0].id;
            neighbor.segmentManager.focusIframe(iframes[0].id);
            return true;
          }
        }
        neighbor.terminal.focus();
      } else if (this.onEdgeNavigation) {
        this.onEdgeNavigation(dir);
      }
    }
    return true;
  }

  private handleIframeNavKey(source: Window, key: string, shiftKey?: boolean): void {
    // Alt+F11 from iframe: dispatch synthetic keydown on document for fullscreen toggle
    if (key === 'F11') {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', altKey: true, bubbles: true }));
      return;
    }

    // Find which leaf owns this iframe
    let ownerLeaf: ViewLeaf | null = null;
    let iframeId: string | null = null;
    const leaves = this.getAllLeaves();
    for (const leaf of leaves) {
      iframeId = leaf.segmentManager.findIframeIdByWindow(source);
      if (iframeId) { ownerLeaf = leaf; break; }
    }
    if (!ownerLeaf || !iframeId) return;

    const dir = this.arrowToDirection(key);
    if (!dir) return;

    if (shiftKey) {
      // Alt+Shift+Arrow from iframe → resize pane
      this.resizeInDirection(ownerLeaf, dir);
      return;
    }

    const visibleIframes = ownerLeaf.segmentManager.getVisibleIframesSorted();
    const currentIdx = visibleIframes.findIndex(f => f.id === iframeId);

    if (dir === 'up') {
      if (currentIdx > 0) {
        // Focus iframe above
        const target = visibleIframes[currentIdx - 1];
        this._focusedIframeId = target.id;
        ownerLeaf.segmentManager.focusIframe(target.id);
      } else {
        // At top-most iframe — navigate to pane above
        this._focusedIframeId = null;
        const neighbor = this.findNeighbor(ownerLeaf, 'up');
        if (neighbor) {
          this._focusedLeaf = neighbor;
          neighbor.terminal.focus();
        } else if (this.onEdgeNavigation) {
          this.onEdgeNavigation('up');
        }
      }
    } else if (dir === 'down') {
      if (currentIdx < visibleIframes.length - 1) {
        // Focus iframe below
        const target = visibleIframes[currentIdx + 1];
        this._focusedIframeId = target.id;
        ownerLeaf.segmentManager.focusIframe(target.id);
      } else {
        // At bottom-most iframe — focus terminal
        this._focusedIframeId = null;
        this._focusedLeaf = ownerLeaf;
        ownerLeaf.terminal.focus();
      }
    } else {
      // Alt+Left/Right from iframe → cross-pane navigation
      this._focusedIframeId = null;
      const neighbor = this.findNeighbor(ownerLeaf, dir);
      if (neighbor) {
        this._focusedLeaf = neighbor;
        neighbor.terminal.focus();
      } else if (this.onEdgeNavigation) {
        this.onEdgeNavigation(dir);
      }
    }
  }

  public getAllLeaves(): ViewLeaf[] {
    const result: ViewLeaf[] = [];
    if (this._root) this.collectLeaves(this._root, result);
    return result;
  }

  private collectLeaves(node: ViewNode, result: ViewLeaf[]): void {
    if (node.kind === 'leaf') {
      result.push(node);
    } else {
      for (const child of node.children) this.collectLeaves(child, result);
    }
  }

  findNeighbor(leaf: ViewLeaf, direction: NavigationDirection): ViewLeaf | null {
    const axis = (direction === 'left' || direction === 'right') ? 'vertical' : 'horizontal';
    const delta = (direction === 'right' || direction === 'down') ? 1 : -1;

    let child: ViewNode = leaf;
    let parent = leaf.parent;

    while (parent) {
      if (parent.direction === axis) {
        const idx = parent.children.indexOf(child);
        const neighborIdx = idx + delta;
        if (neighborIdx >= 0 && neighborIdx < parent.children.length) {
          // Descend into the sibling, picking the edge closest to origin
          const pickLast = delta > 0 ? false : true;
          return this.findEdgeLeaf(parent.children[neighborIdx], axis, pickLast);
        }
      }
      child = parent;
      parent = parent.parent;
    }

    return null;
  }

  resizeInDirection(leaf: ViewLeaf, direction: NavigationDirection): boolean {
    const axis = (direction === 'left' || direction === 'right') ? 'vertical' : 'horizontal';
    const delta = (direction === 'right' || direction === 'down') ? 1 : -1;
    let child: ViewNode = leaf;
    let parent = leaf.parent;

    while (parent) {
      if (parent.direction === axis) {
        const idx = parent.children.indexOf(child);
        // Growing in +delta direction: move divider at idx (between idx and idx+1)
        // Growing in -delta direction: move divider at idx-1 (between idx-1 and idx)
        let dividerIdx: number;
        let growIdx: number;
        let shrinkIdx: number;

        if (delta > 0) {
          dividerIdx = idx;
          if (dividerIdx >= parent.dividers.length) { child = parent; parent = parent.parent; continue; }
          growIdx = idx;
          shrinkIdx = idx + 1;
        } else {
          dividerIdx = idx - 1;
          if (dividerIdx < 0) { child = parent; parent = parent.parent; continue; }
          growIdx = idx;
          shrinkIdx = idx - 1;
        }

        this.keepShownSizes(parent);
        const transfer = Math.min(RESIZE_STEP, parent.sizes[shrinkIdx] - MIN_PANE_SHARE);
        if (transfer <= 0) return false;

        parent.sizes[growIdx] += transfer;
        parent.sizes[shrinkIdx] -= transfer;
        this.applyLayout(parent);
        return true;
      }
      child = parent;
      parent = parent.parent;
    }

    return false;
  }

  private findEdgeLeaf(node: ViewNode, axis: 'vertical' | 'horizontal', pickLast: boolean): ViewLeaf {
    if (node.kind === 'leaf') return node;
    if (node.direction === axis) {
      const idx = pickLast ? node.children.length - 1 : 0;
      return this.findEdgeLeaf(node.children[idx], axis, pickLast);
    }
    // Orthogonal axis — pick first child
    return this.findEdgeLeaf(node.children[0], axis, pickLast);
  }

  private arrowToDirection(key: string): NavigationDirection | null {
    switch (key) {
      case 'ArrowUp': return 'up';
      case 'ArrowDown': return 'down';
      case 'ArrowLeft': return 'left';
      case 'ArrowRight': return 'right';
      default: return null;
    }
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  private showContextMenu(x: number, y: number, leaf: ViewLeaf): void {
    const menu = getContextMenu();
    menu.innerHTML = '';

    const addItem = (label: string, action: () => void) => {
      const item = document.createElement('div');
      item.className = 'split-menu-item';
      item.textContent = label;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        hideContextMenu();
        action();
      });
      menu.appendChild(item);
    };

    const addDivider = () => {
      const hr = document.createElement('div');
      hr.className = 'split-menu-divider';
      menu.appendChild(hr);
    };

    // Clipboard actions
    addItem('Copy', () => {
      const rectText = leaf.selectionCursor.getRectText();
      // A selection of blank cells (no text) copies nothing from here.
      if (rectText !== null || leaf.terminal.getSelection()) copySelection(rectText, leaf.terminal);
    });

    addItem('Paste', () => {
      navigator.clipboard.readText().then((text) => {
        if (text) leaf.terminal.paste(text);
      }).catch(() => {});
    });

    addItem('Select All', () => {
      leaf.terminal.selectAll();
    });

    addDivider();

    // Split actions
    addItem('New H Split', () => this.requestSplit(leaf, 'horizontal'));
    addItem('New V Split', () => this.requestSplit(leaf, 'vertical'));

    // Remove view (only if not the sole leaf)
    if (this._root !== leaf || leaf.parent !== null) {
      addItem('Remove View', () => this.removeLeaf(leaf));
    }

    addDivider();

    // Mute Window Audio: a section of its own, directly above "Pane Settings" (spec 4.4).
    appendAudioSection(menu, getWindowAudio(), hideContextMenu);

    addItem('Pane Settings\u2026', () => openPaneConfig(leaf));
    if (this.onSaveTemplate) {
      const save = this.onSaveTemplate;
      addItem('Save Tab as Template\u2026', () => save(x, y));
    }
    if (this.onSavePreset) {
      const save = this.onSavePreset;
      addItem('Save Window as Preset\u2026', () => save(x, y));
    }

    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.style.display = 'block';
    dismissContextMenuOnInput();

    // Clamp to viewport
    requestAnimationFrame(() => {
      const rect = menu.getBoundingClientRect();
      if (rect.right > window.innerWidth) {
        menu.style.left = `${window.innerWidth - rect.width - MENU_MARGIN_PX}px`;
      }
      if (rect.bottom > window.innerHeight) {
        menu.style.top = `${window.innerHeight - rect.height - MENU_MARGIN_PX}px`;
      }
    });
  }

  /** Dragging `divider` resizes the two children of `node` beside it, wherever it is in `node` by then. */
  private wireDivider(node: SplitNode, divider: HTMLElement): void {
    divider.addEventListener('mousedown', (e) => {
      const dividerIdx = node.dividers.indexOf(divider);
      if (dividerIdx < 0) return;
      e.preventDefault();
      this.keepShownSizes(node);
      const startPos = node.direction === 'vertical' ? e.clientX : e.clientY;
      const startSizeLeft = node.sizes[dividerIdx];
      const startSizeRight = node.sizes[dividerIdx + 1];
      const rect = node.container.getBoundingClientRect();
      const containerSize = node.direction === 'vertical' ? rect.width : rect.height;
      let rafPending = false;

      document.body.style.cursor = node.direction === 'vertical' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';

      const onMouseMove = (ev: MouseEvent) => {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(() => {
          rafPending = false;
          const delta = node.direction === 'vertical'
            ? ev.clientX - startPos
            : ev.clientY - startPos;
          const deltaFrac = delta / containerSize;
          const totalSize = startSizeLeft + startSizeRight;
          const newLeft = Math.max(0, Math.min(totalSize, startSizeLeft + deltaFrac));
          node.sizes[dividerIdx] = newLeft;
          node.sizes[dividerIdx + 1] = totalSize - newLeft;
          this.applyLayout(node);
        });
      };

      const onMouseUp = () => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';

        // Collapse if either side is too small
        if (node.sizes[dividerIdx] < MIN_PANE_SHARE) {
          const leafToRemove = this.findFirstLeaf(node.children[dividerIdx]);
          if (leafToRemove) this.removeLeaf(leafToRemove);
        } else if (node.sizes[dividerIdx + 1] < MIN_PANE_SHARE) {
          const leafToRemove = this.findFirstLeaf(node.children[dividerIdx + 1]);
          if (leafToRemove) this.removeLeaf(leafToRemove);
        }
      };

      document.addEventListener('mousemove', onMouseMove, { signal: this.listening.signal });
      document.addEventListener('mouseup', onMouseUp, { signal: this.listening.signal });
    });
  }

  private applyLayout(node: SplitNode): void {
    const N = node.children.length;
    const totalDividerPx = (N - 1) * DIVIDER_PX;
    const perChildDividerPx = totalDividerPx / N;

    const sizes = node.shown?.length === N ? node.shown : node.sizes;
    for (let i = 0; i < N; i++) {
      const child = node.children[i];
      const pct = sizes[i] * 100;
      child.container.style.flex = `0 0 calc(${pct}% - ${perChildDividerPx}px)`;
    }
  }

  private replaceChild(parent: SplitNode, oldChild: ViewNode, newChild: ViewNode): void {
    const idx = parent.children.indexOf(oldChild);
    if (idx !== -1) {
      parent.children[idx] = newChild;
    }
  }

  findFirstLeaf(node: ViewNode): ViewLeaf | null {
    if (node.kind === 'leaf') return node;
    return this.findFirstLeaf(node.children[0]);
  }

  private disposeLeaf(leaf: ViewLeaf): void {
    invoke('close_session', { sessionId: leaf.sessionId }).catch(() => {});
    disposeLeafParts(leaf);
    this.callbacks.onLeafRemoved(leaf);
  }

  private disposeNode(node: ViewNode): void {
    if (node.kind === 'leaf') {
      this.disposeLeaf(node);
    } else {
      for (const child of node.children) {
        this.disposeNode(child);
      }
    }
  }
}

/** A divider between the children of a split, not yet wired (`wireDivider`). */
function createDivider(direction: SplitNode['direction']): HTMLElement {
  const divider = document.createElement('div');
  divider.className = `split-divider ${direction}`;
  return divider;
}

/**
 * Release everything a leaf holds in this window, without closing its session.
 * The protocol goes before the segment manager: its line feed handler removes
 * its frames through it.
 */
export function disposeLeafParts(leaf: ViewLeaf): void {
  for (const d of leaf.titleDisposables) d.dispose();
  leaf.protocol.dispose();
  leaf.disposeDprWatch();
  leaf.selectionCursor.dispose();
  leaf.miniSplit.dispose();
  leaf.input?.dispose();
  leaf.stopOutput?.();
  leaf.segmentManager.dispose();
  leaf.terminal.dispose();
  leaf.container.remove();
  forgetExited(leaf.sessionId);
}
