import { describe, expect, it } from 'vitest';
import { middleEllipsis } from '../src/tab-fit';
import {
  applyTabLook, closeButtonSize, TAB_MARGIN_DEFAULT_PX, TAB_MARGIN_MAX_PX, TAB_MARGIN_MIN_PX, TAB_RADIUS_DEFAULT_PX, TAB_RADIUS_MAX_PX,
  TAB_RADIUS_MIN_PX, TAB_SHELL_DEFAULT_PT, TAB_SHELL_MAX_PT, TAB_SHELL_MIN_PT, TAB_TITLE_DEFAULT_PT, TAB_TITLE_MAX_PT, tabHeight, tabStripHeight,
} from '../src/tab-look';
import { defaultSetting, parseSettings } from '../src/settings';
import { setFrame, setTabStripHeight, stripHeightNow } from '../src/frame';

describe('a middle ellipsis', () => {
  const tenEach = (s: string) => [...s].length * 10;
  it('keeps the start and the end, as many characters as the room holds', () => {
    expect(middleEllipsis('abcdefghijklmnop', 100, tenEach)).toBe('abcde…mnop');
    expect(middleEllipsis('abcdefghijklmnop', 60, tenEach)).toBe('abc…op');
    expect(middleEllipsis('abcdef', 60, tenEach)).toBe('abcdef');
    expect(middleEllipsis('abcdef', 5, tenEach)).toBe('…');
  });
  it('measures the text, not a count of characters', () => {
    // Wide W's take more room than narrow i's.
    const widths = (s: string) => [...s].reduce((n, c) => n + (c === 'W' ? 20 : 5), 0);
    expect(middleEllipsis('WWWWWWWWiiiiiiii', 60, widths)).toBe('WW…ii');
    // The same count of characters, the other way round: more of them kept where they are narrow.
    expect(middleEllipsis('iiiiiiiiWWWWWWWW', 60, widths)).toBe('iii…WW');
  });
});

describe('the tabs\' sizes', () => {
  it("are 9 pt for the title and 6 pt for the shell line by default, within Settings' ranges", () => {
    const s = parseSettings('{}');
    expect([s.tabTitleSizePt, s.tabShellSizePt, s.tabWidth]).toEqual([9, 6, 128]);
    expect([defaultSetting('tabTitleSizePt'), defaultSetting('tabShellSizePt')]).toEqual([9, 6]);
    expect(TAB_TITLE_DEFAULT_PT).toBeLessThanOrEqual(TAB_TITLE_MAX_PT);
    expect(TAB_SHELL_DEFAULT_PT).toBeGreaterThanOrEqual(TAB_SHELL_MIN_PT);
    expect(TAB_SHELL_DEFAULT_PT).toBeLessThanOrEqual(TAB_SHELL_MAX_PT);
  });
  it('make a 27 px tab in a 31 px strip at the defaults, taller and shorter with the fonts', () => {
    expect(tabHeight(9, 6)).toBe(27);
    expect(tabStripHeight(9, 6)).toBe(31);
    expect(closeButtonSize(6, 9)).toBeCloseTo(9.6);
    // The sizes before, with the 2 px margin before: a 34 px tab in a 36 px strip.
    expect(tabHeight(11, 8)).toBe(34);
    expect(tabStripHeight(11, 8, 2)).toBe(36);
    expect(tabHeight(16, 8)).toBeGreaterThan(34);
    // No title: the shell line alone.
    expect(tabHeight(0, 8)).toBe(Math.ceil(8 * 4 / 3 * 1.2) + 3);
    expect(tabHeight(11, 12)).toBeGreaterThan(tabHeight(11, 8));
  });
  it('are clamped into Settings\' ranges', () => {
    const s = parseSettings('{"tabTitleSizePt": -3, "tabShellSizePt": -2, "tabWidth": 500}');
    expect([s.tabTitleSizePt, s.tabShellSizePt, s.tabWidth]).toEqual([0, 0, 256]);
    expect(parseSettings('{"tabShellSizePt": 2}').tabShellSizePt).toBe(2);
    const t = parseSettings('{"tabTitleSizePt": 99, "tabShellSizePt": 99, "tabWidth": 3}');
    expect([t.tabTitleSizePt, t.tabShellSizePt, t.tabWidth]).toEqual([24, 24, 16]);
    expect(parseSettings('{"tabWidth": "wide"}').tabWidth).toBe(128);
  });
  it("have a 4 px margin and 6 px corners by default, within Settings' ranges", () => {
    const s = parseSettings('{}');
    expect([s.tabMargin, s.tabCornerRadius]).toEqual([4, 6]);
    expect([defaultSetting('tabMargin'), defaultSetting('tabCornerRadius')]).toEqual([4, 6]);
    expect([TAB_MARGIN_DEFAULT_PX, TAB_MARGIN_MIN_PX, TAB_MARGIN_MAX_PX]).toEqual([4, 1, 8]);
    expect([TAB_RADIUS_DEFAULT_PX, TAB_RADIUS_MIN_PX, TAB_RADIUS_MAX_PX]).toEqual([6, 0, 16]);
  });
  it("clamp the margin and the corners into Settings' ranges, anything but a number the default", () => {
    const low = parseSettings('{"tabMargin": 0, "tabCornerRadius": -1}');
    expect([low.tabMargin, low.tabCornerRadius]).toEqual([1, 0]);
    const high = parseSettings('{"tabMargin": 9, "tabCornerRadius": 17}');
    expect([high.tabMargin, high.tabCornerRadius]).toEqual([8, 16]);
    const within = parseSettings('{"tabMargin": 7, "tabCornerRadius": 12}');
    expect([within.tabMargin, within.tabCornerRadius]).toEqual([7, 12]);
    const odd = parseSettings('{"tabMargin": "wide", "tabCornerRadius": null}');
    expect([odd.tabMargin, odd.tabCornerRadius]).toEqual([4, 6]);
  });
  it('make the strip the tab and the margin above it', () => {
    expect(tabStripHeight(9, 6, 1)).toBe(28);
    expect(tabStripHeight(9, 6, 8)).toBe(35);
    expect(tabStripHeight(9, 6, TAB_MARGIN_DEFAULT_PX)).toBe(tabStripHeight(9, 6));
  });
  it('fit the close button in the shell line, or with none in the tab', () => {
    expect(closeButtonSize(24)).toBe(16);
    expect(closeButtonSize(8)).toBeCloseTo(8 * 4 / 3 * 1.2);
    expect(closeButtonSize(8)).toBeLessThan(16);
    // No shell line: the tab within its padding, 16 px at most (the default title's), 5 px with no lines.
    expect(closeButtonSize(0, 11)).toBe(16);
    expect(closeButtonSize(0, 4)).toBe(tabHeight(4, 0) - 3);
    expect(closeButtonSize(0, 0)).toBe(5);
  });
  it('are 8 px tall at the least, as with neither line', () => {
    expect(tabHeight(0, 0)).toBe(8);
    expect(tabHeight(0, 1)).toBe(8);
    expect(tabStripHeight(0, 0)).toBe(12);
  });
  it('are tokens the CSS takes, and size 0 hides the title or the shell line', () => {
    const root = document.createElement('div');
    const look = { tabMargin: 4, tabCornerRadius: 6 };
    expect(applyTabLook({ tabTitleSizePt: 0, tabShellSizePt: 10, tabWidth: 64, ...look }, root)).toBe(tabStripHeight(0, 10));
    expect(root.classList.contains('tp-tab-no-title')).toBe(true);
    expect(root.classList.contains('tp-tab-no-shell')).toBe(false);
    expect(root.style.getPropertyValue('--tp-tab-width')).toBe('64px');
    expect(root.style.getPropertyValue('--tp-tab-shell-size')).toBe('10pt');
    // Shell size 0: no shell line, the close button the title line's 16 px.
    applyTabLook({ tabTitleSizePt: 11, tabShellSizePt: 0, tabWidth: 256, ...look }, root);
    expect(root.classList.contains('tp-tab-no-shell')).toBe(true);
    expect(root.style.getPropertyValue('--tp-tab-close-size')).toBe('16px');
    applyTabLook({ tabTitleSizePt: 11, tabShellSizePt: 8, tabWidth: 128, ...look }, root);
    expect(root.classList.contains('tp-tab-no-title')).toBe(false);
  });
  it('set the margin and the corners as tokens, the strip following the margin', () => {
    const root = document.createElement('div');
    expect(applyTabLook({ tabTitleSizePt: 9, tabShellSizePt: 6, tabWidth: 128, tabMargin: 4, tabCornerRadius: 6 }, root)).toBe(31);
    expect(root.style.getPropertyValue('--tp-tab-gap')).toBe('4px');
    expect(root.style.getPropertyValue('--tp-tab-radius')).toBe('6px');
    expect(applyTabLook({ tabTitleSizePt: 9, tabShellSizePt: 6, tabWidth: 128, tabMargin: 8, tabCornerRadius: 0 }, root)).toBe(35);
    expect(root.style.getPropertyValue('--tp-tab-gap')).toBe('8px');
    expect(root.style.getPropertyValue('--tp-tab-radius')).toBe('0px');
  });
});

describe('the strip\'s height', () => {
  it('is the tabs\' in Termpaper\'s frame and Linux\'s, never less than the system\'s caption buttons on Windows or the Mac\'s title bar', () => {
    const root = document.createElement('div');
    setFrame({ mode: 'termpaper' }, root);
    setTabStripHeight(tabStripHeight(16, 12), root);
    expect(stripHeightNow()).toBe(tabStripHeight(16, 12));
    expect(root.style.getPropertyValue('--tp-strip-height')).toBe(`${tabStripHeight(16, 12)}px`);
    setTabStripHeight(tabStripHeight(0, 8), root);
    expect(stripHeightNow()).toBe(tabStripHeight(0, 8));
    setFrame({ mode: 'system', platform: 'linux', stripHeight: 36 }, root);
    expect(stripHeightNow()).toBe(tabStripHeight(0, 8));
    for (const platform of ['windows', 'macos']) {
      setFrame({ mode: 'system', platform, stripHeight: 36 }, root);
      expect(stripHeightNow()).toBe(36);
      setTabStripHeight(50, root);
      expect(stripHeightNow()).toBe(50);
      setTabStripHeight(tabStripHeight(0, 8), root);
    }
    setFrame({ mode: 'termpaper' }, root);
    setTabStripHeight(36, root);
  });
});
