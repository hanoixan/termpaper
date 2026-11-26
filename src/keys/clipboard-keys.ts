/**
 * The copy and paste keys, the same in a pane and in Termpaper's own text fields (context-menu.ts):
 * - Windows and Linux: Ctrl+Shift+C and Ctrl+Insert copy; Ctrl+Shift+V and Shift+Insert paste. Ctrl+C copies
 *   when something is selected, and is the program's (^C) otherwise. Ctrl+V pastes where the setting says so
 *   (`ctrlVPastes`: on Windows by default), and is the program's (^V) otherwise.
 * - macOS: Cmd+C copies, Cmd+V pastes, Cmd+A selects all. Ctrl+C and Ctrl+V are always the program's.
 *
 * In a pane they are handled ahead of the keyboard modes' encoder (keys/pane-keys.ts), as the font size keys
 * and the pane menu's keys are (split-view.ts handleKeyAccelerator): under win32-input-mode, kitty or
 * modifyOtherKeys a key taken here reaches the program neither pressed nor released (`ClipboardKeys`), though
 * the pane's key page is offered it first (reference/designs/focus-model.md): the key acts only when no page
 * claims it.
 */
import type { Bindings } from './bindings';
import type { KeyLike } from './win32-input';

/** What a copy or paste key does. */
export type ClipboardAction = 'copy' | 'paste' | 'selectAll';

/** Which platform's keys: the Mac's (Cmd), or Windows' and Linux's (Ctrl, Insert). */
export type KeyPlatform = 'mac' | 'windows' | 'linux';

/** This page's platform, as the engine tells it. */
export function keyPlatform(): KeyPlatform {
  if (typeof navigator === 'undefined') return 'linux';
  if (/Mac/.test(navigator.platform)) return 'mac';
  return /Windows/.test(navigator.userAgent) ? 'windows' : 'linux';
}

/** Ctrl+V's default where the setting is not set: it pastes on Windows, and is the program's on Linux (^V). */
export function ctrlVPastesByDefault(platform: KeyPlatform): boolean {
  return platform === 'windows';
}

/** Whether Ctrl+V pastes: Settings' `ctrlVPastes`, or where it is not set the platform's default. */
export function ctrlVPastesSetting(setting: boolean | undefined, platform: KeyPlatform): boolean {
  return setting ?? ctrlVPastesByDefault(platform);
}

/** What decides a key: the platform, the Ctrl+V setting, and whether anything is selected (Ctrl+C's copy). */
export interface ClipboardKeyState {
  platform: KeyPlatform;
  ctrlVPastes: boolean;
  /** Whether text is selected: asked only for Ctrl+C, the one key it decides (a function, so other keys cost nothing). */
  hasSelection: boolean | (() => boolean);
  /** No paste key acts (a pane's selection cursor mode, which takes the keys): they go on as any key. */
  noPaste?: boolean;
  /** Settings > Keyboard's bindings (bindings.ts): Copy's and Paste's keys, where the user changed them. */
  bindings?: Pick<Bindings, 'matches'>;
}

/**
 * The letter a key types, a to z: its `key`, or on a layout whose letters are not Latin (Russian, Greek) the
 * Latin letter of its place (`code`), as other terminals take Ctrl+C there. Else null.
 */
function letterOf(e: Pick<KeyLike, 'key' | 'code'>): string | null {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  if ([...e.key].length === 1 && /^[^\x00-\x7f]$/u.test(e.key)) {
    const m = /^Key([A-Z])$/.exec(e.code);
    if (m) return m[1]!.toLowerCase();
  }
  return null;
}

/**
 * The copy or paste key `e` is, given `state`, or null (the key is not one, and goes on as any key).
 * @internal Exported for its tests.
 */
export function clipboardKeyOf(e: Pick<KeyLike, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, state: ClipboardKeyState): ClipboardAction | null {
  const action = boundAction(e, state);
  return action === 'paste' && state.noPaste ? null : action;
}

/** The action under the bindings: Copy's and Paste's keys as bound, else as they always were (keyAction). */
function boundAction(e: Pick<KeyLike, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, state: ClipboardKeyState): ClipboardAction | null {
  const b = state.bindings;
  if (!b) return keyAction(e, state);
  const builtin = keyAction(e, state);
  if (b.matches('copy', e, () => builtin === 'copy')) return 'copy';
  if (b.matches('paste', e, () => builtin === 'paste')) return 'paste';
  return builtin === 'selectAll' ? 'selectAll' : null;
}

function keyAction(e: Pick<KeyLike, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, state: ClipboardKeyState): ClipboardAction | null {
  if (e.altKey) return null;
  const letter = letterOf(e);
  if (state.platform === 'mac') {
    if (!e.metaKey || e.ctrlKey || e.shiftKey) return null;
    return letter === 'c' ? 'copy' : letter === 'v' ? 'paste' : letter === 'a' ? 'selectAll' : null;
  }
  if (e.metaKey) return null;
  if (e.key === 'Insert') {
    if (e.ctrlKey && !e.shiftKey) return 'copy';
    if (e.shiftKey && !e.ctrlKey) return 'paste';
    return null;
  }
  if (!e.ctrlKey) return null;
  if (e.shiftKey) return letter === 'c' ? 'copy' : letter === 'v' ? 'paste' : null;
  if (letter === 'c' && (typeof state.hasSelection === 'function' ? state.hasSelection() : state.hasSelection)) return 'copy';
  if (letter === 'v' && state.ctrlVPastes) return 'paste';
  return null;
}

/**
 * One pane's copy and paste keys: which presses were taken, so that their releases are too (a release whose
 * press went to the program is left to go there as well). A release may never come (macOS sends none for a
 * key let go while Cmd is down; none reaches a pane that lost the keyboard), so a fresh press of the key starts
 * over, and the pane forgets them all when it loses the keyboard (`clear`). A press held down acts once: its
 * repeats are taken and do nothing (a paste or its question each time would be too many).
 */
export class ClipboardKeys {
  private readonly held = new Set<string>();

  /**
   * `act` hears each press taken (not its repeats); `taken`, every keydown taken, repeats included (the press is
   * the pane's: page-clipboard.ts lets no page take it).
   */
  constructor(
    private readonly state: () => ClipboardKeyState,
    private readonly act: (action: ClipboardAction, e: KeyboardEvent) => void,
    private readonly taken: () => void = () => {},
  ) {}

  /** A keydown or keyup in the pane: true when it is a copy or paste key's, taken here (its default prevented). */
  handle(e: KeyboardEvent): boolean {
    if (e.type === 'keyup') {
      if (!this.held.delete(e.code)) return false;
      e.preventDefault();
      return true;
    }
    if (e.type !== 'keydown') return false;
    if (e.repeat && this.held.has(e.code)) {
      e.preventDefault();
      this.taken();
      return true;
    }
    // A new press: an earlier one's release is not coming.
    this.held.delete(e.code);
    const action = clipboardKeyOf(e, this.state());
    if (!action) return false;
    e.preventDefault();
    this.held.add(e.code);
    this.taken();
    this.act(action, e);
    return true;
  }

  /** The pane lost the keyboard: the releases of the presses taken go elsewhere, or nowhere. */
  clear(): void {
    this.held.clear();
  }
}
