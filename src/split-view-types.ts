/**
 * The split view's data: a tab's panes as a tree of leaves (`ViewLeaf`, one pane each) and splits
 * (`SplitNode`), how a new leaf starts (`LeafOptions`, `leafStartup`), what a pane saves
 * (`capturePane`, `paneHistory`), and the release of what a leaf holds in this window.
 */
import { Terminal } from '@xterm/xterm';
import type { PaneRenderer } from './pane-renderer';
import type { ITextureProvider } from './canvas/provider';
import { SerializeAddon } from '@xterm/addon-serialize';
import { SegmentManager } from './segment-manager';
import type { PaneProtocol } from './protocol/pane-protocol';
import type { LineFeedHandler } from './protocol/handlers/line-feed';
import type { CanvasMode } from './canvas/attach';
import { SelectionCursor } from './selection-cursor';
import { KeyModes, type KeyModesState } from './keys/modes';
import { PaneKeys } from './keys/pane-keys';
import { getSettings } from './settings';
import { shellCommandOf } from './shell-picker';
import { MEMORY_ROWS, restoredScrollback, savedRows } from './scrollback';
import type { ScrollbackStore } from './scrollback-store';
import type { FindBar } from './find-bar';
import { LastCommand } from './last-command';
import { CommandHistory } from './command-history';
import type { BarTitle } from './bar-title';
import type { CommandBlockView } from './command-block-view';
import type { RecipeRunner } from './recipes/runner';
import type { HintMode } from './hints/hint-mode';
import { serializedFirstRow } from './command-blocks';
import { PaneBackdrop } from './pane-backdrop';
import type { PaneBackground } from './layout';
import type { PaneLayout } from './layout';
import { tabLabel } from './titles';
import type { PaneHeader } from './pane-header';
import { MiniSplit } from './mini-split';
import { PaneScrollBar } from './scroll-bar';
import { forgetExited } from './process-exit';
import { failedPaneNotice } from './failed-pane';
import { PaneInput } from './input-progress';
import type { OutputPlace } from './output-flow';
import type { PaneSession, SpawnFailure } from './failed-pane';
import type { PaneMeta } from './session';
import { ClipboardKeys } from './keys/clipboard-keys';
import { FontKeys } from './keys/font-keys';

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

export interface ViewLeaf extends PaneMeta {
  kind: 'leaf';
  /** Stable pane id, kept across restarts and given to the shell as TERMPAPER_PANE_ID. */
  paneId: string;
  sessionId: string;
  terminal: Terminal;
  /** Its older scrollback on disk (scrollback-store.ts). */
  scrollbackStore?: ScrollbackStore;
  /** Find in the pane (find-bar.ts), made the first time it is opened. */
  findBar?: FindBar;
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
  /** After a zoom: its tree lays the window out again (Maximize Focused Pane's minimums follow the font). */
  zoomed?: () => void;
  /** Its font size keys (keys/font-keys.ts): Ctrl++, Ctrl+- and Ctrl+0, Cmd's on macOS. */
  fontKeys: FontKeys;
  /** Its copy and paste keys (keys/clipboard-keys.ts): Settings > Keyboard's Copy and Paste lists, their defaults the platform's. */
  clipboardKeys: ClipboardKeys;
  /** Working directory last reported by the shell (OSC 7 or OSC 9;9), if any. */
  cwd: string | null;
  /** Serializes the buffer, with colors, for the session file. */
  serializer: SerializeAddon;
  /** The keyboard modes its program asked for (win32-input-mode, kitty, modifyOtherKeys: keys/modes.ts). */
  keyModes: KeyModes;
  /** Its keys, encoded in those modes (keys/pane-keys.ts). */
  keys: PaneKeys;
  /** True when output arrived since the scrollback was last saved. */
  outputSinceSnapshot: boolean;
  /** True when output arrived since the window's last checkpoint (tab-persistence.ts `checkpointWindow`). */
  outputSinceCheckpoint: boolean;
  /** Where the pane is in its session's output (checkpoint.rs); null while that cannot be told. */
  outputPlace(): OutputPlace | null;
  /** The last command sent from the shell's prompt, saved with the pane (last-command.ts). */
  lastCommand: LastCommand;
  /** The commands typed at its prompt, the newest first, saved with the pane (command-history.ts). */
  commandHistory: CommandHistory;
  /** What its bar says, where its shell marks its commands (bar-title.ts). */
  barTitle: Pick<BarTitle, 'text'>;
  /** Its commands as blocks (experimental `commandBlocks`, command-block-view.ts); absent while the flag is off. */
  commandBlocks?: CommandBlockView;
  /** Runs recipes at its prompt (experimental `recipes`, recipes/runner.ts); absent while the flag is off. */
  recipes?: RecipeRunner;
  /** Labels what is shown, to act on by key (experimental `hints`, hints/hint-mode.ts); absent while the flag is off. */
  hints?: HintMode;
  /** The pane's own theme's name (experimental `themes`, themes/pane-themes.ts): null, the window's look. */
  theme?: string | null;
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
export interface SplitPlace {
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
  /** The pane's own theme, kept with it (themes/pane-themes.ts). */
  theme?: string | null;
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
 * A pane's history as saved: its buffer, with colors; for a placeholder,
 * the history it was restored with, without the notice of what failed (its
 * shell is retried at each start, and the notices would pile up).
 */
export function paneHistory(leaf: Pick<ViewLeaf, 'keptScrollback'> & { serializer: Pick<SerializeAddon, 'serialize'> } & Parameters<typeof blocksTrailer>[0]): string | null {
  if (leaf.keptScrollback !== undefined) return leaf.keptScrollback;
  const text = leaf.serializer.serialize({ scrollback: historyRows(leaf.terminal), excludeModes: true, excludeAltBuffer: true });
  return text + blocksTrailer(leaf);
}

/** The scrollback rows a pane's saved history keeps (scrollback.ts savedRows); MEMORY_ROWS with no buffer to read. */
function historyRows(terminal: Parameters<typeof savedRows>[0] | { rows: number; buffer?: undefined } | undefined): number {
  return terminal?.buffer ? savedRows(terminal as Parameters<typeof savedRows>[0]) : MEMORY_ROWS;
}

/** A pane's command blocks to save after its serialized history (command-blocks.ts), or ''. */
export function blocksTrailer(leaf: { commandBlocks?: CommandBlockView; terminal?: { rows: number; prependedScrollback?: number; options?: { scrollback?: number }; buffer?: { normal: { length: number } } } }): string {
  const terminal = leaf.terminal;
  if (!leaf.commandBlocks || !terminal?.buffer) return '';
  return leaf.commandBlocks.blocks.savedTrailer(serializedFirstRow({ rows: terminal.rows, buffer: terminal.buffer }, historyRows(terminal)));
}

/** A pane as session and preset files save it: what a restart of the app keeps of it (`captureLayout`). */
export function capturePane(leaf: Pick<ViewLeaf, 'paneId' | 'shellPath' | 'startCwd' | 'cwd' | 'initialCommand' | 'header' | 'theme'> & {
  lastCommand: Pick<LastCommand, 'command'>; commandHistory: Pick<CommandHistory, 'commands'>; backdrop: Pick<PaneBackdrop, 'background'>;
}): PaneLayout {
  return {
    type: 'pane', id: leaf.paneId, shell: leaf.shellPath, startCwd: leaf.startCwd, cwd: leaf.cwd, command: leaf.initialCommand,
    ...(leaf.lastCommand.command ? { lastCommand: leaf.lastCommand.command } : {}),
    // Kept only while Remember previous commands is on: off, a pane's are forgotten at its next save.
    ...(getSettings().rememberCommands && leaf.commandHistory.commands.length > 0 ? { history: [...leaf.commandHistory.commands] } : {}),
    ...(leaf.backdrop.background ? { background: leaf.backdrop.background } : {}),
    ...(leaf.header?.changedAt !== undefined ? { changedAt: leaf.header.changedAt } : {}),
    ...(leaf.theme ? { theme: leaf.theme } : {}),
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
    ...(pane.theme ? { theme: pane.theme } : {}),
  };
}

/** Display name of a shell program: `C:\x\pwsh.exe` gives `pwsh`, a shells file's `wsl.exe#ubuntu` `wsl`. */
function shellDisplayName(shellPath: string | null): string {
  if (!shellPath) return 'Terminal';
  return shellCommandOf(shellPath).replace(/\\/g, '/').split('/').pop()!.replace(/\.exe$/i, '') || shellPath;
}

/** The pane's bar: its running command or its program's title (bar-title.ts), else its `paneTitle`. */
export function barTitle(leaf: ViewLeaf): string {
  return leaf.barTitle.text ?? paneTitle(leaf);
}

/** The pane's title as its tab has it: its tab title, else what its shell and folder say (titles.ts). */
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

/**
 * Release everything a leaf holds in this window (its disposables, in order), without closing its session.
 * @internal Exported for its tests.
 */
export function disposeLeafParts(leaf: ViewLeaf): void {
  for (const d of leaf.disposables) d.dispose();
  leaf.container.remove();
  forgetExited(leaf.sessionId);
}
