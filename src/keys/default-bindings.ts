/**
 * Termpaper's default key bindings for a pane's program: keys Termpaper sends as another key, whatever keyboard
 * mode the program asked for (pane-keys.ts asks here before it encodes a key). One for now:
 *
 * | Key | Sent as | Why |
 * |---|---|---|
 * | Ctrl+Enter | Ctrl+J (LF) | a new line in Claude Code (its `chat:newline`), as Shift+Enter and Alt+Enter are, in every mode: under the kitty protocol it would be `CSI 13;5u`, Claude Code's send-now |
 *
 * Kept apart from the encoders so a user's own bindings can replace these defaults.
 */
import type { KeyLike } from './win32-input';

/** What a bound key does: `newline`, Ctrl+J (LF), sent as the pane's mode types Ctrl+J. */
export type KeyAction = 'newline';

/** The default binding a key press has, if any (Ctrl+Enter, the main key or the keypad's, with no other modifier). */
export function defaultBinding(e: Pick<KeyLike, 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>): KeyAction | null {
  if (e.key === 'Enter' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) return 'newline';
  return null;
}
