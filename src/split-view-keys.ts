/**
 * A pane's own keys and its clipboard: the accelerators a pane takes ahead of its program (the pane
 * menu, font size, copy and paste, Termpaper's bound actions, the selection cursor, splitting, moving
 * between panes and growing one), the same keys from the mini split and from a pane's page, and the
 * copy and paste they and the pane menu do.
 */
import type { Terminal } from '@xterm/xterm';
import { runAppAction } from './app-actions';
import { copySelection, copyText, pasteClipboard } from './clipboard';
import { ON_WINDOWS } from './collapse';
import { frameNow } from './frame';
import { bindings } from './key-bindings';
import type { ActionId } from './keys/bindings';
import type { ClipboardAction, KeyPlatform } from './keys/clipboard-keys';
import { warnWith } from './log';
import { miniSplitPageKey } from './mini-split';
import { focusPaneConfigIn } from './pane-config';
import type { MenuPlace } from './pane-menu';
import { arrowToDirection, type NavigationDirection } from './pane-navigator';
import { isPaneMenuKey } from './pane-right-click';
import { pasteChecked } from './paste-warning';
import type { ViewLeaf } from './split-view-types';
import { FindBar } from './find-bar';
import type { CommandBlockView } from './command-block-view';

/** Termpaper's actions a pane's key may do that are the window's or the app's (app-actions.ts), and Pane Settings. */
const APP_ACTIONS = ['openSettings', 'openPaneSettings', 'openWindowSets', 'newTab', 'closeTab', 'nextTab', 'previousTab', 'newWindow'] as const satisfies readonly ActionId[];
/** The pane keys that move to a pane at a side, or grow the pane that way (`true`). */
const MOVES: readonly (readonly [ActionId, NavigationDirection, boolean])[] = [
  ['focusLeft', 'left', false], ['focusRight', 'right', false], ['focusUp', 'up', false], ['focusDown', 'down', false],
  ['resizeLeft', 'left', true], ['resizeRight', 'right', true], ['resizeUp', 'up', true], ['resizeDown', 'down', true],
];

/** Whether Ctrl+click is the right button: macOS, as its frame says, else as the engine says. */
export const macClicks = (): boolean => frameNow().platform === 'macos' || (!frameNow().platform && /Mac/.test(navigator.platform));
/** Which platform's copy and paste keys a pane takes (keys/clipboard-keys.ts): the Mac's as its clicks are. */
export const keysPlatform = (): KeyPlatform => (macClicks() ? 'mac' : ON_WINDOWS ? 'windows' : 'linux');

/** What a pane's keys do in the tree (split-view.ts). */
export interface PaneKeyHost {
  showPaneMenuOf(leaf: ViewLeaf, place: MenuPlace, keyboard?: boolean): void;
  openPaneSettings(leaf: ViewLeaf): void;
  closePane(leaf: ViewLeaf): void;
  requestSplit(leaf: ViewLeaf, direction: 'horizontal' | 'vertical'): Promise<unknown>;
  resizeInDirection(leaf: ViewLeaf, direction: NavigationDirection): boolean;
  /** The keyboard to the pane or item beside `leaf` (or its item `iframeId`) toward `direction`. */
  move(leaf: ViewLeaf, iframeId: string | null, direction: NavigationDirection): void;
  /** The arrows held with Shift+Alt (the default split chords). */
  readonly heldArrows: Set<string>;
}

/**
 * A key in the mini split, which has the pane's keyboard while the pane is scrolled back: true when
 * it was handled here and goes no further. Everything else is typed to the shell.
 */
export function handleMiniSplitKey(host: PaneKeyHost, event: KeyboardEvent, leaf: ViewLeaf): boolean {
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
  if (!event.altKey && !leaf.selectionCursor.active && !leaf.hints?.active && !isPaneMenuKey(event, macClicks()) && !bindings().actionOf(event)) return false;
  return handleKeyAccelerator(host, event, leaf);
}

/** Command blocks' actions (experimental `commandBlocks`). */
const BLOCK_ACTIONS = ['previousBlock', 'nextBlock', 'copyBlockOutput', 'copyBlockCommand', 'foldBlock'] as const satisfies readonly ActionId[];

/** Does a command block action: jump, copy the target block's output or command, or fold it. */
export function runBlockAction(view: CommandBlockView, action: (typeof BLOCK_ACTIONS)[number]): void {
  if (action === 'previousBlock') { view.jump(-1); return; }
  if (action === 'nextBlock') { view.jump(1); return; }
  const block = view.target();
  if (!block) return;
  if (action === 'foldBlock') view.toggleFold(block);
  else {
    const text = action === 'copyBlockOutput' ? view.blocks.outputText(block) : block.command;
    if (text) copyText(text, 'copy a command block');
  }
}

/** A key in a pane's terminal: true when it was one of the pane's own and goes no further (not to its program). */
export function handleKeyAccelerator(host: PaneKeyHost, event: KeyboardEvent, leaf: ViewLeaf): boolean {
  const keys = bindings();
  // The menu key, and Shift+F10 on Windows and Linux (or as bound): the pane menu, centered in the pane,
  // taking the keys. Here, ahead of the keyboard modes' encoder (keys/pane-keys.ts), so neither its press
  // nor its release reaches the program (win32-input-mode and kitty's report-all-keys would encode them).
  if (keys.matches('paneMenu', event, (e) => isPaneMenuKey(e, macClicks()))) {
    if (event.type === 'keydown' && !event.repeat) host.showPaneMenuOf(leaf, { centerIn: leaf.container.getBoundingClientRect() }, true);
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
        if (app === 'openPaneSettings') { if (!focusPaneConfigIn(leaf.container)) host.openPaneSettings(leaf); }
        else runAppAction(app);
      }
    }
    return true;
  }

  // Command blocks' keys (experimental: command-block-view.ts): only while the pane has them.
  const blocks = leaf.commandBlocks;
  const blockAction = blocks ? keys.actionOf(event, BLOCK_ACTIONS) : null;
  if (blocks && blockAction) {
    if (event.type === 'keydown') {
      event.preventDefault();
      runBlockAction(blocks, blockAction as (typeof BLOCK_ACTIONS)[number]);
    }
    return true;
  }

  // Find in the pane (find-bar.ts): its bar takes the keyboard; a one-row selection is what it finds.
  if (keys.matches('find', event)) {
    if (event.type === 'keydown') {
      event.preventDefault();
      if (!event.repeat) {
        leaf.keys.releaseAll();
        openFind(leaf);
      }
    }
    return true;
  }

  // Shift+Home and Shift+End (or as bound): the scrollback's top, its rows on disk put back first, and the
  // bottom. On the alternate screen (a full-screen program's, with no scrollback) the program has them.
  const edge = keys.matches('scrollTop', event) ? 'top' : keys.matches('scrollBottom', event) ? 'bottom' : null;
  if (edge && leaf.terminal.buffer.active.type === 'normal') {
    if (event.type === 'keydown') {
      event.preventDefault();
      scrollToEdge(leaf, edge).catch(warnWith('scrollback', 'Could not read the scrollback store:'));
    }
    return true;
  }

  // Hints (experimental: hints/): their key labels what is shown; while shown, they take the keys.
  const hints = leaf.hints;
  if (hints?.active) return hints.handleKey(event);
  if (hints && keys.matches('hints', event)) {
    if (event.type === 'keydown') {
      event.preventDefault();
      if (!event.repeat) {
        leaf.keys.releaseAll();
        if (!hints.enter()) leaf.input.notice('Nothing to label here.');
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

  // Maximize or restore (Alt+F11 by default): left to bubble to the document, which does it (window/actions.ts).
  if (keys.matches('toggleMaximized', event)) return true;

  // Handle keyup: remove arrow from held set
  if (event.type === 'keyup') {
    const dir = arrowToDirection(event.key);
    if (dir) host.heldArrows.delete(event.key);
    return false;
  }

  // Close pane (Shift+Alt+Delete by default): the pane, or its tab with its last pane.
  if (keys.matches('closePane', event)) {
    host.closePane(leaf);
    return true;
  }

  // Split right or down, as bound; by default Shift+Alt with ← and → (or ↑ and ↓) held together.
  for (const [id, direction] of [['splitRight', 'horizontal'], ['splitDown', 'vertical']] as const) {
    if (keys.changed(id) && keys.matches(id, event)) {
      if (!event.repeat) host.requestSplit(leaf, direction).catch(warnWith('split', 'Could not split the pane:'));
      return true;
    }
  }

  // A pane to a side, and growing the pane, as bound (Alt with an arrow, and Shift too, by default).
  const move = MOVES.find(([id]) => keys.matches(id, event));
  if (move) {
    const [, dir, grow] = move;
    if (grow && event.shiftKey && event.altKey && arrowToDirection(event.key) && !keys.changed('splitRight') && !keys.changed('splitDown')) {
      // The default split chords: two opposite arrows held with Shift+Alt.
      const held = host.heldArrows;
      held.add(event.key);
      if (held.has('ArrowLeft') && held.has('ArrowRight')) {
        held.clear();
        host.requestSplit(leaf, 'horizontal').catch(warnWith('split', 'Could not split the pane:'));
        return true;
      }
      if (held.has('ArrowUp') && held.has('ArrowDown')) {
        held.clear();
        host.requestSplit(leaf, 'vertical').catch(warnWith('split', 'Could not split the pane:'));
        return true;
      }
    }
    if (grow) host.resizeInDirection(leaf, dir);
    else host.move(leaf, null, dir);
    return true;
  }
  return false;
}

/** A key Termpaper's bindings take from a pane's page (the pages' runtime sent it): done for `leaf`. */
export function bindingFromPage(host: PaneKeyHost, leaf: ViewLeaf, iframeId: string | null, chord: string): void {
  const keys = bindings();
  const id = keys.actionOfChord(chord);
  if (!id) return;
  const move = MOVES.find(([m]) => m === id);
  if (move) {
    if (move[2]) host.resizeInDirection(leaf, move[1]);
    else host.move(leaf, iframeId, move[1]);
  } else if (id === 'openPaneSettings') { if (!focusPaneConfigIn(leaf.container)) host.openPaneSettings(leaf); }
  else if (id === 'paneMenu') host.showPaneMenuOf(leaf, { centerIn: leaf.container.getBoundingClientRect() }, true);
  else if (id === 'closePane') host.closePane(leaf);
  else if (id === 'splitRight' || id === 'splitDown') host.requestSplit(leaf, id === 'splitRight' ? 'horizontal' : 'vertical').catch(warnWith('split', 'Could not split the pane:'));
  else if ((APP_ACTIONS as readonly ActionId[]).includes(id)) runAppAction(id);
  else if (id === 'toggleMaximized') runAppAction(id);
}

// ---------------------------------------------------------------------------
// The pane's clipboard
// ---------------------------------------------------------------------------

/** Whether `text` (a selection's) shows anything: blank cells alone copy nothing. */
function visible(text: string | null | undefined): boolean {
  return !!text && /\S/.test(text);
}

/**
 * Whether `leaf` has text selected that Ctrl+C would copy: a rectangle, its terminal's selection, or one in its
 * mini split's rows, each with something in it. A selection of blank cells alone (a drag over empty screen) is
 * let go here, so Ctrl+C goes to the program as ^C, now and after.
 */
export function hasSelectionIn(leaf: ViewLeaf): boolean {
  const strip = leaf.miniSplit.terminal;
  if (visible(leaf.selectionCursor.getRectText()) || visible(leaf.terminal.getSelection()) || visible(strip?.getSelection())) return true;
  if (leaf.terminal.hasSelection()) leaf.terminal.clearSelection();
  if (strip?.hasSelection()) strip.clearSelection();
  return false;
}

/** A copy or paste key `leaf`'s page left (keys/clipboard-keys.ts), done. */
export function clipboardAction(leaf: ViewLeaf, action: ClipboardAction): void {
  if (action === 'copy') copyFrom(leaf);
  else if (action === 'paste') pasteInto(leaf);
  else leaf.terminal.selectAll();
}

/**
 * `leaf`'s selection as it is now, to copy later (when the key page has left the key): its rectangle
 * selection, else its terminal's (then cleared), else one in the mini split's rows; nothing without one.
 */
export function copyOfNow(leaf: ViewLeaf): () => void {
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
export function copyFrom(leaf: ViewLeaf): void {
  const rectText = leaf.selectionCursor.getRectText();
  if (rectText !== null || leaf.terminal.getSelection()) copySelection(rectText, leaf.terminal);
  else leaf.miniSplit.copySelection();
}

/** The terminal `leaf`'s keys type into: the mini split's while it has the keyboard, else the pane's own. */
export function typingTerminal(leaf: ViewLeaf): Terminal {
  return (leaf.miniSplit.hasFocus() ? leaf.miniSplit.terminal : null) ?? leaf.terminal;
}

/** Whether `target` is in one of `leaf`'s terminals (xterm's element, its helper textarea in it). */
export function isTerminalInput(leaf: ViewLeaf, target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  return [leaf.terminal, leaf.miniSplit.terminal].some((t) => !!t?.element && t.element.contains(target));
}

/** A previous command typed at `leaf`'s prompt as a paste (bracketed where its program asked): never run. */
export function typeCommand(leaf: ViewLeaf, command: string): void {
  const terminal = typingTerminal(leaf);
  terminal.focus();
  pasteChecked(terminal, command).catch(warnWith('split', 'Could not type a previous command:'));
}

/** The clipboard pasted into `leaf`, where its keys type (paste-warning.ts asks first before more than one line). */
export function pasteInto(leaf: ViewLeaf): void {
  pasteClipboard(typingTerminal(leaf), (text) => leaf.input.notice(text)).catch(warnWith('clipboard', 'Could not paste:'));
}

/**
 * `leaf`'s view at the scrollback's top, every row its store on disk can put back put back first (as far as
 * the scroll view reaches, scrollback-store.ts PUT_BACK_ROWS), or at the bottom.
 */
function scrollToEdge(leaf: ViewLeaf, edge: 'top' | 'bottom'): Promise<void> {
  const terminal = leaf.terminal;
  if (edge === 'bottom') {
    terminal.scrollToBottom();
    return Promise.resolve();
  }
  terminal.scrollToTop();
  const store = leaf.scrollbackStore;
  if (!store) return Promise.resolve();
  return store.putBackAll().then(() => terminal.scrollToTop());
}

/** The pane's find bar, made the first time, opened with its one-row selection as the text to find. */
export function openFind(leaf: ViewLeaf): void {
  if (!leaf.findBar) {
    const host = leaf.terminal.element?.parentElement ?? leaf.container;
    const bar = new FindBar(host, leaf.terminal, () => leaf.scrollbackStore);
    leaf.findBar = bar;
    leaf.disposables.push(bar);
  }
  const selected = leaf.terminal.getSelection();
  leaf.findBar.open(selected && !selected.includes('\n') ? selected : undefined);
}
