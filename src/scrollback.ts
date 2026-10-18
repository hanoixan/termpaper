/** Saved pane history: how much is kept, and how it is written back. */

/** Rows of serialized history kept per pane. */
export const SCROLLBACK_LINES = 5000;

/**
 * Restored history followed by a dim marker, with the cursor left on the line
 * below it, where the new shell starts: ConPTY asks for the cursor position
 * and starts there. The inbox ConPTY (conhost, the fallback when the bundled
 * one is missing) also repaints its screen from the cursor down, which
 * scrolls the history above it into the scrollback intact; anything written
 * above the cursor would be erased. The bundled ConPTY does not repaint.
 */
export function restoredScrollback(serialized: string): string {
  return serialized + '\x1b[0m\r\n\x1b[2m── restored ──\x1b[0m\r\n';
}
