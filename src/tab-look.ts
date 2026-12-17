/**
 * The tabs' look from Settings: the title's size (0: no title), a tab's width, the tabs' margin and corners,
 * and the height the tabs and the strip take from the title's size and the margin (titlebar.css reads them
 * as `--tp-tab-*`). A tab shows its shell's icon left of its title, the close button's size.
 *
 * A tab is as tall as its title's line (1.2 times its font's size, none at 0) rounded up to a whole pixel,
 * and TAB_PAD_Y above and below, and Tab padding round it all; the strip is Tab margin more, the room above the tabs (and left of the
 * first), and the tabs run flush into the pane bar below. At the defaults (title 9 pt, margin 4 px) that is
 * an 18 px tab in a 22 px strip (with the shell line over the title, gone now, it was 27 px in 31 px). The
 * frame may keep the strip taller (frame.ts: the system's caption buttons, the Mac's title bar), never
 * shorter.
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
/**
 * A tab's width. Before it could be set a tab took its text's width, 80 to 180 px; the default is 128 px, the
 * width the tabs had at their widest with the title's 20 characters cut, kept as the owner saw it.
 */
export const TAB_WIDTH_MIN_PX = 16;
export const TAB_WIDTH_MAX_PX = 256;
export const TAB_WIDTH_DEFAULT_PX = 128;
/**
 * Tab margin: the room above the tabs and left of the first (titlebar.css `--tp-tab-gap`), 4 px by default
 * (2 px, fixed, before). The 1 px line between neighboring tabs is not it.
 */
export const TAB_MARGIN_MIN_PX = 1;
export const TAB_MARGIN_MAX_PX = 8;
export const TAB_MARGIN_DEFAULT_PX = 4;
/**
 * Tab padding: more room round a tab's title, on every side (titlebar.css `--tp-tab-pad`): the tab is twice
 * it wider than Tab width and taller than its lines, and the strip taller with it. 0 by default, the tabs as
 * they were.
 */
export const TAB_PADDING_MIN_PX = 0;
export const TAB_PADDING_MAX_PX = 12;
export const TAB_PADDING_DEFAULT_PX = 0;
/** Tab corner round: the radius of a tab's two upper corners (titlebar.css `--tp-tab-radius`), 6 px by default. */
export const TAB_RADIUS_MIN_PX = 0;
export const TAB_RADIUS_MAX_PX = 16;
export const TAB_RADIUS_DEFAULT_PX = 6;
/** The least a tab is tall: with no title, 8 px. */
const TAB_MIN_HEIGHT_PX = 8;

/** `value` within [min, max] where it is a number, else `fallback`. */
export function clampTabSize(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

/** A line's height for its size in pt; 0 (no line) none. */
const lineHeight = (pt: number) => (pt > 0 ? pt * PT_PX * LINE : 0);

/** A tab's height in CSS px for its title's size, in pt (0: no title), 8 px at least; and Tab padding twice. */
export function tabHeight(titlePt: number, paddingPx = TAB_PADDING_DEFAULT_PX): number {
  return Math.max(TAB_MIN_HEIGHT_PX, Math.ceil(lineHeight(titlePt)) + 2 * TAB_PAD_Y) + 2 * paddingPx;
}

/**
 * The strip's height the tabs want: a tab's and the margin above it.
 * @internal Exported for its tests.
 */
export function tabStripHeight(titlePt: number, marginPx = TAB_MARGIN_DEFAULT_PX, paddingPx = TAB_PADDING_DEFAULT_PX): number {
  return tabHeight(titlePt, paddingPx) + marginPx;
}

/**
 * The close button's side, the activity glyph's in its place and the shell's icon's left of the title: the
 * tab's own height within its padding, 16 px at most: the title line's (15 px at the default 9 pt, 16 px at
 * 11 pt), or 5 px in an 8 px tab with no title.
 */
export function closeButtonSize(titlePt = TAB_TITLE_DEFAULT_PT): number {
  return Math.min(16, tabHeight(titlePt) - 2 * TAB_PAD_Y);
}

/** The line round a focused tab (and the new tab and new window buttons). */
export const FOCUS_OUTLINE_STYLES = ['dotted', 'dashed', 'solid'] as const;
export type FocusOutlineStyle = (typeof FOCUS_OUTLINE_STYLES)[number];
/** Its color: the tabs' font color, or a color of its own. */
export type FocusOutlineColor = 'font' | 'custom';
/** The custom color's default: the lighter orange of the Termpaper logo (the darker is #D26445). */
export const FOCUS_OUTLINE_DEFAULT_COLOR = '#FF7659';

/** The settings the look takes. */
interface TabLookSettings {
  tabTitleSizePt: number;
  tabWidth: number;
  tabMargin: number;
  tabPadding: number;
  tabCornerRadius: number;
  /** The focused tab's outline: the defaults' when not given. */
  focusOutlineStyle?: FocusOutlineStyle;
  focusOutlineColor?: FocusOutlineColor;
  focusOutlineCustomColor?: string;
}

/** The look on the page: the `--tp-tab-*` tokens (the focused tab's outline among them) and `tp-tab-no-title` on the root; the strip's height wanted. */
export function applyTabLook(settings: TabLookSettings, root: HTMLElement = document.documentElement): number {
  root.style.setProperty('--tp-tab-title-size', `${settings.tabTitleSizePt}pt`);
  root.style.setProperty('--tp-tab-width', `${settings.tabWidth}px`);
  root.style.setProperty('--tp-tab-close-size', `${closeButtonSize(settings.tabTitleSizePt)}px`);
  root.style.setProperty('--tp-tab-pad-y', `${TAB_PAD_Y}px`);
  root.style.setProperty('--tp-tab-gap', `${settings.tabMargin}px`);
  root.style.setProperty('--tp-tab-pad', `${settings.tabPadding}px`);
  root.style.setProperty('--tp-tab-radius', `${settings.tabCornerRadius}px`);
  root.style.setProperty('--tp-tab-focus-style', settings.focusOutlineStyle ?? 'solid');
  root.style.setProperty(
    '--tp-tab-focus-color',
    settings.focusOutlineColor === 'font' ? 'var(--tp-chrome-focus)' : (settings.focusOutlineCustomColor ?? FOCUS_OUTLINE_DEFAULT_COLOR),
  );
  root.classList.toggle('tp-tab-no-title', settings.tabTitleSizePt <= 0);
  return tabStripHeight(settings.tabTitleSizePt, settings.tabMargin, settings.tabPadding);
}
