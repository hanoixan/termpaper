/** Saved pane history: how much is kept, and how it is written back. */

/** Rows of scrollback a pane keeps in memory; older ones go to its scrollback store on disk (scrollback-store.ts). */
export const MEMORY_ROWS = 10_000;

/** Rows from the store put back above the memory's top while the user scrolls up into them, at most. */
export const PUT_BACK_ROWS = 20_000;

/**
 * The scrollback setting (`scrollbackLines`) as a number of rows: null for unlimited.
 * @internal Exported for its tests.
 */
export function scrollbackLimit(setting: string): number | null {
  const n = Number(setting);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** The rows of scrollback xterm keeps in memory for the setting: all of a small limit, else MEMORY_ROWS. */
export function memoryRows(setting: string): number {
  const limit = scrollbackLimit(setting);
  return limit === null ? MEMORY_ROWS : Math.min(limit, MEMORY_ROWS);
}

/** The rows the store keeps for the setting: null for no limit, 0 for none (all fit in memory). */
export function storeRows(setting: string): number | null {
  const limit = scrollbackLimit(setting);
  return limit === null ? null : Math.max(0, limit - MEMORY_ROWS);
}

/**
 * Rows of scrollback a pane's history saves (and a tear-off carries): its memory's, without the rows put
 * back from its store (on disk already), and two short of the memory's size, so the restored history and
 * its marker fit in a new pane's memory without trimming.
 */
export function savedRows(terminal: { rows: number; prependedScrollback?: number; options?: { scrollback?: number }; buffer: { normal: { length: number } } }): number {
  const kept = terminal.buffer.normal.length - terminal.rows - (terminal.prependedScrollback ?? 0);
  const memory = terminal.options?.scrollback ?? MEMORY_ROWS;
  return Math.max(0, Math.min(kept, memory - 2));
}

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
