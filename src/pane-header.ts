/**
 * The bar at the top of each pane: the pane's title on the left and its
 * activity glyph on the right. Its height comes from Settings; at small
 * heights it is a bare line, and it can be shown only while hovered.
 */

import { activityOpacity } from './activity';
import { EMPTY_GLYPH, type Glyph, type GlyphColour } from './activity-glyph';
import { paneHeaderMetrics } from './layout';
import { shiftFor } from './text-centre';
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

export function applyPaneHeaderSettings(header: PaneHeader, settings: Settings): void {
  const { height, fontSize, showText } = paneHeaderMetrics(settings.paneHeaderHeight);
  header.el.style.height = `${height}px`;
  header.el.style.fontSize = `${fontSize}px`;
  // The title's capitals centred in the bar, whatever the font's ascent and descent.
  const family = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue('--tp-font-ui').trim() : '';
  const shift = shiftFor(fontSize, family);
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
