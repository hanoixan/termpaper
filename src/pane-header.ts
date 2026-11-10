/**
 * The bar at the top of each pane: the pane's title on the left and its
 * activity glyph on the right. Its height comes from Settings; at small
 * heights it is a bare line, and it can be shown only while hovered.
 */

import { activityOpacity } from './activity';
import { EMPTY_GLYPH, type Glyph, type GlyphColour } from './activity-glyph';
import { paneHeaderMetrics } from './layout';
import type { Settings } from './settings';

export interface PaneHeader {
  el: HTMLElement;
  title: HTMLElement;
  activity: HTMLElement;
  /** The glyph shown (activity-glyph.ts). */
  glyph: Glyph;
  lastFlash: number;
}

export function createPaneHeader(): PaneHeader {
  const el = document.createElement('div');
  el.className = 'pane-header';
  const title = document.createElement('span');
  title.className = 'pane-header-title';
  const activity = document.createElement('span');
  activity.className = 'pane-header-activity';
  el.append(title, activity);
  return { el, title, activity, glyph: EMPTY_GLYPH, lastFlash: 0 };
}

/**
 * How far to move a line of text `fontSize` px high (line-height 1) in `family` so its capitals' ink is
 * centred in the line, not its font's ascent and descent: a font whose ascent and descent are tall for
 * its capitals (WSL's sans-serif fallback for Segoe UI: 21 px for 12 px) drew the bar's text 2 to 4 px
 * high (hand check 6). From the font's own metrics, measured on a canvas: 0 where they cannot be.
 * @internal Exported for its tests.
 */
export function capCentreShift(fontSize: number, family: string, measure = measureCap): number {
  const m = measure(fontSize, family);
  if (!m) return 0;
  const baseline = (fontSize - (m.ascent + m.descent)) / 2 + m.ascent;
  return Math.round((fontSize / 2 - baseline + m.cap / 2) * 2) / 2;
}

/** A font's ascent, descent and capital height at `fontSize`, from a canvas; null without one. */
function measureCap(fontSize: number, family: string): { ascent: number; descent: number; cap: number } | null {
  const g = typeof document !== 'undefined' ? document.createElement('canvas').getContext?.('2d') : null;
  if (!g) return null;
  g.font = `${fontSize}px ${family}`;
  const m = g.measureText('H');
  if (!Number.isFinite(m.fontBoundingBoxAscent) || !Number.isFinite(m.actualBoundingBoxAscent)) return null;
  return { ascent: m.fontBoundingBoxAscent, descent: m.fontBoundingBoxDescent, cap: m.actualBoundingBoxAscent };
}

/** The shifts worked out, by size and font. */
const shifts = new Map<string, number>();

export function applyPaneHeaderSettings(header: PaneHeader, settings: Settings): void {
  const { height, fontSize, showText } = paneHeaderMetrics(settings.paneHeaderHeight);
  header.el.style.height = `${height}px`;
  header.el.style.fontSize = `${fontSize}px`;
  // The title's capitals centred in the bar, whatever the font's ascent and descent.
  const family = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue('--tp-font-ui').trim() : '';
  const key = `${fontSize} ${family}`;
  let shift = shifts.get(key);
  if (shift === undefined) {
    shift = family ? capCentreShift(fontSize, family) : 0;
    shifts.set(key, shift);
  }
  header.title.style.transform = shift ? `translateY(${shift}px)` : '';
  header.el.classList.toggle('pane-header-bare', !showText);
  header.el.classList.toggle('pane-header-hover', settings.paneHeaderHoverOnly);
}

export function setPaneHeaderTitle(header: PaneHeader, title: string): void {
  header.title.textContent = title;
  header.el.title = title;
}

/** The colours a glyph is drawn in: the terminal's text colour, its yellow and its red. */
export type GlyphColours = Record<GlyphColour, string>;

/** The pane's glyph (activity-glyph.ts), in its colour. */
export function showPaneGlyph(header: PaneHeader, glyph: Glyph, colours: GlyphColours): void {
  header.glyph = glyph;
  header.activity.textContent = String.fromCodePoint(glyph.code);
  header.activity.style.color = colours[glyph.colour];
}

/** The glyph in the terminal's colours now (they changed). */
export function recolourPaneGlyph(header: PaneHeader, colours: GlyphColours): void {
  header.activity.style.color = colours[header.glyph.colour];
}

/** Output arrived: the glyph at full opacity, fading to idle over half a minute (`fadeGlyphs`). */
export function notePaneActivity(header: PaneHeader): void {
  header.lastFlash = performance.now();
  fading.add(header);
  showOpacity(header.activity, activityOpacity(0).opacity);
  if (fadeTimer === null) fadeTimer = setTimeout(fadeGlyphs, FADE_STEP_MS);
}

/** How often the fading glyphs take their next opacity. */
const FADE_STEP_MS = 250;
/** The pane bars whose glyph is fading, and the step to come. */
const fading = new Set<PaneHeader>();
let fadeTimer: ReturnType<typeof setTimeout> | null = null;
/** Each glyph's opacity as last written: it is written again only when it changes. */
const shown = new WeakMap<HTMLElement, number>();

function showOpacity(glyph: HTMLElement, opacity: number): void {
  if (shown.get(glyph) === opacity) return;
  shown.set(glyph, opacity);
  glyph.style.opacity = String(opacity);
}

/** One step of every fading glyph's fade; the steps go on while any fades. */
function fadeGlyphs(): void {
  fadeTimer = null;
  const now = performance.now();
  for (const header of fading) {
    const { opacity, fading: still } = activityOpacity(now - header.lastFlash);
    showOpacity(header.activity, opacity);
    // Done, or gone with its pane: no more steps for it.
    if (!still || !header.el.isConnected) fading.delete(header);
  }
  if (fading.size > 0) fadeTimer = setTimeout(fadeGlyphs, FADE_STEP_MS);
}
