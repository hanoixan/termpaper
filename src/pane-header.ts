/**
 * The bar at the top of each pane: the pane's title on the left and its
 * activity glyph on the right. Its height comes from Settings; at small
 * heights it is a bare line, and it can be shown only while hovered.
 */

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
 * bright, then fades back over half a minute. The fade restarts at most
 * every 250ms, so heavy output doesn't force a reflow per chunk.
 */
export function notePaneActivity(header: PaneHeader, data: Uint8Array): void {
  for (let i = 0; i < data.length; i++) header.activityXor ^= data[i];
  const glyph = header.activity;
  glyph.textContent = String.fromCharCode(0x2800 + header.activityXor);
  const now = performance.now();
  if (now - header.lastFlash < 250) return;
  header.lastFlash = now;
  glyph.classList.remove('pane-header-activity-fade');
  void glyph.offsetWidth; // restart the fade
  glyph.classList.add('pane-header-activity-fade');
}
