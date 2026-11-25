/**
 * The tab strip scrolled by the wheel: a horizontal wheel (a trackpad's sideways swipe, or Shift+wheel as
 * macOS sends it, deltaX alone) or a vertical one with Shift (as Windows and Linux send it), Termpaper's own
 * rather than the engine's, which WKWebView did not do for the strip in the title bar. The strip's scroll
 * event follows, so View tab on hover takes it for a browse through the tabs (tab-hover.ts).
 */

/** A line of a line-mode wheel (deltaMode 1), in px. */
const LINE_PX = 16;

/**
 * How far a wheel event scrolls the strip, in px (`page` the strip's width, for a page-mode wheel).
 * @internal Exported for its tests.
 */
export function stripWheelDelta(e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey'>, page: number): number {
  const delta = e.deltaX !== 0 ? e.deltaX : e.shiftKey ? e.deltaY : 0;
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? page : 1;
  return delta * unit;
}

/** The strip scrolls by `stripWheelDelta` at each wheel over it that would move it. */
export function attachStripWheel(strip: HTMLElement): void {
  strip.addEventListener('wheel', (e) => {
    const delta = stripWheelDelta(e, strip.clientWidth);
    if (delta === 0 || strip.scrollWidth <= strip.clientWidth) return;
    e.preventDefault();
    strip.scrollLeft += delta;
  }, { passive: false });
}
