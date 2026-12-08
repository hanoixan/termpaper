/**
 * The tabs' look from Settings: the title's size (0: no title), the shell line's, a tab's width, the tabs'
 * margin and corners, and the height the tabs and the strip take from the two sizes and the margin
 * (titlebar.css reads them as `--tp-tab-*`).
 *
 * A tab is as tall as its lines (each 1.2 times its font's size, the title's none at 0) rounded up to a
 * whole pixel, and TAB_PAD_Y above and below; the strip is Tab margin more, the room above the tabs (and
 * left of the first), and the tabs run flush into the pane bar below. At the defaults (title 9 pt, shell
 * 6 pt, margin 4 px) that is a 27 px tab in a 31 px strip (11 pt and 8 pt with a 2 px margin, the sizes
 * before, were a 34 px tab in a 36 px strip). The frame may keep the strip taller (frame.ts: the system's
 * caption buttons, the Mac's title bar), never shorter.
 */

/** A point in CSS px. */
const PT_PX = 4 / 3;
/** A tab's lines' height for their font size (titlebar.css `.tab-text` line-height). */
const LINE = 1.2;
/** Above and below a tab's lines. */
const TAB_PAD_Y = 1.5;

/** The title's size: 9 pt by default (the owner's; 11 pt before, 2 pt over the tab's 12 px). */
export const TAB_TITLE_DEFAULT_PT = 9;
export const TAB_TITLE_MAX_PT = 24;
/** The shell line's size: 0 shows no shell line (as 0 shows no title); 6 pt by default (8 pt before). */
export const TAB_SHELL_MIN_PT = 0;
export const TAB_SHELL_MAX_PT = 24;
export const TAB_SHELL_DEFAULT_PT = 6;
/**
 * A tab's width. Before it could be set a tab took its text's width, 80 to 180 px; the default is 128 px, the
 * width the tabs had at their widest with the title's 20 characters cut, kept as the owner saw it.
 */
export const TAB_WIDTH_MIN_PX = 16;
export const TAB_WIDTH_MAX_PX = 256;
export const TAB_WIDTH_DEFAULT_PX = 128;
/**
 * Tab margin: the room above the tabs and left of the first (titlebar.css `--tp-tab-gap`), 4 px by default
 * (2 px, fixed, before). The 1 px line between neighbouring tabs is not it.
 */
export const TAB_MARGIN_MIN_PX = 1;
export const TAB_MARGIN_MAX_PX = 8;
export const TAB_MARGIN_DEFAULT_PX = 4;
/** Tab corner round: the radius of a tab's two upper corners (titlebar.css `--tp-tab-radius`), 6 px by default. */
export const TAB_RADIUS_MIN_PX = 0;
export const TAB_RADIUS_MAX_PX = 16;
export const TAB_RADIUS_DEFAULT_PX = 6;
/** The least a tab is tall: with neither line shown, 8 px. */
const TAB_MIN_HEIGHT_PX = 8;

/** `value` within [min, max] where it is a number, else `fallback`. */
export function clampTabSize(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

/** A line's height for its size in pt; 0 (no line) none. */
const lineHeight = (pt: number) => (pt > 0 ? pt * PT_PX * LINE : 0);

/** A tab's height in CSS px for its title's and shell line's sizes, in pt (either 0: no such line); 8 px at least. */
export function tabHeight(titlePt: number, shellPt: number): number {
  return Math.max(TAB_MIN_HEIGHT_PX, Math.ceil(lineHeight(titlePt) + lineHeight(shellPt)) + 2 * TAB_PAD_Y);
}

/**
 * The strip's height the tabs want: a tab's and the margin above it.
 * @internal Exported for its tests.
 */
export function tabStripHeight(titlePt: number, shellPt: number, marginPx = TAB_MARGIN_DEFAULT_PX): number {
  return tabHeight(titlePt, shellPt) + marginPx;
}

/**
 * The close button's side, and the activity glyph's in its place: its 16 px, or the shell line's height where
 * that is less (9.6 px at the default 6 pt). With no shell line, the tab's own height within its padding,
 * 16 px at most: the title line's (15 px at the default 9 pt, 16 px at 11 pt), or 5 px in an 8 px tab of
 * neither line.
 */
export function closeButtonSize(shellPt: number, titlePt = TAB_TITLE_DEFAULT_PT): number {
  if (shellPt > 0) return Math.min(16, lineHeight(shellPt));
  return Math.min(16, tabHeight(titlePt, 0) - 2 * TAB_PAD_Y);
}

/** The settings the look takes. */
interface TabLookSettings {
  tabTitleSizePt: number;
  tabShellSizePt: number;
  tabWidth: number;
  tabMargin: number;
  tabCornerRadius: number;
}

/** The look on the page: the `--tp-tab-*` tokens and `tp-tab-no-title` on the root; the strip's height wanted. */
export function applyTabLook(settings: TabLookSettings, root: HTMLElement = document.documentElement): number {
  root.style.setProperty('--tp-tab-title-size', `${settings.tabTitleSizePt}pt`);
  root.style.setProperty('--tp-tab-shell-size', `${settings.tabShellSizePt}pt`);
  root.style.setProperty('--tp-tab-width', `${settings.tabWidth}px`);
  root.style.setProperty('--tp-tab-close-size', `${closeButtonSize(settings.tabShellSizePt, settings.tabTitleSizePt)}px`);
  root.style.setProperty('--tp-tab-pad-y', `${TAB_PAD_Y}px`);
  root.style.setProperty('--tp-tab-gap', `${settings.tabMargin}px`);
  root.style.setProperty('--tp-tab-radius', `${settings.tabCornerRadius}px`);
  root.classList.toggle('tp-tab-no-title', settings.tabTitleSizePt <= 0);
  root.classList.toggle('tp-tab-no-shell', settings.tabShellSizePt <= 0);
  return tabStripHeight(settings.tabTitleSizePt, settings.tabShellSizePt, settings.tabMargin);
}
