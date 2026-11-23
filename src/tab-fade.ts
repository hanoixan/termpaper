/**
 * A tab's title or shell too long for its line fades out, rather than ending in an ellipsis: over the last
 * FADE_PART of the line its text goes from full opacity to FADE_TO (`tab-fade`, titlebar.css). A line that
 * fits is drawn plain. Whether it fits is asked again whenever its text changes and whenever the tab's
 * width does (the strip shrinks its tabs as more open).
 */

/**
 * The part of the line the fade covers, from its end.
 * @internal Exported for its tests.
 */
export const FADE_PART = 0.2;
/**
 * The opacity the text fades to at the line's end.
 * @internal Exported for its tests.
 */
export const FADE_TO = 0.5;

/** The class that fades a line (titlebar.css). */
const FADE_CLASS = 'tab-fade';

/** Whether `el`'s text is wider than its box: then it fades. */
export function overflows(el: HTMLElement): boolean {
  return el.scrollWidth - el.clientWidth > 0.5;
}

/**
 * Fade `el` where its text does not fit; true if it fades.
 * @internal Exported for its tests.
 */
export function fadeIfOverflowing(el: HTMLElement): boolean {
  const on = overflows(el);
  el.classList.toggle(FADE_CLASS, on);
  return on;
}

/** The lines of each tab watched, by the tab's element: faded again when the tab is resized. */
export class TabFades {
  private readonly lines = new Map<Element, HTMLElement[]>();
  private readonly observer: ResizeObserver | null;

  constructor() {
    this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      for (const entry of entries) this.refresh(entry.target);
    });
  }

  /** Watch `tab`'s `lines`: each faded now, and whenever the tab's size changes. */
  watch(tab: HTMLElement, lines: HTMLElement[]): void {
    this.lines.set(tab, lines);
    this.observer?.observe(tab);
    this.refresh(tab);
  }

  /** `tab`'s lines faded or not, as they fit now (their text changed). */
  refresh(tab: Element): void {
    for (const line of this.lines.get(tab) ?? []) fadeIfOverflowing(line);
  }

  unwatch(tab: HTMLElement): void {
    this.lines.delete(tab);
    this.observer?.unobserve(tab);
  }
}
