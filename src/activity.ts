/**
 * A tab's or a pane bar's activity glyph: bright when output arrives, fading back over
 * half a minute. A pane bar's two colours are the palette's (--tp-activity-bright and
 * --tp-activity-idle in src/styles/tokens.css), a tab's the chrome's (chrome.ts); the
 * fade between them is worked out a step every quarter second (tab-manager.ts, pane-header.ts).
 */

type Rgb = [number, number, number];

/**
 * The tokens' values, for a document without the styles (tests/activity.test.ts keeps them equal).
 * @internal Exported for its tests.
 */
export const ACTIVITY_FALLBACK: { bright: Rgb; idle: Rgb } = { bright: [255, 255, 127], idle: [127, 127, 150] };

/** How long the glyph takes to fade, in ms. */
const ACTIVITY_FADE_MS = 30000;

/**
 * `rgb(r, g, b)` as numbers, or null.
 * @internal Exported for its tests.
 */
export function parseRgb(value: string): Rgb | null {
  const m = value.match(/^\s*rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)\s*$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

let colours: { bright: Rgb; idle: Rgb } | null = null;

/** The two colours, read from the document's tokens once. */
function activityColours(): { bright: Rgb; idle: Rgb } {
  if (colours) return colours;
  const style = getComputedStyle(document.documentElement);
  const bright = parseRgb(style.getPropertyValue('--tp-activity-bright'));
  const idle = parseRgb(style.getPropertyValue('--tp-activity-idle'));
  if (!bright || !idle) return ACTIVITY_FALLBACK;
  colours = { bright, idle };
  return colours;
}

/** The glyph's colour `elapsed` ms after the last output, and whether it is still fading. */
export function activityColour(elapsed: number, { bright, idle } = activityColours()): { colour: string; fading: boolean } {
  const t = Math.min(elapsed / ACTIVITY_FADE_MS, 1);
  const mix = (from: number, to: number) => Math.round(from + (to - from) * t);
  return { colour: `rgb(${mix(bright[0], idle[0])},${mix(bright[1], idle[1])},${mix(bright[2], idle[2])})`, fading: t < 1 };
}
