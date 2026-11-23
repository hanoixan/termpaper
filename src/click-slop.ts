/**
 * One rule for a click against a drag, for both a link's Ctrl+click (links.ts) and a rectangle selection's
 * Ctrl+drag (pane-wiring.ts): a press released within `CLICK_SLOP` CSS pixels of where it began is a click (a
 * link opens, and no rectangle is left), past it a drag (a rectangle, and no link). CSS pixels scale with the
 * display, so it is the same distance everywhere (Windows' own drag threshold is 4 px at 96 dpi).
 */

/** How far (CSS pixels) the pointer may go between a press and its release and still be a click. */
export const CLICK_SLOP = 3;

/** Whether the pointer at `to` went past `slop` from `from` on either axis. */
export function movedPast(from: { x: number; y: number }, to: { clientX: number; clientY: number }, slop = CLICK_SLOP): boolean {
  return Math.abs(to.clientX - from.x) > slop || Math.abs(to.clientY - from.y) > slop;
}
