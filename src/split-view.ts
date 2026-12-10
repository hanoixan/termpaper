import { attachLinks, setLinkNotice } from './links';
import { invoke } from './invoke';
import { Terminal } from '@xterm/xterm';
import { attachRenderer, createTerminal, paneFontSize } from './terminal';
import type { PaneRenderer } from './pane-renderer';
import type { ITextureProvider } from './canvas/provider';
import { SerializeAddon } from '@xterm/addon-serialize';
import { SegmentManager } from './segment-manager';
import type { PaneProtocol } from './protocol/pane-protocol';
import { decodeBase64 } from './protocol/wire';
import { keyInfo } from './protocol/page-input';
import type { LineFeedHandler } from './protocol/handlers/line-feed';
import type { CanvasMode } from './canvas/attach';
import { SelectionCursor } from './selection-cursor';
import { ON_WINDOWS } from './collapse';
import { KeyModes, type KeyModesState } from './keys/modes';
import { ON_MAC, PaneKeys } from './keys/pane-keys';
import { answerXtversion } from './xtversion';
import type { TypedExtra, TypedTicket } from './protocol/page-input';
import { computeTerminalTheme, terminalColorTransform, shownBackgroundColor, getSettings, applyPaneBackgrounds, paneColour, transparentPanes } from './settings';
import { listShells, pickShell, shellCommandOf } from './shell-picker';
import { normalizeSizes, spawnCwd } from './layout';
import { focusSizes } from './focus-size';
import type { PathStep } from './focus-size';
import { restoredScrollback, SCROLLBACK_LINES } from './scrollback';
import { LastCommand } from './last-command';
import { CommandHistory } from './command-history';
import { PaneBackdrop } from './pane-backdrop';
import type { PaneBackground } from './layout';
import { StartupInput } from './startup-input';
import type { LayoutNode, PaneLayout } from './layout';
import { tabLabel } from './titles';
import { createPaneHeader, applyPaneHeaderSettings, setPaneHeaderTitle, notePaneChange, releasePaneHeader } from './pane-header';
import type { PaneHeader } from './pane-header';
import { closePaneConfigIn, focusPaneConfigIn, openPaneConfig } from './pane-config';
import { applyCursor } from './cursor-style';
import { isPaneMenuKey, wirePaneRightClick } from './pane-right-click';
import { frameNow } from './frame';
import { MiniSplit, miniSplitPageKey } from './mini-split';
import { PaneScrollBar, scrollBarLook } from './scroll-bar';
import { appendAudioSection } from './audio/menu';
import { getWindowAudio } from './audio/window-audio';
import { focusedFrameOf, releaseFrameHold } from './frame-focus';
import { forgetExited, hasExited, markExited } from './process-exit';
import { failedPaneNotice, isEnter } from './failed-pane';
import { PaneInput, sessionInput } from './input-progress';
import { describeWriteBuffer, markingParsed, paneOutput } from './output-flow';
import type { OutputPlace } from './output-flow';
import { CHECKPOINT_ASKED } from './output-flow';
import { INPUT_HOLD_MAX_MS } from './pane-resize';
import type { PaneSession, SpawnFailure } from './failed-pane';
import { spawnSession } from './session';
import type { PaneMeta } from './session';
import { copyPrimary, copySelection, copyText, pasteClipboard } from './clipboard';
import { ClipboardKeys, type ClipboardAction, type KeyPlatform } from './keys/clipboard-keys';
import { wireOsc52 } from './osc52';
import { pasteChecked, wirePasteWarning } from './paste-warning';
import { createPaneServices } from './pane-services';
import { wireRectSelection, wireTitleHandlers, wireZoom, zoomPane } from './pane-wiring';
import { FontKeys, offsetAfter } from './keys/font-keys';
import { primarySelectionHere, wirePrimarySelection } from './primary-selection';
import { arrowToDirection, PaneNavigator } from './pane-navigator';
import type { NavigationDirection } from './pane-navigator';
import { hidePaneMenu, showPaneMenu } from './pane-menu';
import type { MenuPlace } from './pane-menu';
import { nth } from './bounds';
import { edgeDirection, newPaneFirst, wireEdgePull } from './edge-split';
import type { Edge } from './edge-split';
import { holdDragCursor } from './drag-cursor';
import { errorKind, log, warnWith } from './log';
import { bindings, pageChords } from './key-bindings';
import { runAppAction } from './app-actions';
import type { ActionId } from './keys/bindings';

/** Termpaper's actions a pane's key may do that are the window's or the app's (app-actions.ts), and Pane Settings. */
const APP_ACTIONS = ['openSettings', 'openPaneSettings', 'openWindowSets', 'newTab', 'closeTab', 'nextTab', 'previousTab', 'newWindow'] as const satisfies readonly ActionId[];
/** The pane keys that move to a pane at a side, or grow the pane that way (`true`). */
const MOVES: readonly (readonly [ActionId, NavigationDirection, boolean])[] = [
  ['focusLeft', 'left', false], ['focusRight', 'right', false], ['focusUp', 'up', false], ['focusDown', 'down', false],
  ['resizeLeft', 'left', true], ['resizeRight', 'right', true], ['resizeUp', 'up', true], ['resizeDown', 'down', true],
];

/**
 * A divider's thickness in px: `.split-divider`'s flex basis in the CSS (tests/divider-width.test.ts).
 * @internal Exported for its tests.
 */
export const DIVIDER_PX = 4;
/** How much of its split Alt+Shift+Arrow moves to a pane at each press. */
const RESIZE_STEP = 0.05;
/** The least share of its split a pane keeps by keyboard; dragged smaller, it closes. */
const MIN_PANE_SHARE = 0.05;
/** Shown sizes this close to the user's are the user's (rounding in the focus sizes). */
const SIZE_EPSILON = 1e-9;
/** A pane's initial command is typed once its shell's output has been quiet this long. */
const INITIAL_COMMAND_QUIET_MS = 300;
/** Whether Ctrl+click is the right button: macOS, as its frame says, else as the engine says. */
const macClicks = (): boolean => frameNow().platform === 'macos' || (!frameNow().platform && /Mac/.test(navigator.platform));
/** Whether `text` (a selection's) shows anything: blank cells alone copy nothing. */
function visible(text: string | null | undefined): boolean {
  return !!text && /\S/.test(text);
}

/**
 * Whether `leaf` has text selected that Ctrl+C would copy: a rectangle, its terminal's selection, or one in its
 * mini split's rows, each with something in it. A selection of blank cells alone (a drag over empty screen) is
 * let go here, so Ctrl+C goes to the program as ^C, now and after.
 */
function hasSelectionIn(leaf: ViewLeaf): boolean {
  const strip = leaf.miniSplit.terminal;
  if (visible(leaf.selectionCursor.getRectText()) || visible(leaf.terminal.getSelection()) || visible(strip?.getSelection())) return true;
  if (leaf.terminal.hasSelection()) leaf.terminal.clearSelection();
  if (strip?.hasSelection()) strip.clearSelection();
  return false;
}
/** Which platform's copy and paste keys a pane takes (keys/clipboard-keys.ts): the Mac's as its clicks are. */
const keysPlatform = (): KeyPlatform => (macClicks() ? 'mac' : ON_WINDOWS ? 'windows' : 'linux');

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
  container: HTMLElement;
  parent: SplitNode | null;
  tabTitle: string | null;
  windowTitle: string | null;
  selectionCursor: SelectionCursor;
  /** Everything the pane holds in this window, released in order when it goes (`disposeLeafParts`). */
  disposables: { dispose(): void }[];
  /** The pane's renderer (terminal.ts): WebGL kept alive across lost contexts, released in hidden tabs. */
  renderer: PaneRenderer<ITextureProvider>;
  /** Re-fit rows and columns after padding or font changes. */
  fit: () => void;
  /** Ctrl+wheel and font size key zoom for this pane, in points relative to the Settings font size. */
  fontOffset: number;
  /** Its font size keys (keys/font-keys.ts): Ctrl++, Ctrl+- and Ctrl+0, Cmd's on macOS. */
  fontKeys: FontKeys;
  /** Its copy and paste keys (keys/clipboard-keys.ts): Settings > Keyboard's Copy and Paste lists, their defaults the platform's. */
  clipboardKeys: ClipboardKeys;
  /** Working directory last reported by the shell (OSC 7 or OSC 9;9), if any. */
  cwd: string | null;
  /** Serializes the buffer, with colours, for the session file. */
  serializer: SerializeAddon;
  /** The keyboard modes its program asked for (win32-input-mode, kitty, modifyOtherKeys: keys/modes.ts). */
  keyModes: KeyModes;
  /** Its keys, encoded in those modes (keys/pane-keys.ts). */
  keys: PaneKeys;
  /** True when output arrived since the scrollback was last saved. */
  outputSinceSnapshot: boolean;
  /** True when output arrived since the window's last checkpoint (tab-manager.ts `checkpointWindow`). */
  outputSinceCheckpoint: boolean;
  /** Where the pane is in its session's output (checkpoint.rs); null while that cannot be told. */
  outputPlace(): OutputPlace | null;
  /** The last command sent from the shell's prompt, saved with the pane (last-command.ts). */
  lastCommand: LastCommand;
  /** The commands typed at its prompt, the newest first, saved with the pane (command-history.ts). */
  commandHistory: CommandHistory;
  /** Its background: the window's, or its own (Pane Settings' Background: pane-backdrop.ts). */
  backdrop: PaneBackdrop;
  /** A placeholder's (its shell failed to start): the history it was restored with, saved as is. */
  keptScrollback?: string | null;
  /** A placeholder's: what failed to start, and why. */
  failed?: SpawnFailure;
  header: PaneHeader;
  /** Live strip over the bottom of the pane while it is scrolled back. */
  miniSplit: MiniSplit;
  /**
   * The mouse and focus reports its program asked for stop, in the pane's terminal and its strip's: that
   * program is gone (the shell has the keyboard again, or the pane's process exited), and reports it left
   * on would go to the shell as text with every mouse move.
   */
  stopReports(): void;
  /** The terminal's scroll bar, Termpaper's own (scroll-bar.ts). */
  scrollBar: PaneScrollBar;
  /** The pane's input: in order, a big paste in chunks, its progress shown, Esc and Ctrl+C dropping its rest. */
  input: PaneInput;
  /**
   * Take the session's output into this pane, through a channel of its own
   * (again, for a session taken back after a tear-off that did not happen).
   */
  startOutput(): void;
}

/** Where `split` puts the new pane, and how big: by default after the pane, halving it, in the default folder. */
interface SplitPlace {
  /** The new pane goes before the pane (left of it, or above), not after. */
  first?: boolean;
  /** The new pane's share of the pane's place; the pane keeps the rest (and equal pane sizes do not change it). */
  share?: number;
  /** The folder the new pane's shell starts in. */
  cwd?: string | null;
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
  /** The pane's last command, kept with it (last-command.ts). */
  lastCommand?: string | null;
  /** The pane's previous commands, kept with it (command-history.ts). */
  history?: readonly string[];
  /** The pane's own background, kept with it (pane-backdrop.ts); none, the window's. */
  background?: PaneBackground | null;
  /** When the pane last received bytes, saved with it (ms since the epoch); its start otherwise. */
  changedAt?: number;
  /** Type `lastCommand` at the shell's first prompt, without Enter (a restore). */
  typeLastCommand?: boolean;
  /** The user's Allow or Deny, carried with a pane torn off from another window: not asked again. */
  consent?: 'y' | 'n' | null;
  /** A pane torn off from another window: its buffer, written back as it was (no restored marker). */
  carriedScrollback?: string | null;
  /** The torn-off pane's size, which its buffer is parsed at before the pane takes its new size. */
  carriedSize?: { cols: number; rows: number };
  /** The torn-off pane's output that waited for its consent bar's answer (Base64): handled after its buffer. */
  carriedHeld?: string;
  /** The torn-off pane's keyboard modes, which its program (and ConPTY) asked for in its old window. */
  carriedKeys?: KeyModesState;
  /** The torn-off pane's zoom: points relative to the Settings font size. */
  carriedFontOffset?: number;
  /** A pane torn off after its process exited: it has no session; `notice` shows if its buffer did not come. */
  exited?: { code: number | null; notice: string };
  /** The pane's shell failed to start: a placeholder saying so, where Enter starts the default shell. */
  failed?: SpawnFailure;
}

/** A key keys/pane-keys.ts is sending, while the terminal it was typed in hands its bytes on. */
interface EncodedKey {
  key: KeyboardEvent | null;
  extra: TypedExtra;
  ticket: TypedTicket | null;
}

/** What a key's bytes are when its terminal hands nothing on (disableStdin): not written. */
const NOT_TYPED: TypedTicket = Object.freeze({ settled: true, write: false });

/**
 * What a new leaf writes before anything else, and whether it then starts its
 * session's output (for a session adopted from another window, the output
 * held while it moved, then live output). A placeholder or an exited pane
 * has no session to start.
 * @internal Exported for its tests.
 */
export function leafStartup(opts: Pick<LeafOptions, 'scrollback' | 'carriedScrollback' | 'carriedSize' | 'carriedHeld' | 'failed' | 'exited'>): {
  write: string[];
  startOutput: boolean;
  /** The size to parse `write` at first (a carried buffer's), then the pane fits its place. */
  size?: { cols: number; rows: number };
} {
  const write: string[] = [];
  if (opts.carriedScrollback) write.push(opts.carriedScrollback);
  else if (opts.scrollback) write.push(restoredScrollback(opts.scrollback));
  if (opts.failed) write.push(failedPaneNotice(opts.failed.shell, opts.failed.error));
  // With held output, the exit comes after it (createLeaf), as it would have there (process-exit.ts).
  else if (opts.exited && !opts.carriedScrollback && !opts.carriedHeld) write.push(opts.exited.notice);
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

/** A pane as session and preset files save it: what a restart of the app keeps of it (`captureLayout`). */
export function capturePane(leaf: Pick<ViewLeaf, 'paneId' | 'shellPath' | 'startCwd' | 'cwd' | 'initialCommand' | 'header'> & {
  lastCommand: Pick<LastCommand, 'command'>; commandHistory: Pick<CommandHistory, 'commands'>; backdrop: Pick<PaneBackdrop, 'background'>;
}): PaneLayout {
  return {
    type: 'pane', id: leaf.paneId, shell: leaf.shellPath, startCwd: leaf.startCwd, cwd: leaf.cwd, command: leaf.initialCommand,
    ...(leaf.lastCommand.command ? { lastCommand: leaf.lastCommand.command } : {}),
    // Kept only while Remember previous commands is on: off, a pane's are forgotten at its next save.
    ...(getSettings().rememberCommands && leaf.commandHistory.commands.length > 0 ? { history: [...leaf.commandHistory.commands] } : {}),
    ...(leaf.backdrop.background ? { background: leaf.backdrop.background } : {}),
    ...(leaf.header?.changedAt !== undefined ? { changedAt: leaf.header.changedAt } : {}),
  };
}

/**
 * The options a restore makes a saved pane's leaf with (`buildLayout`, `restorePane`): its id, shell's
 * settings, folder, saved buffer `scrollback`, last command and previous commands, background and change
 * time; with `runCommands`, its initial command run and its last command typed (without Enter).
 */
export function restoredLeafOptions(pane: PaneLayout, session: PaneSession, scrollback: string | null, runCommands: boolean): LeafOptions {
  return {
    paneId: pane.id, startCwd: pane.startCwd, command: pane.command, runCommand: runCommands,
    cwd: pane.cwd, scrollback, failed: session.failed,
    lastCommand: pane.lastCommand ?? null, typeLastCommand: runCommands, history: pane.history ?? [], background: pane.background ?? null,
    ...(pane.changedAt !== undefined ? { changedAt: pane.changedAt } : {}),
  };
}

/** Display name of a shell program: `C:\x\pwsh.exe` gives `pwsh`, a shells file's `wsl.exe#ubuntu` `wsl`. */
function shellDisplayName(shellPath: string | null): string {
  if (!shellPath) return 'Terminal';
  return shellCommandOf(shellPath).replace(/\\/g, '/').split('/').pop()!.replace(/\.exe$/i, '') || shellPath;
}

function paneTitle(leaf: ViewLeaf): string {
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

/**
 * Fractions that divide a split container equally among `n` children.
 * @internal Exported for its tests.
 */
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
// SplitViewTree
// ---------------------------------------------------------------------------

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
  /** Where Alt+Arrow goes: panes' terminals and items, and past the tab's edge (see PaneNavigator). */
  private navigator = new PaneNavigator<ViewLeaf>({
    neighbor: (leaf, direction) => this.findNeighbor(leaf, direction),
    focus: (leaf, item, entering) => {
      if (item === null) {
        this._focusedIframeId = null;
        this._focusedLeaf = leaf;
        leaf.terminal.focus();
        return;
      }
      if (entering) {
        this._focusedIframeId = null;
        this._focusedLeaf = leaf;
      }
      this._focusedIframeId = item;
      leaf.segmentManager.focusIframe(item);
    },
    edge: (direction) => {
      // Leaving an item: none has the keyboard now.
      if (this._focusedIframeId !== null) this._focusedIframeId = null;
      this.onEdgeNavigation?.(direction);
    },
  });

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
      const want = shown[path.indexOf(node)];
      const next = want?.some((s, k) => Math.abs(s - nth(node.sizes, k)) > SIZE_EPSILON) ? want : undefined;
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
  /** The left button pressed on a pane's bar (not its gear): a drag of the pane may start (pane-drag.ts). */
  onHeaderPress: ((leaf: ViewLeaf, e: MouseEvent) => void) | null = null;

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
        releaseFrameHold(); // the user's key moves the keyboard: no hold brings it back
        this.handleIframeNavKey(event.source as Window, data?.key, data?.shiftKey);
      }
      // A page asks which keys are Termpaper's (the pages' runtime), or pressed one of them.
      if (type === 'termpaper' && name === '_keys_please' && event.source) {
        (event.source as Window).postMessage({ type: 'termpaper', name: '_keys', data: pageChords() }, '*');
      }
      if (type === 'termpaper' && name === '_bound_key' && typeof data?.chord === 'string' && focusedFrameOf(event.source)) {
        releaseFrameHold();
        const owner = this.getAllLeaves().map((leaf) => ({ leaf, id: leaf.segmentManager.findIframeIdByWindow(event.source as Window) })).find((o) => o.id);
        if (owner) this.bindingFromPage(owner.leaf, owner.id, data.chord);
      }
    }, { signal: this.listening.signal });
  }

  createLeaf(sessionId: string, parentContainer: HTMLElement, shellPath: string | null = null, opts: LeafOptions = {}): ViewLeaf {
    if (opts.failed) markExited(sessionId);
    if (opts.exited) markExited(sessionId, opts.exited.code);
    const container = document.createElement('div');
    container.className = 'split-view-leaf';
    container.style.backgroundColor = paneColour();
    parentContainer.appendChild(container);
    const paneId = opts.paneId ?? crypto.randomUUID();
    // Its background, the window's or its own; its text drawn over it or not as that changes.
    // The pane's default background is transparent while its own background shows, or line feed content lies
    // under its text (RFC 8.4); the mini split has text only.
    let backdropShows = false;
    let underText = false;
    const backdrop = new PaneBackdrop(container, paneId, opts.background, getSettings(), () => withLeaf((leaf) => leaf.terminal.focus(), undefined), (on) => withLeaf((leaf) => {
      backdropShows = on;
      leaf.renderer.setTransparentBackground(backdropShows || underText);
      leaf.miniSplit.setTransparentBackground(on);
    }, undefined));
    backdropShows = backdrop.transparent;
    backdrop.apply(getSettings());

    /** What the pane listens with outside its own elements, until it is disposed. */
    const listening = new AbortController();
    const segmentManager = new SegmentManager(container);
    const input = new PaneInput(container, sessionInput(sessionId), () => !hasExited(sessionId));
    // Esc while a paste drains stops it, and goes no further (capture: before xterm has it).
    container.addEventListener('keydown', (e) => input.handleKey(e), true);
    /** Input to the pane's process (nothing once it has exited). */
    const send = (data: string | Uint8Array) => input.send(data);
    const header = createPaneHeader(opts.changedAt ?? Date.now());
    applyPaneHeaderSettings(header, getSettings());
    container.prepend(header.el);
    const hasBackgroundImage = backdrop.transparent;
    // The callbacks below that take the leaf run once it is made (none is called while it is being made:
    // events come later). Called before, one does nothing, as `otherwise`.
    let made = false;
    const withLeaf = <T>(fn: (leaf: ViewLeaf) => T, otherwise: T): T => (made ? fn(leaf) : otherwise);
    // The pane's keys as its program asked for them, once its input is wired (below), and the one being sent.
    let paneKeys: PaneKeys | null = null;
    let encoded: EncodedKey | null = null;
    /** Input typed in one of the pane's terminals: offered to its key page, and to the PTY (RFC 7.4). */
    const typedInput = (data: string, key: KeyboardEvent | null): void => {
      const sent = encoded;
      if (sent) sent.ticket = services.pageInput.typed(data, sent.key ? keyInfo(sent.key) : null, sent.extra);
      else services.pageInput.typed(data, key ? keyInfo(key) : null);
    };
    const { terminal, renderer, fit, holdFit } = createTerminal(
      segmentManager.getActiveContainer(),
      (e) => withLeaf((leaf) => this.handleKeyAccelerator(e, leaf), false),
      computeTerminalTheme(),
      hasBackgroundImage,
      getSettings().terminalPadding,
      { family: getSettings().fontFamily, size: paneFontSize(getSettings().fontSize, opts.carriedFontOffset ?? 0).size, weight: getSettings().textWeight, blend: getSettings().textWeightBlend },
      (e, via) => paneKeys?.handle(e, via) ?? false,
      terminalColorTransform(),
    );
    segmentManager.init(terminal);
    // Settings' Focused Cursor and Unfocused Cursor (cursor-style.ts).
    applyCursor(terminal, getSettings());
    const scrollBar = new PaneScrollBar(terminal, scrollBarLook(getSettings()));
    const serializer = new SerializeAddon();
    terminal.loadAddon(serializer);

    // The background image on the new pane.
    if (hasBackgroundImage) {
      requestAnimationFrame(() => applyPaneBackgrounds());
    }

    const services = createPaneServices({
      sessionId,
      terminal,
      container,
      segmentManager,
      writeTerminal: (data) => {
        // The pane's change time (its bar, Settings' Show Time Last Modified): any bytes received.
        notePaneChange(header);
        withLeaf((leaf) => this.callbacks.onLeafActivity(leaf, data), undefined);
        terminal.write(data);
        withLeaf((leaf) => leaf.miniSplit.write(data), undefined);
      },
      writePty: send,
      shellPath: () => withLeaf((leaf) => leaf.shellPath, shellPath),
      consent: opts.consent,
    });
    const { protocol, resizer } = services;
    renderer.setTextureProvider(services.canvas.provider);
    // Line feed content under and over the text: the cells its masks make holes and its nf hides (RFC 8.4).
    renderer.setContentLayers(segmentManager.contentLayers());
    segmentManager.onUnderChange = (on) => {
      underText = on;
      renderer.setTransparentBackground(backdropShows || underText);
    };

    // The keyboard modes its program asks for, read from its output before anything is written to the terminal:
    // win32-input-mode from ConPTY on Windows, the kitty protocol and modifyOtherKeys everywhere (ConPTY passes
    // them through). The answers to their queries, and XTVERSION's, go as xterm's own answers go.
    const reply = (data: string) => { services.pageInput.typed(data, null); };
    const keyModes = new KeyModes(terminal, { win32: ON_WINDOWS, kitty: true, reply });
    const xtversion = answerXtversion(terminal, reply);
    if (opts.carriedKeys) keyModes.restore(opts.carriedKeys);
    paneKeys = new PaneKeys({
      modes: () => keyModes,
      // Through the terminal the key was typed in, whose onData (below, and the mini split's input) hands the
      // bytes to the pane's input with these.
      typed: (data, key, extra, via) => {
        const sent: EncodedKey = { key, extra, ticket: null };
        encoded = sent;
        try {
          via(data, !!key);
        } finally {
          encoded = null;
        }
        return sent.ticket ?? NOT_TYPED;
      },
      applicationCursor: () => terminal.modes.applicationCursorKeysMode,
      isMac: ON_MAC,
      macOptionIsMeta: () => !!terminal.options.macOptionIsMeta,
      // Settings > Keyboard: a key bound to one of Termpaper's actions is its, whatever the program asked.
      termpaperKey: (e) => bindings().actionOf(e) !== null,
    });
    const keys = paneKeys;
    input.escapeKey = () => keys.escape();
    // The pane lost the keyboard: the releases of keys pressed here will land elsewhere.
    terminal.textarea?.addEventListener('blur', () => keys.releaseAll());

    // Its shell's last-command reports carry the session's token (pty.rs HISTORY_TOKEN), asked once.
    const historyToken = invoke<string | null>('session_history_token', { sessionId }).catch(() => null);
    const lastCommand = new LastCommand(terminal, opts.lastCommand ?? null, historyToken);
    // The commands typed at its prompt, while Settings' Remember previous commands is on.
    const commandHistory = new CommandHistory(terminal, opts.history ?? null, () => getSettings().rememberCommands);

    // The pane's initial command, then, for a restore, its last command without Enter, each at a prompt
    // (startup-input.ts): the last command after the initial one only at the next prompt the shell marks.
    const startInput = new StartupInput((data) => send(data), {
      initial: opts.runCommand ? opts.command ?? null : null,
      typed: opts.typeLastCommand && !opts.failed ? opts.lastCommand ?? null : null,
      quietMs: INITIAL_COMMAND_QUIET_MS,
    });
    // The shell has the keyboard again: what a program before it left on goes (keys/modes.ts), its mouse and
    // focus reports too, on either screen. A program that read the mouse and ended without turning it off
    // (killed, crashed, its ssh connection dropped: tmux, vim, htop, less --mouse) left every mouse move
    // over the pane going to the shell as `ESC [ < 35 ; x ; y M`, shown as text, until the pane was
    // restarted. The alternate screen too: such a program leaves it behind, and the prompt comes over it.
    const shellHasKeyboard = () => {
      keyModes.shellHasKeyboard();
      withLeaf((leaf) => leaf.stopReports(), undefined);
    };
    const promptMarks = terminal.parser.registerOscHandler(133, (data) => {
      startInput.mark(data.charAt(0));
      // A prompt: the shell has the keyboard, whatever a program before it left on.
      if (data.charAt(0) === 'A') shellHasKeyboard();
      return false;
    });
    // PowerShell's prompt reports its folder (OSC 9;9, pty.rs's prompt wrapper): a prompt too.
    const cwdMarks = terminal.parser.registerOscHandler(9, (data) => {
      if (data.startsWith('9;')) shellHasKeyboard();
      return false;
    });

    const processOutput = (data: Uint8Array) => {
      protocol.feed(data);
      startInput.output();
    };

    // Wire terminal input/resize. A key xterm types (its onKey comes just before its onData) goes to the pane's
    // key page first (RFC 7.4); everything typed keeps its order behind a key still offered.
    let keyTyped: { key: string; event: KeyboardEvent } | null = null;
    terminal.onKey(({ key, domEvent }) => { keyTyped = { key, event: domEvent }; });
    terminal.onData((data) => {
      const typed = keyTyped;
      keyTyped = null;
      if (opts.failed) {
        if (isEnter(data)) withLeaf((leaf) => { this.startDefaultShell(leaf).catch(warnWith('split', 'Could not start a shell:')); }, undefined);
        return;
      }
      typedInput(data, typed && typed.key === data ? typed.event : null);
    });

    terminal.onResize(() => {
      resizer.request();
      // ConPTY lays out what it echoes at the size it has: input it got before the new size would be
      // drawn for the old one, on rows xterm has already rewrapped (a command typed just after a window
      // narrowed landed a row or two off). So the pane's input waits until the size has reached ConPTY
      // (for INPUT_HOLD_MAX_MS at most: a long drag sends no size until it stops, so during one the hold
      // re-arms every INPUT_HOLD_MAX_MS and input goes in between, laid out for whatever size ConPTY has).
      if (ON_WINDOWS) input.holdUntil(resizer.settled(), INPUT_HOLD_MAX_MS);
      protocol.resized();
    });

    // The session's output, paced: acknowledged as xterm parses it (see output-flow.ts).
    const output = paneOutput(sessionId, markingParsed({
      output: (data) => processOutput(data),
      whenParsed: (fn) => protocol.afterFeed(fn),
      describe: () => `${protocol.describeHold()}; xterm ${describeWriteBuffer(terminal)}`,
      deliberateHold: () => protocol.awaitingAnswer(),
      // Answered by Rust as the session starts (conpty_hello.rs): a restored pane's is not at the top.
      cursor: () => ({ row: terminal.buffer.active.cursorY + 1, col: terminal.buffer.active.cursorX + 1 }),
      foreground: (pgid, shell) => {
        protocol.foregroundChanged(pgid);
        // Once xterm has parsed the output before it (the program's last words).
        terminal.write('', () => {
          // The shell's group back in the foreground: the program before it is gone (POSIX).
          if (keyModes.foreground(shell)) withLeaf((leaf) => leaf.stopReports(), undefined);
        });
      },
      held: () => withLeaf((leaf) => this.callbacks.onLeafHeld(leaf), undefined),
      // The window checkpoints soon (window-session.ts listens).
      checkpoint: () => window.dispatchEvent(new Event(CHECKPOINT_ASKED)),
      exit: (code) => withLeaf((leaf) => this.callbacks.onLeafExit(leaf, code), undefined),
    }, () => {
      // Its saved history changes once xterm has the output in its buffer.
      withLeaf((leaf) => { leaf.outputSinceSnapshot = true; leaf.outputSinceCheckpoint = true; }, undefined);
    }));

    const selectionCursor = new SelectionCursor(terminal, container);
    // A link refused says why in the pane's strip, as a paste not made does (links.ts).
    const linkNotice = (text: string) => withLeaf((leaf) => leaf.input.notice(text), undefined);
    setLinkNotice(terminal, linkNotice);
    const miniSplit = new MiniSplit(terminal, container, serializer, {
      // Typed in the strip while the pane is scrolled back: the same input as the pane's own (RFC 7.4).
      input: (data, key) => typedInput(data, key ?? null),
      onKey: (e) => withLeaf((leaf) => this.handleMiniSplitKey(e, leaf), false),
      encodeKey: (e, via) => paneKeys?.handle(e, via) ?? false,
      keysLeft: () => paneKeys?.releaseAll(),
      onFocus: () => {
        this._focusedIframeId = null;
        withLeaf((leaf) => { this._focusedLeaf = leaf; }, undefined);
      },
      selection: () => withLeaf((leaf) => leaf.selectionCursor.getRectText() ?? (leaf.terminal.getSelection() || null), null),
      // Over the background image as the pane's text is (main.ts sets both when it changes).
      renderer: (term) => attachRenderer(term, { transparent: backdrop.transparent }),
      links: (term) => {
        attachLinks(term);
        setLinkNotice(term, linkNotice);
      },
    });

    const leaf: ViewLeaf = {
      kind: 'leaf',
      paneId,
      sessionId,
      shellPath,
      terminal,
      segmentManager,
      protocol,
      lineFeed: services.lineFeed,
      canvas: services.canvas,
      container,
      parent: null,
      tabTitle: null,
      windowTitle: null,
      selectionCursor,
      disposables: [],
      renderer,
      fit,
      fontOffset: paneFontSize(getSettings().fontSize, opts.carriedFontOffset ?? 0).offset,
      // A font size key is offered to the pane's key page first (RFC 7.4), and done in its turn if left.
      fontKeys: new FontKeys(macClicks, (key, e) => {
        services.pageInput.typed('', keyInfo(e), { typed: '', instead: () => zoomPane(leaf, offsetAfter(leaf.fontOffset, key)) });
      }, bindings),
      // So is a copy or paste key: it copies or pastes only when no page claims it.
      clipboardKeys: new ClipboardKeys(() => {
        const platform = keysPlatform();
        // Selection cursor mode keeps the paste keys (it takes the keys); copy acts there.
        return {
          platform, hasSelection: () => hasSelectionIn(leaf),
          noPaste: leaf.selectionCursor.active,
          bindings: bindings(),
        };
      }, (action, e) => {
        // A copy takes the selection as it is at the press: the page's verdict may come after it changed.
        const act = action === 'copy' ? this.copyOfNow(leaf) : () => this.clipboardAction(leaf, action);
        services.pageInput.typed('', keyInfo(e), { typed: '', instead: act });
      }, () => {
        // The press is the pane's, a held key's repeats too: no program's page in this window may take it for
        // a request of its own (page-clipboard.ts).
        if (keysPlatform() !== 'mac') invoke('clipboard_key_taken').catch(() => {});
      }),
      cwd: opts.cwd ?? null,
      startCwd: opts.startCwd ?? null,
      initialCommand: opts.command ?? null,
      serializer,
      keyModes,
      keys,
      outputSinceSnapshot: false,
      outputSinceCheckpoint: true,
      outputPlace: () => output.place(),
      lastCommand,
      commandHistory,
      backdrop,
      ...(opts.failed ? { keptScrollback: opts.scrollback ?? null, failed: opts.failed } : {}),
      header,
      miniSplit,
      stopReports: () => {
        terminal.resetReportModes();
        // The strip parses the same output on its own, after the pane's terminal: once it has parsed what
        // came before (the program turning them on, in the output the pane's terminal has just parsed).
        const strip = miniSplit.terminal;
        strip?.write('', () => { if (miniSplit.terminal === strip) strip.resetReportModes(); });
      },
      scrollBar,
      input,
      startOutput: () => output.start(),
    };
    made = true;

    setPaneHeaderTitle(header, paneTitle(leaf));
    header.el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      requestAnimationFrame(() => terminal.focus());
      // A press on the bar may start dragging the pane (pane-drag.ts): its title is no text to select.
      if (this.onHeaderPress) {
        e.preventDefault();
        this.onHeaderPress(leaf, e);
      }
    });
    const titleHandlers = wireTitleHandlers(leaf, () => {
      setPaneHeaderTitle(header, paneTitle(leaf));
      this.callbacks.onLeafTitleChanged(leaf);
    });

    // Released in this order (disposeLeafParts): the protocol before the segment manager, whose frames
    // its line feed handler removes through it; the terminal last.
    leaf.disposables.push(
      ...services.early,
      { dispose: () => listening.abort() },
      ...titleHandlers,
      startInput,
      promptMarks,
      cwdMarks,
      keyModes,
      xtversion,
      lastCommand,
      commandHistory,
      backdrop,
      protocol,
      services.dprWatch,
      selectionCursor,
      miniSplit,
      scrollBar,
      input,
      output,
      segmentManager,
      terminal,
      { dispose: () => releasePaneHeader(header) },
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

    wireZoom(leaf);
    // The keyboard left the pane (another pane, another window): the font and clipboard keys' releases will not come here.
    container.addEventListener('focusout', () => { leaf.fontKeys.clear(); leaf.clipboardKeys.clear(); }, { signal: listening.signal });
    // A copy the engine makes in one of the pane's terminals (the Mac's Edit menu, chosen with the mouse) copies
    // as the copy keys do, through Termpaper: its rectangle selection, its own, or the mini split's.
    container.addEventListener('copy', (e) => {
      if (!this.isTerminalInput(leaf, e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.copyFrom(leaf);
    }, { capture: true, signal: listening.signal });
    // A paste of more than one line into a program that did not ask for bracketed paste asks first (paste-warning.ts).
    wirePasteWarning(container, (target) => (this.isTerminalInput(leaf, target) ? this.typingTerminal(leaf) : null), listening.signal);
    // A program sets the clipboard (OSC 52), and on Linux the primary selection; it never reads them (osc52.ts).
    leaf.disposables.unshift(wireOsc52(terminal, {
      allowed: () => getSettings().programsSetClipboard,
      clipboard: (text) => copyText(text, 'copy (OSC 52)'),
      primary: (text) => copyPrimary(text, 'copy (OSC 52)'),
      hasPrimary: primarySelectionHere,
    }));

    // Right clicks and the menu key (pane-right-click.ts): a plain right click is the terminal's; Shift+right
    // click opens the pane menu at the pointer (on macOS Ctrl+click is the right button), and the menu key
    // centred in the pane, with the keyboard in it.
    wirePaneRightClick(container, {
      openMenu: (at) => this.showPaneMenuOf(leaf, at ? { at } : { centreIn: container.getBoundingClientRect() }, !at),
      mac: macClicks,
      shiftToProgram: () => getSettings().shiftRightClickToProgram,
      signal: listening.signal,
    });
    // The pane's gear opens its Pane Settings, slid in at its right, or closes them. Its press takes no keyboard,
    // as the title bar's gear's does not: the settings take it as they open, and give it back as they close.
    header.gear.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    header.gear.addEventListener('click', () => {
      hidePaneMenu();
      if (!closePaneConfigIn(container)) this.openPaneSettings(leaf);
    });

    wireRectSelection(container, terminal, selectionCursor, listening.signal, macClicks);
    wirePrimarySelection(terminal, container, listening.signal);
    wireEdgePull(container, {
      minShare: (edge) => this.edgeMinShare(leaf, edge),
      pull: (edge, share) => { this.requestEdgeSplit(leaf, edge, share).catch(warnWith('split', 'Could not split the pane:')); },
      pageAt: (x, y) => !!leaf.canvas.router?.pageAt(x, y),
      focus: () => leaf.terminal.focus(),
      signal: listening.signal,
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
    // Before the session's output: it came after this. A pane that still has to answer asks again here.
    if (opts.carriedHeld) {
      protocol.feed(decodeBase64(opts.carriedHeld));
      // Its process exited behind the consent bar there: its scopes end, and its notice shows, after the
      // output it held, once that is answered here. An exit 0 closes the pane then (openCarriedTab).
      const exited = opts.exited;
      if (exited) {
        protocol.afterFeed(() => {
          protocol.processExited();
          if (exited.code !== 0) terminal.write(exited.notice);
        });
      }
    }
    // No fit before the carried buffer is parsed (fits come from a resize observer, never this synchronous code).
    if (startup.size) holdFit(new Promise<void>((parsed) => terminal.write('', parsed)));
    if (!startup.startOutput) return leaf;

    // The leaf is registered and its terminal wired, so its output can start now.
    // Starting earlier would drop ConPTY's startup cursor query and hang the shell.
    // Don't start it later either: the bundled ConPTY opens with ESC[6n and DA1
    // (ESC[c) and holds the shell's output until xterm answers through onData
    // (wired above), giving up after about a second. Answered here, the reply
    // goes back within ~35 ms of the first output.
    // With history written first (a restored or carried pane), only once xterm has parsed it: the start
    // sends the cursor ConPTY's question is answered with (conpty_hello.rs), and before the parse it is the
    // empty terminal's top row, where ConPTY would then paint its prompt over the history. A saved history
    // parses well within ConPTY's second.
    if (startup.write.length || opts.carriedHeld) terminal.write('', () => { if (!listening.signal.aborted) leaf.startOutput(); });
    else leaf.startOutput();

    return leaf;
  }

  /**
   * Ask which shell the new pane should run, defaulting to this pane's, then
   * split, the new pane at `place`. Escape or a click elsewhere cancels without splitting.
   */
  async requestSplit(leaf: ViewLeaf, direction: 'horizontal' | 'vertical', place: SplitPlace = {}): Promise<ViewLeaf | null> {
    if (this._pickingShell) return null;
    this._pickingShell = true;
    try {
      const shells = await listShells();
      if (shells.length === 0) return await this.split(leaf, direction, leaf.shellPath, place);
      const choice = await pickShell(leaf.container, shells, leaf.shellPath, 'New pane: terminal type');
      if (!choice) {
        leaf.terminal.focus();
        return null;
      }
      return await this.split(leaf, direction, choice.path, place);
    } finally {
      this._pickingShell = false;
    }
  }

  /**
   * A pull from `edge` of the pane, released: which shell is asked, as for a split from the menu, then
   * the new pane goes on that side (`edgeSplit`). Escape in the shell list makes nothing.
   */
  requestEdgeSplit(leaf: ViewLeaf, edge: Edge, share: number): Promise<ViewLeaf | null> {
    return this.requestSplit(leaf, edgeDirection(edge), edgePlace(leaf, edge, share));
  }

  /**
   * A new pane on `edge`'s side of the pane, `share` of the pane's place, running `shellPath` (by
   * default the pane's) in the pane's folder.
   */
  edgeSplit(leaf: ViewLeaf, edge: Edge, share: number, shellPath: string | null = leaf.shellPath): Promise<ViewLeaf> {
    return this.split(leaf, edgeDirection(edge), shellPath, edgePlace(leaf, edge, share));
  }

  /**
   * The least share of the pane a pull from `edge` gives the new pane (and leaves the pane): what a
   * divider keeps, MIN_PANE_SHARE of the split the new pane goes in. Over a half, a pane too small for
   * two that size: it shows no handle on that edge.
   */
  edgeMinShare(leaf: ViewLeaf, edge: Edge): number {
    const parent = leaf.parent;
    if (!parent || parent.direction !== edgeDirection(edge)) return MIN_PANE_SHARE;
    const sizes = parent.shown?.length === parent.children.length ? parent.shown : parent.sizes;
    const own = sizes[parent.children.indexOf(leaf)] ?? 1;
    return own > 0 ? MIN_PANE_SHARE / own : Infinity;
  }

  async split(leaf: ViewLeaf, direction: 'horizontal' | 'vertical', shellPath: string | null = leaf.shellPath, place: SplitPlace = {}): Promise<ViewLeaf> {
    const paneId = crypto.randomUUID();
    const cwd = place.cwd ?? null;
    const { sessionId: newSessionId } = await spawnSession(shellPath, { paneId, cwd });
    const share = place.share ?? 0.5;

    const parent = leaf.parent;

    // Same direction as parent → insert as sibling
    if (parent && parent.direction === direction) {
      // A pull sizes the new pane as it was seen: the sizes shown become the user's, as a divider's drag makes them.
      if (place.share !== undefined) this.keepShownSizes(parent);
      const idx = parent.children.indexOf(leaf);
      const size = nth(parent.sizes, idx);
      const newSize = size * share;

      const divider = createDivider(direction);

      // Create new leaf — insert into DOM after (or before) the existing leaf
      const newLeaf = this.createLeaf(newSessionId, parent.container, shellPath, { paneId, cwd });
      // Position in DOM: leaf.container, then divider, then newLeaf.container (or the other way round)
      if (place.first) leaf.container.before(newLeaf.container, divider);
      else leaf.container.after(divider, newLeaf.container);

      newLeaf.parent = parent;

      // Insert into arrays after (or at) idx
      const at = place.first ? idx : idx + 1;
      parent.children.splice(at, 0, newLeaf);
      parent.sizes.splice(idx, 1, ...(place.first ? [newSize, size - newSize] : [size - newSize, newSize]));
      if (getSettings().equalizePanes && place.share === undefined) parent.sizes = equalSizes(parent.children.length);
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

    // Create new leaf as second child (or first)
    const newLeaf = this.createLeaf(newSessionId, splitContainer, shellPath, { paneId, cwd });
    if (place.first) splitContainer.prepend(newLeaf.container, divider);

    // Build split node
    const splitNode: SplitNode = {
      kind: 'split',
      direction,
      children: place.first ? [newLeaf, leaf] : [leaf, newLeaf],
      sizes: place.first ? [share, 1 - share] : [1 - share, share],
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
      ? capturePane(node)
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
    this._root = this.buildNode(layout, this.rootContainer, null, sessions, scrollback, runCommands, carried);
  }

  /** A saved layout's node built in `parentEl` under `parent` (`buildLayout`, `insertLayoutAt`). */
  private buildNode(node: LayoutNode, parentEl: HTMLElement, parent: SplitNode | null, sessions: Map<string, PaneSession>, scrollback: Record<string, string>, runCommands: boolean, carried?: (paneId: string) => LeafOptions): ViewNode {
    if (node.type === 'pane') {
      const session = sessions.get(node.id)!;
      const leaf = this.createLeaf(session.sessionId, parentEl, node.shell, {
        ...restoredLeafOptions(node, session, scrollback[node.id] ?? null, runCommands),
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
      split.children.push(this.buildNode(child, container, split, sessions, scrollback, runCommands, carried));
    });
    this.applyLayout(split);
    for (const divider of split.dividers) this.wireDivider(split, divider);
    return split;
  }

  /**
   * A dropped tab's or pane's layout (`layout`, its sessions in `sessions` by pane id, `carried` adding to each
   * pane's options as `buildLayout` takes them) put in the half of pane `target` on its `edge` side: the pane
   * keeps the other half, and what came keeps its own splits, in proportion, within its half. Its pane
   * `focusPaneId` (else its first) takes the keyboard. Its leaves, in order.
   */
  insertLayoutAt(target: ViewLeaf, edge: Edge, layout: LayoutNode, sessions: Map<string, PaneSession>, carried?: (paneId: string) => LeafOptions, focusPaneId?: string | null): ViewLeaf[] {
    // Built in the page beside the pane (a terminal is opened in the page), then moved to its place.
    const holder = document.createElement('div');
    holder.className = 'split-view-holder';
    (target.container.parentElement ?? this.rootContainer).appendChild(holder);
    let node: ViewNode;
    try {
      node = this.buildNode(layout, holder, null, sessions, {}, false, carried);
      this.insertNodeAt(target, edge, node);
    } finally {
      holder.remove();
    }
    const leaves: ViewLeaf[] = [];
    this.collectLeaves(node, leaves);
    const focus = leaves.find((l) => l.paneId === focusPaneId) ?? leaves[0];
    if (focus) {
      this._focusedIframeId = null;
      this._focusedLeaf = focus;
      requestAnimationFrame(() => focus.terminal.focus());
    }
    return leaves;
  }

  /**
   * Pane `leaf` moved, as it is (its terminal and session kept), to the half of pane `target` (of this tree) on
   * its `edge` side; the gap it leaves closes, as when a pane is removed. False, and nothing moves, where
   * `target` is `leaf` itself or either is not in this tree.
   */
  moveLeaf(leaf: ViewLeaf, target: ViewLeaf, edge: Edge): boolean {
    if (leaf === target) return false;
    const leaves = this.getAllLeaves();
    if (!leaves.includes(leaf) || !leaves.includes(target)) return false;
    leaf.container.remove();
    this.closeGap(leaf, false);
    leaf.container.style.flex = '';
    this.insertNodeAt(target, edge, leaf);
    this._focusedIframeId = null;
    this._focusedLeaf = leaf;
    requestAnimationFrame(() => leaf.terminal.focus());
    return true;
  }

  /**
   * Pane `leaf` taken out of the tree, its session kept (it went to another tab or window, carried there):
   * what it held in this window is released, and the gap it leaves closes, as when a pane is removed.
   */
  takeOutLeaf(leaf: ViewLeaf): void {
    disposeLeafParts(leaf);
    this.callbacks.onLeafRemoved(leaf);
    this.closeGap(leaf, true);
  }

  /**
   * `node` (not in the tree) put in the half of `target` on its `edge` side: beside it in its split where that
   * split goes the same way (`target`'s share halved between them), else with it in a split of its own, half
   * each.
   */
  private insertNodeAt(target: ViewLeaf, edge: Edge, node: ViewNode): void {
    const direction = edgeDirection(edge);
    const first = newPaneFirst(edge);
    const parent = target.parent;
    const divider = createDivider(direction);
    if (parent && parent.direction === direction) {
      const idx = parent.children.indexOf(target);
      const size = nth(parent.sizes, idx);
      if (first) target.container.before(node.container, divider);
      else target.container.after(divider, node.container);
      node.parent = parent;
      parent.children.splice(first ? idx : idx + 1, 0, node);
      parent.sizes.splice(idx, 1, size / 2, size / 2);
      if (getSettings().equalizePanes) parent.sizes = equalSizes(parent.children.length);
      parent.shown = undefined;
      parent.dividers.splice(idx, 0, divider);
      this.applyLayout(parent);
      this.wireDivider(parent, divider);
      return;
    }
    const container = document.createElement('div');
    container.className = `split-container ${direction}`;
    target.container.replaceWith(container);
    container.append(...(first ? [node.container, divider, target.container] : [target.container, divider, node.container]));
    const split: SplitNode = {
      kind: 'split', direction, children: first ? [node, target] : [target, node], sizes: [0.5, 0.5], dividers: [divider], container, parent,
    };
    target.parent = split;
    node.parent = split;
    if (this._root === target) this._root = split;
    else if (parent) {
      this.replaceChild(parent, target, split);
      this.applyLayout(parent);
    }
    this.applyLayout(split);
    this.wireDivider(split, divider);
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
      const cwd = spawnCwd(placeholder);
      let sessionId: string;
      try {
        ({ sessionId } = await spawnSession(null, { paneId: placeholder.paneId, cwd, startCwd: placeholder.startCwd, appDefault: true }));
      } catch (e) {
        placeholder.terminal.write(failedPaneNotice(null, e instanceof Error ? e.message : String(e)));
        return;
      }
      // Closed while the shell started: it has no pane.
      if (!this.getAllLeaves().includes(placeholder)) {
        invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
        return;
      }
      const history = paneHistory(placeholder);
      this.replaceLeaf(placeholder, this.createLeaf(sessionId, placeholder.container.parentElement!, null, {
        paneId: placeholder.paneId, startCwd: placeholder.startCwd, cwd: placeholder.cwd, scrollback: history,
        // The command the restore could not type: typed at the default shell's prompt.
        lastCommand: placeholder.lastCommand.command, typeLastCommand: true, history: placeholder.commandHistory.commands,
        background: placeholder.backdrop.background,
      }));
    } finally {
      this._startingDefault.delete(placeholder);
    }
  }

  /** The panes whose shell is being switched or restarted (`restartPane`). */
  private _restarting = new Set<ViewLeaf>();

  /**
   * Start `shellPath` in the pane in place of its shell (Pane settings' Shell): in its starting folder
   * (else the folder it was last in; one the shell cannot start in gives the default), running its
   * initial command, with its history kept (`keepHistory`, a restart of its own shell) or cleared. The
   * pane's session ends; its id, settings and place stay. The new pane, or null if the shell could not
   * start (the pane keeps its own and says why) or the pane went meanwhile.
   */
  async restartPane(leaf: ViewLeaf, shellPath: string | null, keepHistory: boolean): Promise<ViewLeaf | null> {
    if (this._restarting.has(leaf)) return null;
    this._restarting.add(leaf);
    try {
      const cwd = spawnCwd(leaf);
      let sessionId: string;
      try {
        ({ sessionId } = await spawnSession(shellPath, { paneId: leaf.paneId, cwd }));
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        leaf.terminal.write(`\r\n\x1b[31mCould not start ${shellPath ?? 'the default shell'}:\x1b[0m ${why}\r\n`);
        return null;
      }
      // Closed while the shell started: it has no pane.
      if (!this.getAllLeaves().includes(leaf)) {
        invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
        return null;
      }
      const history = keepHistory ? paneHistory(leaf) : null;
      const made = this.createLeaf(sessionId, leaf.container.parentElement!, shellPath, {
        // Shown until the shell reports its folder: the pane's, not the one asked for (it may not exist).
        paneId: leaf.paneId, startCwd: leaf.startCwd, command: leaf.initialCommand, runCommand: true, cwd: leaf.cwd, scrollback: history,
        lastCommand: leaf.lastCommand.command, history: leaf.commandHistory.commands, background: leaf.backdrop.background,
      });
      // Its history (none, or the old one marked restored) is saved anew.
      made.outputSinceSnapshot = true;
      this.replaceLeaf(leaf, made);
      invoke('close_session', { sessionId: leaf.sessionId }).catch(warnWith('session', 'close_session failed:'));
      return made;
    } finally {
      this._restarting.delete(leaf);
    }
  }

  /**
   * The pane menu's Restart Pane: the pane's process ends, whatever runs in it (not asked), and its shell
   * starts again with what a restart of the app keeps of the pane, by the same path (`capturePane`, then
   * `restoredLeafOptions` as `buildLayout`): its id, place, shell, settings and background, its folder, its
   * buffer above the new prompt, its last command typed and its previous commands. The new pane, or null if
   * the shell could not start (the pane keeps its own and says why) or the pane went meanwhile.
   */
  async restorePane(leaf: ViewLeaf): Promise<ViewLeaf | null> {
    if (this._restarting.has(leaf)) return null;
    this._restarting.add(leaf);
    try {
      const saved = capturePane(leaf);
      let sessionId: string;
      try {
        // As a restore spawns it (TabManager.restoreTabs).
        ({ sessionId } = await spawnSession(saved.shell, { paneId: saved.id, cwd: spawnCwd(saved), startCwd: saved.startCwd, command: saved.command }));
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        leaf.terminal.write(`\r\n\x1b[31mCould not restart ${saved.shell ?? 'the default shell'}:\x1b[0m ${why}\r\n`);
        return null;
      }
      // Closed while the shell started: it has no pane.
      if (!this.getAllLeaves().includes(leaf)) {
        invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
        return null;
      }
      // As saved now: what the pane had until its process ends, and the commands it ran meanwhile.
      const pane = capturePane(leaf);
      let scrollback: string | null = null;
      try {
        scrollback = paneHistory(leaf);
      } catch (e) {
        log.warn('split', 'Could not serialize the pane to restart:', errorKind(e));
      }
      const made = this.createLeaf(sessionId, leaf.container.parentElement!, pane.shell, restoredLeafOptions(pane, { sessionId }, scrollback, true));
      // Its history (the old one marked restored) is saved anew.
      made.outputSinceSnapshot = true;
      const old = leaf.sessionId;
      // A placeholder (its shell failed to start) has no session to end.
      const live = leaf.keptScrollback === undefined;
      this.replaceLeaf(leaf, made);
      if (live) invoke('close_session', { sessionId: old }).catch(warnWith('session', 'close_session failed:'));
      return made;
    } finally {
      this._restarting.delete(leaf);
    }
  }

  /** `leaf` replaced by `made` (a new leaf of the same pane) in the tree, in its place, and given the keyboard. */
  private replaceLeaf(leaf: ViewLeaf, made: ViewLeaf): void {
    leaf.container.before(made.container);
    made.parent = leaf.parent;
    if (this._root === leaf) this._root = made;
    else if (leaf.parent) this.replaceChild(leaf.parent, leaf, made);
    disposeLeafParts(leaf);
    this.callbacks.onLeafRemoved(leaf);
    if (made.parent) this.applyLayout(made.parent);
    this._focusedLeaf = made;
    requestAnimationFrame(() => made.terminal.focus());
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
    this.closeGap(leaf, true);
  }

  /**
   * The place of `leaf`, gone from the page, closed in the tree: its neighbour takes its share, and a split
   * left with one child gives its place to that child. With `refocus`, the pane next to it takes the keyboard.
   */
  private closeGap(leaf: ViewLeaf, refocus: boolean): void {
    const parent = leaf.parent;
    if (!parent) {
      // Was the only leaf
      this._root = null;
      return;
    }

    const idx = parent.children.indexOf(leaf);
    const N = parent.children.length;

    // Remove divider and redistribute size
    // The neighbour that takes the leaf's size, and the divider between them.
    const into = idx < N - 1 ? idx + 1 : idx - 1; // not last child: the one to the right; else to the left
    const dividerIdx = Math.min(idx, into);
    nth(parent.dividers, dividerIdx).remove();
    parent.dividers.splice(dividerIdx, 1);
    parent.sizes[into] = nth(parent.sizes, into) + nth(parent.sizes, idx);

    parent.children.splice(idx, 1);
    parent.sizes.splice(idx, 1);
    if (getSettings().equalizePanes) parent.sizes = equalSizes(parent.children.length);

    // Determine focus target before potential collapse
    let focusNode: ViewNode;

    // Collapse if only 1 child remains
    if (parent.children.length === 1) {
      const survivor = nth(parent.children, 0);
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
      focusNode = nth(parent.children, Math.min(idx, parent.children.length - 1));
    }

    const firstLeaf = refocus ? this.findFirstLeaf(focusNode) : null;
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
   * A key in the mini split, which has the pane's keyboard while the pane is scrolled back: true when
   * it was handled here and goes no further. Everything else is typed to the shell.
   */
  private handleMiniSplitKey(event: KeyboardEvent, leaf: ViewLeaf): boolean {
    // Shift+PageUp and Shift+PageDown page the scrolled view; at the bottom the strip closes.
    const page = miniSplitPageKey(event);
    if (page !== null) {
      leaf.terminal.scrollPages(page);
      return true;
    }
    // The font size keys, the copy and paste keys (Ctrl+C copies the scrolled view's selection, or else one made
    // in the strip's own rows, as the pane does; with none it goes to the shell), the pane menu's keys, the
    // selection cursor (Alt+` and its keys) and Alt's pane keys, as in the pane.
    if (leaf.fontKeys.handle(event)) return true;
    if (leaf.clipboardKeys.handle(event)) return true;
    if (!event.altKey && !leaf.selectionCursor.active && !isPaneMenuKey(event, macClicks()) && !bindings().actionOf(event)) return false;
    return this.handleKeyAccelerator(event, leaf);
  }

  handleKeyAccelerator(event: KeyboardEvent, leaf: ViewLeaf): boolean {
    const keys = bindings();
    // The menu key, and Shift+F10 on Windows and Linux (or as bound): the pane menu, centred in the pane,
    // taking the keys. Here, ahead of the keyboard modes' encoder (keys/pane-keys.ts), so neither its press
    // nor its release reaches the program (win32-input-mode and kitty's report-all-keys would encode them).
    if (keys.matches('paneMenu', event, (e) => isPaneMenuKey(e, macClicks()))) {
      if (event.type === 'keydown' && !event.repeat) this.showPaneMenuOf(leaf, { centreIn: leaf.container.getBoundingClientRect() }, true);
      return true;
    }

    // The font size keys (keys/font-keys.ts), and the copy and paste keys (keys/clipboard-keys.ts), here for the
    // same reason: neither press nor release is the program's.
    if (leaf.fontKeys.handle(event)) return true;
    if (leaf.clipboardKeys.handle(event)) return true;

    // Termpaper's own actions bound to keys (Settings > Keyboard): Settings, Pane Settings, tabs, windows.
    const app = keys.actionOf(event, APP_ACTIONS);
    if (app) {
      if (event.type === 'keydown') {
        event.preventDefault();
        if (!event.repeat) {
          // Open only: shown already, they take the keyboard (Escape alone closes them).
          if (app === 'openPaneSettings') { if (!focusPaneConfigIn(leaf.container)) this.openPaneSettings(leaf); }
          else runAppAction(app);
        }
      }
      return true;
    }

    // Select with the keyboard (Alt+` by default): enter selection cursor mode
    if (event.type === 'keydown' && !leaf.selectionCursor.active
        && keys.matches('selectionCursor', event, (e) => e.altKey && e.key === '`' && !e.ctrlKey && !e.shiftKey)) {
      // Selection mode takes the keys from here on, their releases too: the program hears them let go now.
      leaf.keys.releaseAll();
      leaf.selectionCursor.enter();
      return true;
    }

    // Route non-Alt keys to selection cursor when active
    if (leaf.selectionCursor.active && !event.altKey) {
      if (event.type === 'keydown') {
        return leaf.selectionCursor.handleKey(event);
      }
      // Suppress keyup for nav keys to prevent PTY echo
      return true;
    }

    // Maximize or restore (Alt+F11 by default): left to bubble to the document, which does it (main.ts).
    if (keys.matches('toggleMaximized', event)) return true;

    // Handle keyup: remove arrow from held set
    if (event.type === 'keyup') {
      const dir = arrowToDirection(event.key);
      if (dir) this._heldArrows.delete(event.key);
      return false;
    }

    // Close pane (Shift+Alt+Delete by default): the pane, or its tab with its last pane.
    if (keys.matches('closePane', event)) {
      this.closePane(leaf);
      return true;
    }

    // Split right or down, as bound; by default Shift+Alt with ← and → (or ↑ and ↓) held together.
    for (const [id, direction] of [['splitRight', 'horizontal'], ['splitDown', 'vertical']] as const) {
      if (keys.changed(id) && keys.matches(id, event)) {
        if (!event.repeat) this.requestSplit(leaf, direction).catch(warnWith('split', 'Could not split the pane:'));
        return true;
      }
    }

    // A pane to a side, and growing the pane, as bound (Alt with an arrow, and Shift too, by default).
    const move = MOVES.find(([id]) => keys.matches(id, event));
    if (move) {
      const [, dir, grow] = move;
      if (grow && event.shiftKey && event.altKey && arrowToDirection(event.key) && !keys.changed('splitRight') && !keys.changed('splitDown')) {
        // The default split chords: two opposite arrows held with Shift+Alt.
        this._heldArrows.add(event.key);
        if (this._heldArrows.has('ArrowLeft') && this._heldArrows.has('ArrowRight')) {
          this._heldArrows.clear();
          this.requestSplit(leaf, 'horizontal').catch(warnWith('split', 'Could not split the pane:'));
          return true;
        }
        if (this._heldArrows.has('ArrowUp') && this._heldArrows.has('ArrowDown')) {
          this._heldArrows.clear();
          this.requestSplit(leaf, 'vertical').catch(warnWith('split', 'Could not split the pane:'));
          return true;
        }
      }
      if (grow) this.resizeInDirection(leaf, dir);
      else this.navigator.move(leaf, null, dir);
      return true;
    }
    return false;
  }

  /** A key Termpaper's bindings take from a pane's page (the pages' runtime sent it): done for `leaf`. */
  bindingFromPage(leaf: ViewLeaf, iframeId: string | null, chord: string): void {
    const keys = bindings();
    const id = keys.actionOfChord(chord);
    if (!id) return;
    const move = MOVES.find(([m]) => m === id);
    if (move) {
      if (move[2]) this.resizeInDirection(leaf, move[1]);
      else this.navigator.move(leaf, iframeId, move[1]);
    } else if (id === 'openPaneSettings') { if (!focusPaneConfigIn(leaf.container)) this.openPaneSettings(leaf); }
    else if (id === 'paneMenu') this.showPaneMenuOf(leaf, { centreIn: leaf.container.getBoundingClientRect() }, true);
    else if (id === 'closePane') this.closePane(leaf);
    else if (id === 'splitRight' || id === 'splitDown') this.requestSplit(leaf, id === 'splitRight' ? 'horizontal' : 'vertical').catch(warnWith('split', 'Could not split the pane:'));
    else if ((APP_ACTIONS as readonly ActionId[]).includes(id)) runAppAction(id);
    else if (id === 'toggleMaximized') runAppAction(id);
  }

  private handleIframeNavKey(source: Window, key: string, shiftKey?: boolean): void {
    // Find which leaf owns this iframe: every tab's tree hears the message, and only the owner's acts.
    let ownerLeaf: ViewLeaf | null = null;
    let iframeId: string | null = null;
    const leaves = this.getAllLeaves();
    for (const leaf of leaves) {
      iframeId = leaf.segmentManager.findIframeIdByWindow(source);
      if (iframeId) { ownerLeaf = leaf; break; }
    }
    if (!ownerLeaf || !iframeId) return;

    // Alt+F11 from iframe: dispatch synthetic keydown on document for fullscreen toggle
    if (key === 'F11') {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', altKey: true, bubbles: true }));
      return;
    }

    const dir = arrowToDirection(key);
    if (!dir) return;

    if (shiftKey) {
      // Alt+Shift+Arrow from iframe → resize pane
      this.resizeInDirection(ownerLeaf, dir);
      return;
    }
    this.navigator.move(ownerLeaf, iframeId, dir);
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
          return this.findEdgeLeaf(nth(parent.children, neighborIdx), axis, pickLast);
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
        const grow = nth(parent.sizes, growIdx);
        const shrink = nth(parent.sizes, shrinkIdx);
        const transfer = Math.min(RESIZE_STEP, shrink - MIN_PANE_SHARE);
        if (transfer <= 0) return false;

        parent.sizes[growIdx] = grow + transfer;
        parent.sizes[shrinkIdx] = shrink - transfer;
        this.applyLayout(parent);
        return true;
      }
      child = parent;
      parent = parent.parent;
    }

    return false;
  }

  /** A copy or paste key `leaf`'s page left (keys/clipboard-keys.ts), done. */
  private clipboardAction(leaf: ViewLeaf, action: ClipboardAction): void {
    if (action === 'copy') this.copyFrom(leaf);
    else if (action === 'paste') this.pasteInto(leaf);
    else leaf.terminal.selectAll();
  }

  /**
   * `leaf`'s selection as it is now, to copy later (when the key page has left the key): its rectangle
   * selection, else its terminal's (then cleared), else one in the mini split's rows; nothing without one.
   */
  private copyOfNow(leaf: ViewLeaf): () => void {
    const rectText = leaf.selectionCursor.getRectText();
    if (rectText !== null) return () => copyText(rectText);
    const own = leaf.terminal.getSelection();
    if (own) return () => { copyText(own); leaf.terminal.clearSelection(); };
    const strip = leaf.miniSplit.terminal;
    const stripText = strip?.getSelection();
    if (strip && stripText) return () => { copyText(stripText); strip.clearSelection(); };
    return () => {};
  }

  /**
   * Copies `leaf`'s selection: its rectangle selection, else its terminal's (then cleared), else one made in
   * the mini split's own rows. A selection of blank cells (no text) copies nothing.
   */
  private copyFrom(leaf: ViewLeaf): void {
    const rectText = leaf.selectionCursor.getRectText();
    if (rectText !== null || leaf.terminal.getSelection()) copySelection(rectText, leaf.terminal);
    else leaf.miniSplit.copySelection();
  }

  /** The terminal `leaf`'s keys type into: the mini split's while it has the keyboard, else the pane's own. */
  private typingTerminal(leaf: ViewLeaf): Terminal {
    return (leaf.miniSplit.hasFocus() ? leaf.miniSplit.terminal : null) ?? leaf.terminal;
  }

  /** Whether `target` is in one of `leaf`'s terminals (xterm's element, its helper textarea in it). */
  private isTerminalInput(leaf: ViewLeaf, target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false;
    return [leaf.terminal, leaf.miniSplit.terminal].some((t) => !!t?.element && t.element.contains(target));
  }

  /** The clipboard pasted into `leaf`, where its keys type (paste-warning.ts asks first before more than one line). */
  /** A previous command typed at `leaf`'s prompt as a paste (bracketed where its program asked): never run. */
  private typeCommand(leaf: ViewLeaf, command: string): void {
    const terminal = this.typingTerminal(leaf);
    terminal.focus();
    pasteChecked(terminal, command).catch(warnWith('split', 'Could not type a previous command:'));
  }

  private pasteInto(leaf: ViewLeaf): void {
    pasteClipboard(this.typingTerminal(leaf), (text) => leaf.input.notice(text)).catch(warnWith('clipboard', 'Could not paste:'));
  }

  private findEdgeLeaf(node: ViewNode, axis: 'vertical' | 'horizontal', pickLast: boolean): ViewLeaf {
    if (node.kind === 'leaf') return node;
    if (node.direction === axis) {
      const idx = pickLast ? node.children.length - 1 : 0;
      return this.findEdgeLeaf(nth(node.children, idx), axis, pickLast);
    }
    // Orthogonal axis — pick first child
    return this.findEdgeLeaf(nth(node.children, 0), axis, pickLast);
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /** `leaf`'s Pane Settings, slid in at its right under its bar (pane-config.ts). */
  private openPaneSettings(leaf: ViewLeaf): void {
    openPaneConfig(leaf, {
      restart: (shell, keepHistory) => this.restartPane(leaf, shell, keepHistory),
      background: () => leaf.backdrop.background,
      setBackground: (own) => leaf.backdrop.set(own, getSettings()),
    })
      .catch(warnWith('split', 'Could not open the pane settings:'));
  }

  /**
   * The pane menu of `leaf`, at `place`: a Shift+right click's point, or centred in the pane (a key); with the
   * keyboard in it when a key opened it.
   */
  private showPaneMenuOf(leaf: ViewLeaf, place: MenuPlace, keyboard = false): void {
    // Where the menu showed: the name box of a template or a preset saved from it asks there (read once an
    // item is chosen, after the menu has been placed).
    const at = showPaneMenu(place, (menu) => {
      // Clipboard actions
      menu.item('Copy', () => this.copyFrom(leaf));
      menu.item('Paste', () => this.pasteInto(leaf));
      menu.item('Select All', () => {
        leaf.terminal.selectAll();
      });

      // Its previous commands (Settings' Remember previous commands): one chosen is pasted at the prompt, never run.
      if (getSettings().rememberCommands) {
        menu.dropdown('Previous Commands', leaf.commandHistory.commands.map((command) => [command, () => this.typeCommand(leaf, command)]), 'None yet');
      }

      menu.divider();

      // Split actions
      menu.item('New H Split', () => { this.requestSplit(leaf, 'horizontal').catch(warnWith('split', 'Could not split the pane:')); });
      menu.item('New V Split', () => { this.requestSplit(leaf, 'vertical').catch(warnWith('split', 'Could not split the pane:')); });

      // Remove pane (only if not the sole leaf)
      if (this._root !== leaf || leaf.parent !== null) {
        menu.item('Remove Pane', () => this.removeLeaf(leaf));
      }
      // Its process ends and its shell starts again, as a restart of the app would start it.
      menu.item('Restart Pane', () => { this.restorePane(leaf).catch(warnWith('split', 'Could not restart the pane:')); });

      menu.divider();

      // Mute Window Audio: a section of its own, directly above "Pane Settings" (spec 4.4).
      appendAudioSection(menu.element, getWindowAudio(), hidePaneMenu);

      menu.item('Pane Settings\u2026', () => this.openPaneSettings(leaf));
      if (this.onSaveTemplate) {
        const save = this.onSaveTemplate;
        menu.item('Save Tab as Template\u2026', () => save(at.x, at.y));
      }
      if (this.onSavePreset) {
        const save = this.onSavePreset;
        menu.item('Save Window as Preset\u2026', () => save(at.x, at.y));
      }
    }, keyboard);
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
      if (startSizeLeft === undefined || startSizeRight === undefined) return;
      const rect = node.container.getBoundingClientRect();
      const containerSize = node.direction === 'vertical' ? rect.width : rect.height;
      let rafPending = false;

      const releaseCursor = holdDragCursor(node.direction === 'vertical' ? 'col-resize' : 'row-resize');
      /** The drag's listeners, until the mouse is released or the tab ends. */
      const drag = new AbortController();
      const end = () => {
        drag.abort();
        releaseCursor();
      };
      // The tab ends mid-drag: the page gets its cursor and text selection back.
      this.listening.signal.addEventListener('abort', end, { signal: drag.signal });

      /** A pane beside the divider went mid-drag: its sizes are no longer the drag's to set. */
      const moved = () => node.dividers[dividerIdx] !== divider;

      const onMouseMove = (ev: MouseEvent) => {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(() => {
          rafPending = false;
          if (moved()) {
            end();
            return;
          }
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
        end();
        if (moved()) return;

        // Collapse if either side is too small
        const small = (i: number) => (node.sizes[i] ?? 1) < MIN_PANE_SHARE ? node.children[i] : undefined;
        const side = small(dividerIdx) ?? small(dividerIdx + 1);
        const leafToRemove = side && this.findFirstLeaf(side);
        if (leafToRemove) this.removeLeaf(leafToRemove);
      };

      document.addEventListener('mousemove', onMouseMove, { signal: drag.signal });
      document.addEventListener('mouseup', onMouseUp, { signal: drag.signal });
    });
  }

  private applyLayout(node: SplitNode): void {
    const N = node.children.length;
    const totalDividerPx = (N - 1) * DIVIDER_PX;
    const perChildDividerPx = totalDividerPx / N;

    const sizes = node.shown?.length === N ? node.shown : node.sizes.length === N ? node.sizes : equalSizes(N);
    for (const [i, child] of node.children.entries()) {
      const pct = nth(sizes, i) * 100;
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
    const first = node.children[0];
    return first ? this.findFirstLeaf(first) : null;
  }

  private disposeLeaf(leaf: ViewLeaf): void {
    invoke('close_session', { sessionId: leaf.sessionId }).catch(warnWith('session', 'close_session failed:'));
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

/** Where a pull from `edge` of `leaf` puts the new pane: on that side, `share` of the pane's place, in the pane's folder. */
function edgePlace(leaf: ViewLeaf, edge: Edge, share: number): SplitPlace {
  return { first: newPaneFirst(edge), share, cwd: leaf.cwd ?? leaf.startCwd };
}

/** A divider between the children of a split, not yet wired (`wireDivider`). */
function createDivider(direction: SplitNode['direction']): HTMLElement {
  const divider = document.createElement('div');
  divider.className = `split-divider ${direction}`;
  return divider;
}

/**
 * Release everything a leaf holds in this window (its disposables, in order), without closing its session.
 * @internal Exported for its tests.
 */
export function disposeLeafParts(leaf: ViewLeaf): void {
  for (const d of leaf.disposables) d.dispose();
  leaf.container.remove();
  forgetExited(leaf.sessionId);
}
