/**
 * A tab's or a pane bar's activity glyph (activity-glyph.ts): at full opacity when output arrives,
 * fading to the idle opacity over half a minute. Its colour says what the screen holds (the text
 * colour, yellow or red), so the fade is of its opacity, not its colour; it is worked out a step every
 * quarter second (tab-manager.ts, pane-header.ts).
 */

/** How long the glyph takes to fade, in ms. */
const ACTIVITY_FADE_MS = 30000;

/**
 * The glyph's opacity once faded: dimmer, its colour still told apart.
 * @internal Exported for its tests.
 */
export const ACTIVITY_IDLE_OPACITY = 0.55;

/** The glyph's opacity `elapsed` ms after the last output, and whether it is still fading. */
export function activityOpacity(elapsed: number): { opacity: number; fading: boolean } {
  const t = Math.min(Math.max(elapsed, 0) / ACTIVITY_FADE_MS, 1);
  // Two decimals: a step's opacity is written only when it changes.
  const opacity = Math.round((1 + (ACTIVITY_IDLE_OPACITY - 1) * t) * 100) / 100;
  return { opacity, fading: t < 1 };
}
