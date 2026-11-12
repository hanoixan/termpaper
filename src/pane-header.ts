/**
 * The bar at the top of each pane: the pane's title on the left and, with Settings' "Pane shows change
 * time" (on by default), the local time its view last changed on the right: the last bytes it received,
 * or its start before any (decision 21; the activity glyph is the tab's alone now). Its height comes from
 * Settings; at small heights it is a bare line, and it can be shown only while hovered.
 */

import { paneHeaderMetrics } from './layout';
import { shiftFor } from './text-centre';
import type { Settings } from './settings';

export interface PaneHeader {
  el: HTMLElement;
  title: HTMLElement;
  /** The change time, where the glyph was. */
  time: HTMLElement;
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
  const title = document.createElement('span');
  title.className = 'pane-header-title';
  const time = document.createElement('span');
  time.className = 'pane-header-time';
  el.append(title, time);
  const header = { el, title, time, changedAt };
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
  if (header.time.textContent !== text) header.time.textContent = text;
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

export function applyPaneHeaderSettings(header: PaneHeader, settings: Settings): void {
  const { height, fontSize, showText } = paneHeaderMetrics(settings.paneHeaderHeight);
  header.el.style.height = `${height}px`;
  header.el.style.fontSize = `${fontSize}px`;
  // The title's and the time's capitals centred in the bar, whatever the font's ascent and descent.
  const family = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue('--tp-font-ui').trim() : '';
  const shift = shiftFor(fontSize, family);
  header.title.style.transform = shift ? `translateY(${shift}px)` : '';
  header.time.style.transform = header.title.style.transform;
  header.time.hidden = !settings.paneShowsChangeTime;
  header.el.classList.toggle('pane-header-bare', !showText);
  header.el.classList.toggle('pane-header-hover', settings.paneHeaderHoverOnly);
}

export function setPaneHeaderTitle(header: PaneHeader, title: string): void {
  header.title.textContent = title;
  header.el.title = title;
}
