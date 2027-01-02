/**
 * The bar at the top of each pane: its shell's icon, then the pane's title on the left and, with Settings' "Show Time Last
 * Modified" (off by default), the local time its view last changed on the right: the last bytes it received,
 * or its start before any (the activity glyph is the tab's alone); then, at the bar's
 * right end, the pane's gear, which opens its Pane Settings (split-view.ts). Its text size comes from
 * Settings (Pane bar text size, 5 to 24 pt), its height from the text (layout.ts paneHeaderMetrics). Below
 * 14 px (text under 7 pt) the bar has no gear, which would be too small to hit (Pane Settings stay in the
 * pane menu). The bar can be shown only while hovered.
 */

import { GEAR_ICON } from './icons';
import { paneHeaderMetrics } from './layout';
import { setText } from './set-text';
import { shellIcon } from './shell-picker';
import { shiftFor } from './text-center';
import type { Settings } from './settings';

export interface PaneHeader {
  el: HTMLElement;
  /** Its pane's shell's icon, left of the title (tab-manager.ts showShells sets it); decorative. */
  icon: HTMLImageElement;
  title: HTMLElement;
  /** The change time. */
  time: HTMLElement;
  /** The pane's gear: it opens the pane's settings (pane-config.ts). */
  gear: HTMLButtonElement;
  /** When the pane last received bytes (ms since the epoch), or started before any. */
  changedAt: number;
}

/** The bars shown, whose times the minute timer draws again (a time a day old takes the date form). */
const bars = new Set<PaneHeader>();
let minutes: ReturnType<typeof setInterval> | null = null;

/** A bar for a pane that last changed at `changedAt` (its start, or the time saved with it). */
export function createPaneHeader(changedAt = Date.now()): PaneHeader {
  const el = document.createElement('div');
  el.className = 'pane-header';
  const icon = shellIcon(null, 'pane-header-shell-icon');
  const title = document.createElement('span');
  title.className = 'pane-header-title';
  const time = document.createElement('span');
  time.className = 'pane-header-time';
  const gear = document.createElement('button');
  gear.className = 'pane-header-gear';
  gear.title = 'Pane settings';
  gear.setAttribute('aria-label', 'Pane settings');
  gear.setAttribute('aria-haspopup', 'dialog');
  // Not in the Tab order: Tab is the terminal's, and the keyboard reaches Pane Settings through the pane
  // menu (the menu key, Shift+F10).
  gear.tabIndex = -1;
  gear.innerHTML = GEAR_ICON;
  el.append(icon, title, time, gear);
  const header = { el, icon, title, time, gear, changedAt };
  drawTime(header);
  bars.add(header);
  if (minutes === null) minutes = setInterval(redrawTimes, 60_000);
  return header;
}

/**
 * The bar's pane is gone: its time is drawn no more, and the bar let go. Kept, the minute timer's set held
 * every closed pane's bar, and through its listeners the pane's terminal and session (the soak's 1-hour run
 * of 2026-11-12: about 0.8 MB a tab of three panes): a closed pane's bar is still in its pane's detached
 * box, so the timer's own check for a bar taken off the page never let it go.
 */
export function releasePaneHeader(header: PaneHeader): void {
  bars.delete(header);
  if (bars.size === 0 && minutes !== null) {
    clearInterval(minutes);
    minutes = null;
  }
}

/** How many bars the minute timer draws.
 * @internal Exported for its tests. */
export function paneHeadersDrawn(): number {
  return bars.size;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The change time as the bar shows it, in the system's local time: `3:07pm` when it is less than 24 hours
 * before `now`, else `2026-11-10 3:07pm` (12-hour clock, the hour without a leading zero).
 * @internal Exported for its tests.
 */
export function formatChangeTime(then: Date, now: Date): string {
  const h = then.getHours();
  const clock = `${h % 12 || 12}:${pad(then.getMinutes())}${h < 12 ? 'am' : 'pm'}`;
  if (now.getTime() - then.getTime() < 24 * 60 * 60 * 1000) return clock;
  return `${then.getFullYear()}-${pad(then.getMonth() + 1)}-${pad(then.getDate())} ${clock}`;
}

function drawTime(header: PaneHeader): void {
  const text = formatChangeTime(new Date(header.changedAt), new Date());
  setText(header.time, text);
}

/** Each bar's time drawn again; bars gone with their panes are let go. */
function redrawTimes(): void {
  for (const header of bars) {
    if (header.el.isConnected) drawTime(header);
    else if (!header.el.parentElement) bars.delete(header);
  }
  if (bars.size === 0 && minutes !== null) {
    clearInterval(minutes);
    minutes = null;
  }
}

/** The pane received bytes: its change time is now. */
export function notePaneChange(header: PaneHeader, at = Date.now()): void {
  header.changedAt = at;
  drawTime(header);
}

/** The title bar's buttons' size and their icon's (titlebar.css): the gear's at most. */
const BUTTON_PX = 28;
const ICON_PX = 16;
/** The smallest gear shown: one smaller is too small to hit (a bar under 14 px: text under 7 pt). */
const MIN_GEAR_PX = 11;

/**
 * The gear's size in a bar `height` px high (its bottom border included), and its icon's: the title bar's
 * gear (28 px, its icon 16 px) where the bar is as tall, else as tall as the bar leaves with a pixel above
 * and below, its icon 2 px inside it. None (null) where it would be smaller than MIN_GEAR_PX.
 * @internal Exported for its tests.
 */
export function gearMetrics(height: number): { size: number; icon: number } | null {
  const size = Math.min(BUTTON_PX, height - 3);
  if (size < MIN_GEAR_PX) return null;
  return { size, icon: Math.min(ICON_PX, size - 2) };
}

export function applyPaneHeaderSettings(header: PaneHeader, settings: Settings): void {
  const { height, fontSize } = paneHeaderMetrics(settings.paneBarTextSizePt);
  const gear = gearMetrics(height);
  header.gear.hidden = !gear;
  if (gear) {
    header.gear.style.width = `${gear.size}px`;
    header.gear.style.height = `${gear.size}px`;
    header.gear.style.setProperty('--tp-pane-gear-icon', `${gear.icon}px`);
  }
  header.el.style.height = `${height}px`;
  header.el.style.fontSize = `${fontSize}px`;
  // The title's and the time's capitals centered in the bar, whatever the font's ascent and descent (their
  // lines as high as the text: the bar's line-height 1).
  const family = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue('--tp-font-ui').trim() : '';
  const shift = shiftFor(fontSize, family, fontSize);
  header.title.style.transform = shift ? `translateY(${shift}px)` : '';
  header.time.style.transform = header.title.style.transform;
  header.time.hidden = !settings.paneShowsTimeModified;
  header.el.classList.toggle('pane-header-hover', settings.paneHeaderHoverOnly);
}

export function setPaneHeaderTitle(header: PaneHeader, title: string): void {
  setText(header.title, title);
  header.el.title = title;
}
