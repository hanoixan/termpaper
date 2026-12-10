/**
 * The font size keys: Ctrl++ and Ctrl+- make the focused pane's font a point bigger or smaller, as one
 * Ctrl+wheel step does, and Ctrl+0 puts it back to the Settings size. On macOS Cmd takes Ctrl's place
 * (Cmd+=, Cmd+-, Cmd+0), as in Mac terminals, so the Ctrl keys stay the program's.
 *
 * Handled ahead of the keyboard modes' encoder (pane-keys.ts), as the pane menu's keys are (split-view-keys.ts
 * handleKeyAccelerator): under win32-input-mode, kitty or modifyOtherKeys a key such as Ctrl+= would
 * otherwise go to the program. A key taken here goes to the program neither pressed nor released
 * (`FontKeys`), though the pane's key page is offered it first (reference/designs/focus-model.md).
 */
import type { KeyLike } from './win32-input';
import type { Bindings } from './bindings';

/** What a font size key does: a point bigger, a point smaller, or the Settings size again. */
type FontKey = 'bigger' | 'smaller' | 'reset';

/**
 * The font size key `e` is, or null. Ctrl (Cmd on macOS, `mac`) with no other modifier but Shift: + or =
 * (with or without Shift, the number pad's + too) makes it bigger; - (the number pad's too, never Shift's _,
 * Ctrl+_ being the program's, nor a - on the digit row, AZERTY's 6 whose Ctrl+6 is Ctrl+^) makes it smaller;
 * 0 (the top row's, by its key on a layout where it takes Shift, or the number pad's) resets it.
 * @internal Exported for its tests.
 */
export function fontKeyOf(e: Pick<KeyLike, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, mac: boolean): FontKey | null {
  if (e.altKey) return null;
  if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return null;
  if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') return 'bigger';
  // Not a - on the digit row (AZERTY's 6 key): its Ctrl+6 types Ctrl+^, which stays the program's.
  if ((e.key === '-' && !e.code.startsWith('Digit')) || e.code === 'NumpadSubtract') return 'smaller';
  if (e.key === '0' || e.code === 'Numpad0' || (e.code === 'Digit0' && !e.shiftKey)) return 'reset';
  return null;
}

/**
 * The font size key `e` is under `bindings`: each as bound, or as it always was (fontKeyOf) while unchanged.
 * @internal Exported for its tests.
 */
export function fontKeyBound(e: Pick<KeyLike, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, mac: boolean, bindings: Pick<Bindings, 'matches'>): FontKey | null {
  const builtin = fontKeyOf(e, mac);
  if (bindings.matches('fontBigger', e, () => builtin === 'bigger')) return 'bigger';
  if (bindings.matches('fontSmaller', e, () => builtin === 'smaller')) return 'smaller';
  if (bindings.matches('fontReset', e, () => builtin === 'reset')) return 'reset';
  return null;
}

/** A pane's font offset (points relative to the Settings size) after `key`, before the limits (paneFontSize). */
export function offsetAfter(offset: number, key: FontKey): number {
  return key === 'reset' ? 0 : offset + (key === 'bigger' ? 1 : -1);
}

/**
 * One pane's font size keys: which presses were taken, so that their releases are too (a release whose press
 * went to the program is left to go there as well). A release may never come: macOS sends none for a key let
 * go while Cmd is down, and none reaches the pane once it has lost the keyboard. So a fresh press of the key
 * starts over, and the pane forgets them all when it loses the keyboard (`clear`).
 */
export class FontKeys {
  private readonly held = new Set<string>();

  /**
   * `act` hears each press taken, repeats included. `bindings`: Settings > Keyboard's (bindings.ts), the font
   * keys as the user bound them; without, as they always were.
   */
  constructor(
    private readonly mac: () => boolean,
    private readonly act: (key: FontKey, e: KeyboardEvent) => void,
    private readonly bindings?: () => Pick<Bindings, 'matches'>,
  ) {}

  /**
   * A keydown or keyup in the pane: true when it is a font size key's, taken here (its default prevented: the
   * engine's own zoom).
   */
  handle(e: KeyboardEvent): boolean {
    if (e.type === 'keyup') {
      if (!this.held.delete(e.code)) return false;
      e.preventDefault();
      return true;
    }
    if (e.type !== 'keydown') return false;
    // A new press: an earlier one's release is not coming.
    if (!e.repeat) this.held.delete(e.code);
    const key = this.bindings ? fontKeyBound(e, this.mac(), this.bindings()) : fontKeyOf(e, this.mac());
    if (!key) {
      if (!this.held.has(e.code)) return false;
      // A repeat of a taken press, Ctrl let go first: still ours, as its release will be.
      e.preventDefault();
      return true;
    }
    e.preventDefault();
    this.held.add(e.code);
    this.act(key, e);
    return true;
  }

  /** The pane lost the keyboard: the releases of the presses taken go elsewhere, or nowhere. */
  clear(): void {
    this.held.clear();
  }
}
