import { describe, expect, it } from 'vitest';
import { middleEllipsis } from '../src/tab-fit';
import {
  applyTabLook, closeButtonSize, TAB_MARGIN_DEFAULT_PX, TAB_MARGIN_MAX_PX, TAB_MARGIN_MIN_PX, TAB_PADDING_DEFAULT_PX, TAB_PADDING_MAX_PX,
  TAB_PADDING_MIN_PX, TAB_RADIUS_DEFAULT_PX, TAB_RADIUS_MAX_PX,
  TAB_RADIUS_MIN_PX, TAB_TITLE_DEFAULT_PT, TAB_TITLE_MAX_PT, tabHeight, tabStripHeight,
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
  it("are 9 pt for the title by default, within Settings' range, and have no shell line's size", () => {
    const s = parseSettings('{}');
    expect([s.tabTitleSizePt, s.tabWidth]).toEqual([9, 128]);
    expect(defaultSetting('tabTitleSizePt')).toBe(9);
    expect(TAB_TITLE_DEFAULT_PT).toBeLessThanOrEqual(TAB_TITLE_MAX_PT);
    // The shell line went, its size with it: a saved value is not taken.
    expect('tabShellSizePt' in s).toBe(false);
    expect('tabShellSizePt' in parseSettings('{"tabShellSizePt": 8}')).toBe(false);
  });
  it('make an 18 px tab in a 22 px strip at the defaults, taller and shorter with the title', () => {
    expect(tabHeight(9)).toBe(18);
    expect(tabStripHeight(9)).toBe(22);
    expect(closeButtonSize(9)).toBe(15);
    expect(tabHeight(11)).toBe(Math.ceil(11 * 4 / 3 * 1.2) + 3);
    expect(tabHeight(16)).toBeGreaterThan(tabHeight(11));
  });
  it('are clamped into Settings\' ranges', () => {
    const s = parseSettings('{"tabTitleSizePt": -3, "tabWidth": 500}');
    expect([s.tabTitleSizePt, s.tabWidth]).toEqual([0, 256]);
    const t = parseSettings('{"tabTitleSizePt": 99, "tabWidth": 3}');
    expect([t.tabTitleSizePt, t.tabWidth]).toEqual([24, 16]);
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
    expect(tabStripHeight(9, 1)).toBe(19);
    expect(tabStripHeight(9, 8)).toBe(26);
    expect(tabStripHeight(9, TAB_MARGIN_DEFAULT_PX)).toBe(tabStripHeight(9));
  });
  it('fit the close button, the glyph and the shell icon in the tab within its padding, 16 px at most', () => {
    expect(closeButtonSize(24)).toBe(16);
    expect(closeButtonSize(11)).toBe(16);
    expect(closeButtonSize(4)).toBe(tabHeight(4) - 3);
    expect(closeButtonSize(0)).toBe(5);
    expect(closeButtonSize()).toBe(closeButtonSize(TAB_TITLE_DEFAULT_PT));
  });
  it('are 8 px tall at the least, as with no title', () => {
    expect(tabHeight(0)).toBe(8);
    expect(tabHeight(1)).toBe(8);
    expect(tabStripHeight(0)).toBe(12);
  });
  it('are tokens the CSS takes, and size 0 hides the title', () => {
    const root = document.createElement('div');
    const look = { tabMargin: 4, tabPadding: 0, tabCornerRadius: 6 };
    expect(applyTabLook({ tabTitleSizePt: 0, tabWidth: 64, ...look }, root)).toBe(tabStripHeight(0));
    expect(root.classList.contains('tp-tab-no-title')).toBe(true);
    expect(root.style.getPropertyValue('--tp-tab-width')).toBe('64px');
    expect(root.style.getPropertyValue('--tp-tab-close-size')).toBe('5px');
    // No shell line's token or class any more.
    expect(root.style.getPropertyValue('--tp-tab-shell-size')).toBe('');
    expect(root.classList.contains('tp-tab-no-shell')).toBe(false);
    applyTabLook({ tabTitleSizePt: 11, tabWidth: 256, ...look }, root);
    expect(root.classList.contains('tp-tab-no-title')).toBe(false);
    expect(root.style.getPropertyValue('--tp-tab-close-size')).toBe('16px');
  });
  it('set the margin and the corners as tokens, the strip following the margin', () => {
    const root = document.createElement('div');
    expect(applyTabLook({ tabTitleSizePt: 9, tabWidth: 128, tabMargin: 4, tabPadding: 0, tabCornerRadius: 6 }, root)).toBe(22);
    expect(root.style.getPropertyValue('--tp-tab-gap')).toBe('4px');
    expect(root.style.getPropertyValue('--tp-tab-radius')).toBe('6px');
    expect(applyTabLook({ tabTitleSizePt: 9, tabWidth: 128, tabMargin: 8, tabPadding: 0, tabCornerRadius: 0 }, root)).toBe(26);
    expect(root.style.getPropertyValue('--tp-tab-gap')).toBe('8px');
    expect(root.style.getPropertyValue('--tp-tab-radius')).toBe('0px');
  });
  it('outline a focused tab by its style and color: solid in the logo orange by default, or in the font color', () => {
    const root = document.createElement('div');
    const look = { tabTitleSizePt: 9, tabWidth: 128, tabMargin: 4, tabPadding: 0, tabCornerRadius: 6 };
    applyTabLook(look, root);
    expect(root.style.getPropertyValue('--tp-tab-focus-style')).toBe('solid');
    expect(root.style.getPropertyValue('--tp-tab-focus-color')).toBe('#FF7659');
    for (const style of ['dotted', 'dashed', 'solid'] as const) {
      applyTabLook({ ...look, focusOutlineStyle: style, focusOutlineColor: 'custom', focusOutlineCustomColor: '#123456' }, root);
      expect(root.style.getPropertyValue('--tp-tab-focus-style')).toBe(style);
      expect(root.style.getPropertyValue('--tp-tab-focus-color')).toBe('#123456');
    }
    applyTabLook({ ...look, focusOutlineStyle: 'dotted', focusOutlineColor: 'font', focusOutlineCustomColor: '#123456' }, root);
    expect(root.style.getPropertyValue('--tp-tab-focus-color')).toBe('var(--tp-chrome-focus)');
  });
  it('keep the outline settings to their choices, anything else the default', () => {
    const d = parseSettings('{}');
    expect([d.focusOutlineStyle, d.focusOutlineColor, d.focusOutlineCustomColor]).toEqual(['solid', 'custom', '#FF7659']);
    const kept = parseSettings('{"focusOutlineStyle":"dashed","focusOutlineColor":"font","focusOutlineCustomColor":"#d26445"}');
    expect([kept.focusOutlineStyle, kept.focusOutlineColor, kept.focusOutlineCustomColor]).toEqual(['dashed', 'font', '#d26445']);
    const bad = parseSettings('{"focusOutlineStyle":"wavy","focusOutlineColor":3,"focusOutlineCustomColor":"red"}');
    expect([bad.focusOutlineStyle, bad.focusOutlineColor, bad.focusOutlineCustomColor]).toEqual(['solid', 'custom', '#FF7659']);
  });
  it("have no padding by default (the tabs as they were), within Settings' range, anything but a number the default", () => {
    expect(parseSettings('{}').tabPadding).toBe(0);
    expect(defaultSetting('tabPadding')).toBe(0);
    expect([TAB_PADDING_DEFAULT_PX, TAB_PADDING_MIN_PX, TAB_PADDING_MAX_PX]).toEqual([0, 0, 12]);
    expect(parseSettings('{"tabPadding": -2}').tabPadding).toBe(0);
    expect(parseSettings('{"tabPadding": 30}').tabPadding).toBe(12);
    expect(parseSettings('{"tabPadding": 5}').tabPadding).toBe(5);
    expect(parseSettings('{"tabPadding": "lots"}').tabPadding).toBe(0);
  });
  it('grow the tab, and the strip with it, by twice the padding; the close button keeps its size', () => {
    expect(tabHeight(9, 0)).toBe(tabHeight(9));
    expect(tabHeight(9, 5)).toBe(tabHeight(9) + 10);
    expect(tabStripHeight(9, 4, 5)).toBe(22 + 10);
    const root = document.createElement('div');
    expect(applyTabLook({ tabTitleSizePt: 9, tabWidth: 128, tabMargin: 4, tabPadding: 5, tabCornerRadius: 6 }, root)).toBe(32);
    expect(root.style.getPropertyValue('--tp-tab-pad')).toBe('5px');
    expect(root.style.getPropertyValue('--tp-tab-close-size')).toBe(`${closeButtonSize(9)}px`);
  });
});

describe('the strip\'s height', () => {
  it('is the tabs\' in Termpaper\'s frame and Linux\'s, never less than the system\'s caption buttons on Windows or the Mac\'s title bar', () => {
    const root = document.createElement('div');
    setFrame({ mode: 'termpaper' }, root);
    setTabStripHeight(tabStripHeight(16), root);
    expect(stripHeightNow()).toBe(tabStripHeight(16));
    expect(root.style.getPropertyValue('--tp-strip-height')).toBe(`${tabStripHeight(16)}px`);
    setTabStripHeight(tabStripHeight(0), root);
    expect(stripHeightNow()).toBe(tabStripHeight(0));
    setFrame({ mode: 'system', platform: 'linux', stripHeight: 36 }, root);
    expect(stripHeightNow()).toBe(tabStripHeight(0));
    for (const platform of ['windows', 'macos']) {
      setFrame({ mode: 'system', platform, stripHeight: 36 }, root);
      expect(stripHeightNow()).toBe(36);
      setTabStripHeight(50, root);
      expect(stripHeightNow()).toBe(50);
      setTabStripHeight(tabStripHeight(0), root);
    }
    setFrame({ mode: 'termpaper' }, root);
    setTabStripHeight(36, root);
  });
});

describe('Maximize Focused Pane by Default and Minimum Unfocused Pane Size', () => {
  it('default to off and 64 px', () => {
    const s = parseSettings('{}');
    expect(s.maximizeFocusedPaneByDefault).toBe(false);
    expect(s.minUnfocusedPaneSize).toBe(64);
  });

  it('keep the size within 0 to 512 px, a size that is no number the default', () => {
    expect(parseSettings('{"minUnfocusedPaneSize": 900}').minUnfocusedPaneSize).toBe(512);
    expect(parseSettings('{"minUnfocusedPaneSize": -3}').minUnfocusedPaneSize).toBe(0);
    expect(parseSettings('{"minUnfocusedPaneSize": "x"}').minUnfocusedPaneSize).toBe(64);
  });
});
