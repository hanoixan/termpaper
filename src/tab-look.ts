/**
 * The tabs' look from Settings: the title's size (0: no title), the shell line's, a tab's width, and the
 * height the tabs and the strip take from the two sizes (titlebar.css reads them as `--tp-tab-*`).
 *
 * A tab is as tall as its lines (each 1.2 times its font's size, the title's none at 0) rounded up to a
 * whole pixel, and TAB_PAD_Y above and below; the strip is TAB_GAP_PX more, the gap above the tabs, and
 * the tabs run flush into the pane bar below. At the defaults (11 pt, 8 pt) that is a 34 px tab in a 36 px
 * strip, as before the sizes could be set. The frame may keep the strip taller (frame.ts: the system's
 * caption buttons, the Mac's title bar), never shorter.
 */

/** A point in CSS px. */
const PT_PX = 4 / 3;
/** A tab's lines' height for their font size (titlebar.css `.tab-text` line-height). */
const LINE = 1.2;
/** Above and below a tab's lines. */
const TAB_PAD_Y = 1.5;
/** The gap above the tabs (titlebar.css `--tp-tab-gap`). */
const TAB_GAP_PX = 2;

/** The title's size before it could be set: 2 pt over the tab's 12 px, 11 pt. */
export const TAB_TITLE_DEFAULT_PT = 11;
export const TAB_TITLE_MAX_PT = 24;
export const TAB_SHELL_MIN_PT = 8;
export const TAB_SHELL_MAX_PT = 24;
/**
 * A tab's width. Before it could be set a tab took its text's width, 80 to 180 px; the default is that most,
 * clamped into Settings' range: 128 px.
 */
export const TAB_WIDTH_MIN_PX = 16;
export const TAB_WIDTH_MAX_PX = 128;

/** `value` within [min, max] where it is a number, else `fallback`. */
export function clampTabSize(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

/** A tab's height in CSS px for its title's and shell line's sizes, in pt (the title's 0: none). */
export function tabHeight(titlePt: number, shellPt: number): number {
  const lines = (titlePt > 0 ? titlePt * PT_PX * LINE : 0) + shellPt * PT_PX * LINE;
  return Math.ceil(lines) + 2 * TAB_PAD_Y;
}

/**
 * The strip's height the tabs want: a tab's and the gap above it.
 * @internal Exported for its tests.
 */
export function tabStripHeight(titlePt: number, shellPt: number): number {
  return tabHeight(titlePt, shellPt) + TAB_GAP_PX;
}

/** The close button's side: its 16 px, or the shell line's height where that is less. */
export function closeButtonSize(shellPt: number): number {
  return Math.min(16, shellPt * PT_PX * LINE);
}

/** The settings the look takes. */
interface TabLookSettings {
  tabTitleSizePt: number;
  tabShellSizePt: number;
  tabWidth: number;
}

/** The look on the page: the `--tp-tab-*` tokens and `tp-tab-no-title` on the root; the strip's height wanted. */
export function applyTabLook(settings: TabLookSettings, root: HTMLElement = document.documentElement): number {
  root.style.setProperty('--tp-tab-title-size', `${settings.tabTitleSizePt}pt`);
  root.style.setProperty('--tp-tab-shell-size', `${settings.tabShellSizePt}pt`);
  root.style.setProperty('--tp-tab-width', `${settings.tabWidth}px`);
  root.style.setProperty('--tp-tab-close-size', `${closeButtonSize(settings.tabShellSizePt)}px`);
  root.style.setProperty('--tp-tab-pad-y', `${TAB_PAD_Y}px`);
  root.classList.toggle('tp-tab-no-title', settings.tabTitleSizePt <= 0);
  return tabStripHeight(settings.tabTitleSizePt, settings.tabShellSizePt);
}
