/**
 * A pane's leaf made (`buildLeaf`): its terminal, renderer and session output, the Termpaper protocol's
 * services, its keys, bar, mini split, scroll bar and background, and every listener it needs, in the
 * order the session's startup requires. The tree it goes in (split-view.ts) is reached through
 * `LeafHost`.
 */
import { attachLinks, setLinkNotice } from './links';
import { invoke } from './invoke';
import { attachRenderer, createTerminal, paneFontSize } from './terminal';
import { SerializeAddon } from '@xterm/addon-serialize';
import { SegmentManager } from './segment-manager';
import { decodeBase64 } from './protocol/wire';
import { keyInfo } from './protocol/page-input';
import { SelectionCursor } from './selection-cursor';
import { ON_WINDOWS } from './collapse';
import { KeyModes } from './keys/modes';
import { ON_MAC, PaneKeys } from './keys/pane-keys';
import { answerXtversion } from './xtversion';
import type { TypedExtra, TypedTicket } from './protocol/page-input';
import { reapplySettings, computeTerminalTheme, terminalColorTransform, getSettings, applyPaneBackgrounds, paneColor } from './settings';
import { LastCommand } from './last-command';
import { BarTitle } from './bar-title';
import { CommandHistory } from './command-history';
import { CommandBlocks } from './command-blocks';
import { CommandBlockView } from './command-block-view';
import { RecipeRunner } from './recipes/runner';
import { refreshRecipeNames } from './recipes/pane-recipes';
import { paneHints } from './hints/hint-actions';
import { sshPaneStarted } from './ssh/ssh-pane';
import { newPaneTheme, trackPane } from './themes/pane-themes';
import { isExperimentalEnabled } from './experimental';
import { PaneBackdrop } from './pane-backdrop';
import { StartupInput } from './startup-input';
import { createPaneHeader, applyPaneHeaderSettings, setPaneHeaderTitle, notePaneChange, releasePaneHeader } from './pane-header';
import { closePaneConfigIn } from './pane-config';
import { applyCursor } from './cursor-style';
import { wirePaneRightClick } from './pane-right-click';
import { MiniSplit } from './mini-split';
import { PaneScrollBar, scrollBarLook, TEXT_GUTTER_PX } from './scroll-bar';
import { cellMetrics } from './cell-metrics';
import type { Dims } from './screen-rule';
import type { ScreenRule } from './terminal-screen';
import { hasExited, markExited } from './process-exit';
import { isEnter } from './failed-pane';
import { PaneInput, sessionInput } from './input-progress';
import { describeWriteBuffer, markingParsed, paneOutput } from './output-flow';
import { CHECKPOINT_ASKED } from './output-flow';
import { INPUT_HOLD_MAX_MS } from './pane-resize';
import { copyPrimary, copyText } from './clipboard';
import { ClipboardKeys } from './keys/clipboard-keys';
import { wireOsc52 } from './osc52';
import { wirePasteWarning } from './paste-warning';
import { createPaneServices } from './pane-services';
import { wireRectSelection, wireTitleHandlers, wireZoom, zoomPane } from './pane-wiring';
import { FontKeys, offsetAfter } from './keys/font-keys';
import { primarySelectionHere, wirePrimarySelection } from './primary-selection';
import { hidePaneMenu } from './pane-menu';
import type { MenuPlace } from './pane-menu';
import { wireEdgePull } from './edge-split';
import type { Edge } from './edge-split';
import { warnWith } from './log';
import { ScrollbackStore } from './scrollback-store';
import { storeRows } from './scrollback';
import { bindings } from './key-bindings';
import { clipboardAction, copyFrom, copyOfNow, hasSelectionIn, isTerminalInput, keysPlatform, macClicks, typingTerminal } from './split-view-keys';
import { barTitle, leafStartup, type LeafOptions, type SplitViewCallbacks, type ViewLeaf } from './split-view-types';

/** A pane's initial command is typed once its shell's output has been quiet this long. */
const INITIAL_COMMAND_QUIET_MS = 300;

/** A key keys/pane-keys.ts is sending, while the terminal it was typed in hands its bytes on. */
interface EncodedKey {
  key: KeyboardEvent | null;
  extra: TypedExtra;
  ticket: TypedTicket | null;
}

/** What a key's bytes are when its terminal hands nothing on (disableStdin): not written. */
const NOT_TYPED: TypedTicket = Object.freeze({ settled: true, write: false });

/** What a new leaf needs of the tree it goes in (split-view.ts). */
export interface LeafHost {
  readonly callbacks: SplitViewCallbacks;
  /** The left button pressed on a pane's bar (not its gear), read at the press. */
  readonly onHeaderPress: ((leaf: ViewLeaf, e: MouseEvent) => void) | null;
  setFocusedLeaf(leaf: ViewLeaf): void;
  setFocusedIframe(id: string | null): void;
  handleKeyAccelerator(event: KeyboardEvent, leaf: ViewLeaf): boolean;
  handleMiniSplitKey(event: KeyboardEvent, leaf: ViewLeaf): boolean;
  startDefaultShell(placeholder: ViewLeaf): Promise<void>;
  showPaneMenuOf(leaf: ViewLeaf, place: MenuPlace, keyboard?: boolean): void;
  openPaneSettings(leaf: ViewLeaf): void;
  edgeMinShare(leaf: ViewLeaf, edge: Edge): number;
  requestEdgeSplit(leaf: ViewLeaf, edge: Edge, share: number): Promise<ViewLeaf | null>;
  /** The made leaf taken into the tree: its root if it has none, and focused. */
  adopt(leaf: ViewLeaf): void;
  /** How the pane's screen follows its box (Maximize Focused Pane: screen-rule.ts). */
  screenRule(leaf: ViewLeaf): ScreenRule;
  /** A pane's font zoomed: Maximize Focused Pane lays the window out again, its minimum changed. */
  paneZoomed(): void;
}

/**
 * A pane's least size in px with Maximize Focused Pane on (maximize-layout.ts): `minPx` (Settings' Minimum
 * Unfocused Pane Size) of text across and down, with its text's padding, the scroll bar's gutter and its bar,
 * and never narrower than its bar's gear.
 */
export function minPanePx(leaf: Pick<ViewLeaf, 'terminal' | 'container'>, minPx: number): { w: number; h: number } {
  const extra = overhead(leaf);
  return { w: Math.ceil(Math.max(minPx + extra.w, extra.barControls)), h: Math.ceil(minPx + extra.h) };
}

/**
 * What a pane's box has besides its text: its text's padding and the scroll bar's gutter across, its bar and
 * padding down (a bar shown only on hover too: it needs the room when shown), and its bar's gear with the
 * bar's padding (`barControls`).
 */
function overhead(leaf: Pick<ViewLeaf, 'terminal' | 'container'>): { w: number; h: number; barControls: number } {
  const text = leaf.terminal.element;
  const style = text ? getComputedStyle(text) : null;
  const pad = (side: 'Left' | 'Right' | 'Top' | 'Bottom') => parseFloat(style?.[`padding${side}`] ?? '') || 0;
  const bar = leaf.container.querySelector<HTMLElement>(':scope > .pane-header');
  const barStyle = bar ? getComputedStyle(bar) : null;
  const barPad = (parseFloat(barStyle?.paddingLeft ?? '') || 0) + (parseFloat(barStyle?.paddingRight ?? '') || 0);
  const gear = bar?.querySelector<HTMLElement>('.pane-header-gear')?.offsetWidth ?? 0;
  return {
    w: pad('Left') + pad('Right') + TEXT_GUTTER_PX,
    h: pad('Top') + pad('Bottom') + (bar?.offsetHeight ?? 0),
    barControls: bar ? gear + barPad : 0,
  };
}

/** The screen a box `w` x `h` px fits for this pane (its cells, padding, gutter and bar), or null before its cells are measured. */
export function dimsForBox(leaf: Pick<ViewLeaf, 'terminal' | 'container'>, w: number, h: number): Dims | null {
  const cell = cellMetrics(leaf.terminal);
  if (!cell) return null;
  const extra = overhead(leaf);
  return { cols: Math.max(1, Math.floor((w - extra.w) / cell.width)), rows: Math.max(1, Math.floor((h - extra.h) / cell.height)) };
}

/** A new pane's leaf in `parentContainer`, its session `sessionId` running `shellPath`, started as `opts` says. */
export function buildLeaf(host: LeafHost, sessionId: string, parentContainer: HTMLElement, shellPath: string | null = null, opts: LeafOptions = {}): ViewLeaf {
  if (opts.failed) markExited(sessionId);
  if (opts.exited) markExited(sessionId, opts.exited.code);
  const container = document.createElement('div');
  container.className = 'split-view-leaf';
  container.style.backgroundColor = paneColor();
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
    (e) => withLeaf((leaf) => host.handleKeyAccelerator(e, leaf), false),
    computeTerminalTheme(),
    hasBackgroundImage,
    getSettings().terminalPadding,
    { family: getSettings().fontFamily, size: paneFontSize(getSettings().fontSize, opts.carriedFontOffset ?? 0).size },
    (e, via) => paneKeys?.handle(e, via) ?? false,
    terminalColorTransform(),
    // Fitted until the leaf is made; then as its tree says (Maximize Focused Pane keeps an unfocused pane's screen).
    () => withLeaf((leaf) => host.screenRule(leaf), { fitting: true }),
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
      withLeaf((leaf) => host.callbacks.onLeafActivity(leaf, data), undefined);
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
  // What its bar says: the running command, or its program's title (bar-title.ts); its own reader of the marks.
  const barTitleOf = new BarTitle(terminal, () => lastCommand.command, () => withLeaf((leaf) => setPaneHeaderTitle(header, barTitle(leaf)), undefined));
  // Each command as a block (experimental: command-blocks.ts): absent while its flag is off.
  const commandBlocks = isExperimentalEnabled('commandBlocks')
    ? new CommandBlockView(terminal, new CommandBlocks(terminal, () => withLeaf((leaf) => leaf.cwd, null)))
    : undefined;
  if (commandBlocks) commandBlocks.notice = (text) => withLeaf((leaf) => leaf.input.notice(text), undefined);
  // Recipes run at its prompt (experimental: recipes/runner.ts): absent while the flag is off.
  const recipes = isExperimentalEnabled('recipes') ? new RecipeRunner(terminal, (data) => send(data)) : undefined;
  if (recipes) refreshRecipeNames().catch(warnWith('recipes', 'Could not list the recipes:'));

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
      if (isEnter(data)) withLeaf((leaf) => { host.startDefaultShell(leaf).catch(warnWith('split', 'Could not start a shell:')); }, undefined);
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
    held: () => withLeaf((leaf) => host.callbacks.onLeafHeld(leaf), undefined),
    // The window checkpoints soon (window-session.ts listens).
    checkpoint: () => window.dispatchEvent(new Event(CHECKPOINT_ASKED)),
    exit: (code) => withLeaf((leaf) => host.callbacks.onLeafExit(leaf, code), undefined),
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
    onKey: (e) => withLeaf((leaf) => host.handleMiniSplitKey(e, leaf), false),
    encodeKey: (e, via) => paneKeys?.handle(e, via) ?? false,
    keysLeft: () => paneKeys?.releaseAll(),
    onFocus: () => {
      host.setFocusedIframe(null);
      withLeaf((leaf) => { host.setFocusedLeaf(leaf); }, undefined);
    },
    selection: () => withLeaf((leaf) => leaf.selectionCursor.getRectText() ?? (leaf.terminal.getSelection() || null), null),
    // Over the background image as the pane's text is (window/settings.ts sets both when it changes).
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
      const act = action === 'copy' ? copyOfNow(leaf) : () => clipboardAction(leaf, action);
      services.pageInput.typed('', keyInfo(e), { typed: '', instead: act });
    }, () => {
      // The press is the pane's, a held key's repeats too: no program's page in this window may take it for
      // a request of its own (page-clipboard.ts).
      if (keysPlatform() !== 'mac') invoke('clipboard_key_taken').catch(warnWith('split', 'clipboard_key_taken failed:'));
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
    barTitle: barTitleOf,
    ...(commandBlocks ? { commandBlocks } : {}),
    ...(recipes ? { recipes } : {}),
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

  setPaneHeaderTitle(header, barTitle(leaf));
  header.el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    requestAnimationFrame(() => terminal.focus());
    // A press on the bar may start dragging the pane (pane-drag.ts): its title is no text to select.
    if (host.onHeaderPress) {
      e.preventDefault();
      host.onHeaderPress(leaf, e);
    }
  });
  const titleHandlers = wireTitleHandlers(leaf, () => {
    setPaneHeaderTitle(header, barTitle(leaf));
    host.callbacks.onLeafTitleChanged(leaf);
  });

  // Themes (experimental: themes/): its own, saved with it, else the window's.
  let themeTracking: { dispose(): void } | null = null;
  if (isExperimentalEnabled('themes')) {
    leaf.theme = newPaneTheme(opts.theme);
    themeTracking = trackPane(leaf);
    // Drawn with it once the pane is in its window's list (window/settings.ts).
    if (leaf.theme) queueMicrotask(reapplySettings);
  }

  // Hints (experimental: hints/): absent while the flag is off.
  if (isExperimentalEnabled('hints')) leaf.hints = paneHints(leaf);
  // SSH hosts (experimental: ssh/ssh-pane.ts): a host not yet asked about asks about its prompt marks.
  if (isExperimentalEnabled('sshHosts')) sshPaneStarted(leaf);

  // Its older scrollback on disk (scrollback-store.ts): a pane that had a life before (restored, carried, or
  // restarted with its history) finds its file again. Kept when its parts are released (the window closing,
  // the pane carried away); deleted when the pane closes (split-view.ts disposeLeaf).
  const scrollbackStore = new ScrollbackStore(terminal, paneId, storeRows(getSettings().scrollbackLines), !!opts.paneId);
  leaf.scrollbackStore = scrollbackStore;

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
    barTitleOf,
    ...(commandBlocks ? [commandBlocks, commandBlocks.blocks] : []),
    ...(recipes ? [recipes] : []),
    ...(leaf.hints ? [leaf.hints] : []),
    ...(themeTracking ? [themeTracking] : []),
    backdrop,
    protocol,
    services.dprWatch,
    selectionCursor,
    miniSplit,
    scrollBar,
    input,
    output,
    segmentManager,
    scrollbackStore,
    terminal,
    { dispose: () => releasePaneHeader(header) },
  );

  terminal.onBell(() => host.callbacks.onLeafBell(leaf));

  // The pane takes the tree's focus with its terminal's keyboard.
  const textarea = terminal.textarea;
  if (textarea) {
    textarea.addEventListener('focus', () => {
      host.setFocusedIframe(null);
      host.setFocusedLeaf(leaf);
    });
  }

  // A click into a content page focuses its iframe, not the textarea: the pane is still the focused one.
  segmentManager.onIframeFocused = (iframeId) => {
    host.setFocusedLeaf(leaf);
    host.setFocusedIframe(iframeId);
  };

  leaf.zoomed = () => host.paneZoomed();
  wireZoom(leaf);
  // The keyboard left the pane (another pane, another window): the font and clipboard keys' releases will not come here.
  container.addEventListener('focusout', () => { leaf.fontKeys.clear(); leaf.clipboardKeys.clear(); }, { signal: listening.signal });
  // A copy the engine makes in one of the pane's terminals (the Mac's Edit menu, chosen with the mouse) copies
  // as the copy keys do, through Termpaper: its rectangle selection, its own, or the mini split's.
  container.addEventListener('copy', (e) => {
    if (!isTerminalInput(leaf, e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    copyFrom(leaf);
  }, { capture: true, signal: listening.signal });
  // A paste of more than one line into a program that did not ask for bracketed paste asks first (paste-warning.ts).
  wirePasteWarning(container, (target) => (isTerminalInput(leaf, target) ? typingTerminal(leaf) : null), listening.signal);
  // A program sets the clipboard (OSC 52), and on Linux the primary selection; it never reads them (osc52.ts).
  leaf.disposables.unshift(wireOsc52(terminal, {
    allowed: () => getSettings().programsSetClipboard,
    clipboard: (text) => copyText(text, 'copy (OSC 52)'),
    primary: (text) => copyPrimary(text, 'copy (OSC 52)'),
    hasPrimary: primarySelectionHere,
  }));

  // Right clicks and the menu key (pane-right-click.ts): a plain right click is the terminal's; Shift+right
  // click opens the pane menu at the pointer (on macOS Ctrl+click is the right button), and the menu key
  // centered in the pane, with the keyboard in it.
  wirePaneRightClick(container, {
    openMenu: (at) => host.showPaneMenuOf(leaf, at ? { at } : { centerIn: container.getBoundingClientRect() }, !at),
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
    if (!closePaneConfigIn(container)) host.openPaneSettings(leaf);
  });

  wireRectSelection(container, terminal, selectionCursor, listening.signal, macClicks);
  wirePrimarySelection(terminal, container, listening.signal);
  wireEdgePull(container, {
    minShare: (edge) => host.edgeMinShare(leaf, edge),
    pull: (edge, share) => { host.requestEdgeSplit(leaf, edge, share).catch(warnWith('split', 'Could not split the pane:')); },
    pageAt: (x, y) => !!leaf.canvas.router?.pageAt(x, y),
    focus: () => leaf.terminal.focus(),
    signal: listening.signal,
  });

  // In the tree (its root if it has none), focused, and told to the tab.
  host.adopt(leaf);

  const startup = leafStartup(opts);
  if (startup.size) {
    // A torn-off pane: its buffer is parsed at the size its pseudo console has, then the pane fits
    // its new place, so both reflow alike, as for a live resize.
    terminal.resize(startup.size.cols, startup.size.rows);
  }
  // The pane's first size goes at once: the shell starts at 80x24 until then.
  resizer.now();

  // A restored history brings its blocks back (command-blocks.ts), taken only while it is parsed.
  if (commandBlocks && startup.write.length) commandBlocks.blocks.restoring = true;
  for (const data of startup.write) terminal.write(data);
  if (commandBlocks && startup.write.length) terminal.write('', () => { commandBlocks.blocks.restoring = false; });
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
