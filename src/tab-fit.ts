/**
 * A tab's title or shell too long for its line is cut in the middle: its start and its end show, an ellipsis
 * (…) between them, as many characters kept as the line's measured width holds. A line that fits shows whole.
 * Fitted again whenever its text changes and whenever the tab's size or font does (Settings' tab width and
 * sizes). The whole text is the line's `data-full` (its tooltip shows it too).
 */

import { setText } from './set-text';

const ELLIPSIS = '…';

/**
 * `text` cut in the middle to the most characters whose width (`width`) is within `room`: its first
 * ceil(k/2) and last floor(k/2) characters, an ellipsis between; `text` itself where it fits, the ellipsis
 * alone where nothing more does.
 * @internal Exported for its tests.
 */
export function middleEllipsis(text: string, room: number, width: (s: string) => number): string {
  const chars = graphemes(text);
  if (width(text) <= room) return text;
  const cut = (k: number) => chars.slice(0, Math.ceil(k / 2)).join('') + ELLIPSIS + chars.slice(chars.length - Math.floor(k / 2)).join('');
  let lo = 0;
  let hi = chars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (width(cut(mid)) <= room) lo = mid;
    else hi = mid - 1;
  }
  return cut(lo);
}

/** Text's user-perceived characters: an emoji's ZWJ sequence, a flag or a letter with its marks is one. */
type Segmenter = { segment(text: string): Iterable<{ segment: string }> };
type SegmenterClass = new (locale: string | undefined, options: { granularity: 'grapheme' }) => Segmenter;
const SegmenterCtor = typeof Intl !== 'undefined' ? (Intl as unknown as { Segmenter?: SegmenterClass }).Segmenter : undefined;
const segmenter = SegmenterCtor ? new SegmenterCtor(undefined, { granularity: 'grapheme' }) : null;

/**
 * `text` cut into graphemes, which the ellipsis never splits; code points where the engine has no segmenter.
 * @internal Exported for its tests.
 */
export function graphemes(text: string): string[] {
  return segmenter ? [...segmenter.segment(text)].map((s) => s.segment) : [...text];
}

/** What each line was last fitted for: its text, its room and its font. The same again fits nothing. */
const fitted = new WeakMap<HTMLElement, string>();

/** The line's whole text. */
export function fullText(el: HTMLElement): string {
  return el.dataset.full ?? el.textContent ?? '';
}

/** A line's text in its own font, measured by the page (the line's box: its overflow says whether it fits). */
function fits(el: HTMLElement): boolean {
  return el.scrollWidth - el.clientWidth <= 0.5;
}

/**
 * Show `el`'s whole `text`, cut in the middle where it does not fit its line. Measured on the line itself:
 * each try is laid out, so the cut is exact in the line's own font; none where the line is not laid out
 * (hidden: the selected tab's title), whole until it is.
 */
export function fitLine(el: HTMLElement, text: string = fullText(el)): void {
  const room = el.clientWidth;
  const style = getComputedStyle(el);
  const key = `${room}|${style.fontSize} ${style.fontFamily} ${style.fontWeight}|${text}`;
  if (fitted.get(el) === key && el.dataset.full === text) return;
  fitted.set(el, key);
  el.dataset.full = text;
  // Set in place (set-text.ts: WebKit keeps every Text node a textContent replaces).
  setText(el, text);
  if (room <= 0) {
    fitted.delete(el);
    return;
  }
  if (fits(el)) return;
  const shown = middleEllipsis(text, 0, (s) => {
    setText(el, s);
    return fits(el) ? 0 : 1;
  });
  setText(el, shown);
}

/** The lines of each tab watched, by the tab's element: fitted again when the tab's size changes. */
export class TabFits {
  private readonly lines = new Map<Element, HTMLElement[]>();
  private readonly observer: ResizeObserver | null;

  constructor() {
    this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      for (const entry of entries) this.refresh(entry.target);
    });
  }

  /** Watch `tab`'s `lines`: each fitted now, and whenever the tab's size changes. */
  watch(tab: HTMLElement, lines: HTMLElement[]): void {
    this.lines.set(tab, lines);
    this.observer?.observe(tab);
    this.refresh(tab);
  }

  /** `tab`'s lines fitted to their room now (their text, or their font or the tab's width, changed). */
  refresh(tab: Element): void {
    for (const line of this.lines.get(tab) ?? []) fitLine(line);
  }

  /** Every tab's lines fitted again. */
  refreshAll(): void {
    for (const tab of this.lines.keys()) this.refresh(tab);
  }

  unwatch(tab: HTMLElement): void {
    this.lines.delete(tab);
    this.observer?.unobserve(tab);
  }
}
