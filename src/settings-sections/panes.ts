/** Settings' Panes section: the pane bar, splits, the mini split, the scroll bar, previous commands and the focused pane's least size. */
import { PANE_BAR_TEXT_MAX_PT, PANE_BAR_TEXT_MIN_PT } from '../layout';
import { MAX_WIDTH_PX, MIN_WIDTH_PX, platformScrollBar } from '../scroll-bar';
import { px, type SectionContext, type SectionLoader } from '../settings-rows';
import { isDragging } from '../slider';

const offOrPercent = (v: number) => (v === 0 ? 'Off' : `${v}%`);

/** Scrollback's choices: a number of rows, or unlimited (settings.ts scrollbackLines). */
const SCROLLBACK_CHOICES = ['1000', '5000', '10000', '50000', '100000', '1000000', 'unlimited'];
const scrollbackLabel = (value: string) => (value === 'unlimited' ? 'Unlimited' : `${Number(value).toLocaleString('en-US')} lines`);

export function buildPanesSection({ rows }: SectionContext): SectionLoader {
  const panes = rows.addGroup('panes', 'Panes');
  // The bar's height follows its text (layout.ts paneHeaderMetrics): 5 pt a 10 px bar, 24 pt a 47 px one.
  rows.addSlider(panes, 'paneBarTextSizePt', 'Pane bar text size', PANE_BAR_TEXT_MIN_PT, PANE_BAR_TEXT_MAX_PT, 1, (v) => `${v} pt`);
  rows.addCheckbox(panes, 'paneHeaderHoverOnly', 'Show pane bar only on hover');
  rows.addCheckbox(panes, 'equalizePanes', 'Equal pane sizes on split/close');
  // Dragging the strip's top edge sets it too, up to a pane's rows less 2 (mini-split.ts).
  rows.addSlider(panes, 'miniSplitRows', 'Mini split rows', 0, 60, 1, (v) => (v === 0 ? 'Off' : `${Math.max(2, v)} rows`));
  // The panes' scroll bar (scroll-bar.ts): each setting is the platform's until set here.
  rows.addSystemCheckbox(panes, 'hideScrollbar', 'Hide scroll bar');
  rows.addSlider(panes, 'scrollbarWidth', 'Scroll bar width', MIN_WIDTH_PX, MAX_WIDTH_PX, 1, px);
  // Scrollback: the newest 10,000 rows in memory, older ones on disk (scrollback-store.ts).
  const scrollback = SCROLLBACK_CHOICES.map((value) => ({ value, label: scrollbackLabel(value) }));
  rows.addSelect(panes, 'scrollbackLines', 'Scrollback', scrollback);
  rows.addHint(panes, 'The most lines of history each pane keeps. The newest 10,000 stay in memory; older lines are kept in a file on disk and read back as you scroll up or find.');
  rows.addCheckbox(panes, 'rememberCommands', 'Remember previous commands');
  rows.addHint(panes, "On: each pane keeps its last 16 commands, from its shell's prompt marks (OSC 133), in the pane menu. Off: none are kept.");
  rows.addSlider(panes, 'focusMinWidth', 'Focused pane min width', 0, 95, 5, offOrPercent);
  rows.addSlider(panes, 'focusMinHeight', 'Focused pane min height', 0, 95, 5, offOrPercent);
  rows.addCheckbox(panes, 'paneShowsTimeModified', 'Show Time Last Modified');

  // Hide scroll bar: the system's value while unset, said so; a button to go back to it once set. The
  // width: its default (12 px on every platform, scrollbar.rs) while unset, said so.
  return (settings) => {
    // A number written in settings.json that is not one of the choices: shown as one.
    if (!scrollback.some((o) => o.value === settings.scrollbackLines)) {
      scrollback.splice(-1, 0, { value: settings.scrollbackLines, label: scrollbackLabel(settings.scrollbackLines) });
      const select = rows.selects.scrollbackLines;
      const option = document.createElement('option');
      option.value = settings.scrollbackLines;
      option.textContent = scrollbackLabel(settings.scrollbackLines);
      select?.insertBefore(option, select.lastElementChild);
      if (select) select.value = settings.scrollbackLines;
    }
    const system = platformScrollBar();
    const hide = rows.controls.hideScrollbar;
    if (hide) hide.checked = settings.hideScrollbar ?? system.hide;
    const hideSystem = rows.systemButtons.hideScrollbar;
    if (hideSystem) {
      hideSystem.textContent = settings.hideScrollbar === undefined ? 'System' : `System: ${system.hide ? 'On' : 'Off'}`;
      hideSystem.disabled = settings.hideScrollbar === undefined;
    }
    const width = rows.labels.scrollbarWidth;
    if (width && settings.scrollbarWidth === undefined && !(rows.controls.scrollbarWidth && isDragging(rows.controls.scrollbarWidth))) {
      width.textContent += ' (default)';
    }
  };
}
