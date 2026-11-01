/**
 * The bar at the top of each pane: the pane's title on the left and its
 * activity glyph on the right. Its height comes from Settings; at small
 * heights it is a bare line, and it can be shown only while hovered.
 */

import { activityColour } from './activity';
import { paneHeaderMetrics } from './layout';
import type { Settings } from './settings';

export interface PaneHeader {
  el: HTMLElement;
  title: HTMLElement;
  activity: HTMLElement;
  activityXor: number;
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
  return { el, title, activity, activityXor: 0, lastFlash: 0 };
}

export function applyPaneHeaderSettings(header: PaneHeader, settings: Settings): void {
  const { height, fontSize, showText } = paneHeaderMetrics(settings.paneHeaderHeight);
  header.el.style.height = `${height}px`;
  header.el.style.fontSize = `${fontSize}px`;
  header.el.classList.toggle('pane-header-bare', !showText);
  header.el.classList.toggle('pane-header-hover', settings.paneHeaderHoverOnly);
}

export function setPaneHeaderTitle(header: PaneHeader, title: string): void {
  header.title.textContent = title;
  header.el.title = title;
}

/**
 * Show output arriving: the glyph changes with the data (as on tabs), turns
 * bright, then fades back over half a minute (`fadeGlyphs`).
 */
export function notePaneActivity(header: PaneHeader, data: Uint8Array): void {
  for (const byte of data) header.activityXor ^= byte;
  header.activity.textContent = String.fromCharCode(0x2800 + header.activityXor);
  header.lastFlash = performance.now();
  fading.add(header);
  showColour(header.activity, activityColour(0).colour);
  if (fadeTimer === null) fadeTimer = setTimeout(fadeGlyphs, FADE_STEP_MS);
}

/**
 * How often the fading glyphs take their next colour: the fade's colour moves by about one level of a
 * channel a step. A CSS animation of the colour restyled each pane 60 times a second for the half
 * minute after any output.
 */
const FADE_STEP_MS = 250;
/** The pane bars whose glyph is fading, and the step to come. */
const fading = new Set<PaneHeader>();
let fadeTimer: ReturnType<typeof setTimeout> | null = null;
/** Each glyph's colour as last written: it is written again only when it changes. */
const shown = new WeakMap<HTMLElement, string>();

function showColour(glyph: HTMLElement, colour: string): void {
  if (shown.get(glyph) === colour) return;
  shown.set(glyph, colour);
  glyph.style.color = colour;
}

/** One step of every fading glyph's fade; the steps go on while any fades. */
function fadeGlyphs(): void {
  fadeTimer = null;
  const now = performance.now();
  for (const header of fading) {
    const { colour, fading: still } = activityColour(now - header.lastFlash);
    showColour(header.activity, colour);
    // Done, or gone with its pane: no more steps for it.
    if (!still || !header.el.isConnected) fading.delete(header);
  }
  if (fading.size > 0) fadeTimer = setTimeout(fadeGlyphs, FADE_STEP_MS);
}
