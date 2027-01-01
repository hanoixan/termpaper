/** Settings' Tabs section: the tabs' sizes (tab-look.ts: the strip takes its height from the two fonts), and what they do. */
import { px, type SectionContext } from '../settings-rows';
import { MIN_UNFOCUSED_PANE_MAX_PX } from '../settings';
import {
  TAB_MARGIN_MAX_PX, TAB_MARGIN_MIN_PX, TAB_PADDING_MAX_PX, TAB_PADDING_MIN_PX, TAB_RADIUS_MAX_PX, TAB_RADIUS_MIN_PX, TAB_TITLE_MAX_PT,
  TAB_WIDTH_MAX_PX, TAB_WIDTH_MIN_PX,
} from '../tab-look';

export function buildTabsSection({ rows }: SectionContext): void {
  const tabs = rows.addGroup('tabs', 'Tabs');
  rows.addSlider(tabs, 'tabTitleSizePt', 'Tab title size', 0, TAB_TITLE_MAX_PT, 1, (v) => (v === 0 ? 'Off' : `${v} pt`));
  rows.addSlider(tabs, 'tabWidth', 'Tab width', TAB_WIDTH_MIN_PX, TAB_WIDTH_MAX_PX, 1, px);
  // The room above the tabs and left of the first (the strip's height follows), and the tabs' upper corners.
  rows.addSlider(tabs, 'tabMargin', 'Tab margin', TAB_MARGIN_MIN_PX, TAB_MARGIN_MAX_PX, 1, px);
  // Room round each tab's title: the tabs, and the strip, grow with it.
  rows.addSlider(tabs, 'tabPadding', 'Tab padding', TAB_PADDING_MIN_PX, TAB_PADDING_MAX_PX, 1, px);
  rows.addSlider(tabs, 'tabCornerRadius', 'Tab corner round', TAB_RADIUS_MIN_PX, TAB_RADIUS_MAX_PX, 1, px);
  rows.addCheckbox(tabs, 'viewTabOnHover', 'View tab on hover');
  rows.addCheckbox(tabs, 'showTabActivity', 'Show tab activity');
  // The line round a focused tab and the new tab and new window buttons (tab-look.ts).
  rows.addSelect(tabs, 'focusOutlineStyle', 'Focus outline style', [
    { value: 'dotted', label: 'Dotted' },
    { value: 'dashed', label: 'Dashed' },
    { value: 'solid', label: 'Solid' },
  ]);
  rows.addSelect(tabs, 'focusOutlineColor', 'Focus outline color', [
    { value: 'font', label: 'Tab font color' },
    { value: 'custom', label: 'Custom color' },
  ]);
  rows.addColorPicker(tabs, 'focusOutlineCustomColor', 'Focus outline custom color');
  rows.addSelect(tabs, 'spawnBehavior', 'Spawn behavior', [
    { value: 'newWindow', label: 'New Window' },
    { value: 'newTab', label: 'New Tab' },
  ]);
  // A new tab's Maximize Focused Pane (This Tab's link comes here), and what it leaves the other panes.
  rows.addCheckbox(tabs, 'maximizeFocusedPaneByDefault', 'Maximize Focused Pane by Default');
  rows.addSlider(tabs, 'minUnfocusedPaneSize', 'Minimum Unfocused Pane Size', 0, MIN_UNFOCUSED_PANE_MAX_PX, 1, px);
}
