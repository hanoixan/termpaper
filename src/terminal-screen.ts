/**
 * A pane's screen set from its box (terminal.ts's fit): what fits the box, or, by the pane's rule
 * (screen-rule.ts, Maximize Focused Pane), its screen kept and grown only. A screen larger than its box is
 * laid out whole, its lower-left corner at the box's (class `screen-clipped` on the host): the bottom rows
 * and the leftmost columns show, the top and the right are clipped.
 */
import type { Terminal } from '@xterm/xterm';
import { TEXT_GUTTER_PX } from './scroll-bar';
import { clipped, screenFor, type Dims } from './screen-rule';

/** What `applyScreen` uses of a terminal. */
export type ScreenTerminal = Pick<Terminal, 'cols' | 'rows' | 'element' | 'resize' | 'cellSize'>;

/** How a pane's screen follows its box: fitted to it, or kept (from `base` for its first time, if given). */
export interface ScreenRule {
  fitting: boolean;
  base?: Dims | null;
}

/** Sets `terminal`'s screen for a box `proposed` fits (FitAddon's proposeDimensions), as `rule` says. */
export function applyScreen(terminal: ScreenTerminal, proposed: Dims | undefined, rule: ScreenRule): void {
  if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
  const current = { cols: terminal.cols, rows: terminal.rows };
  const next = screenFor(proposed, rule.base ?? current, rule.fitting);
  if (next.cols !== terminal.cols || next.rows !== terminal.rows) {
    // As FitAddon's fit: a full render after the resize.
    (terminal as { _core?: { _renderService?: { clear(): void } } })._core?._renderService?.clear();
    terminal.resize(next.cols, next.rows);
  }
  place(terminal, clipped(next, proposed));
}

/** The screen laid out whole at the host's lower left (`on`), or fitted to it as usual. */
function place(terminal: ScreenTerminal, on: boolean): void {
  const el = terminal.element;
  const host = el?.parentElement;
  if (!el || !host) return;
  host.classList.toggle('screen-clipped', on);
  const cell = terminal.cellSize()?.css;
  if (!on || !cell) {
    el.style.width = '';
    el.style.height = '';
    return;
  }
  const style = getComputedStyle(el);
  const pad = (side: string) => parseFloat(style.getPropertyValue(`padding-${side}`)) || 0;
  el.style.width = `${terminal.cols * cell.width + pad('left') + pad('right') + TEXT_GUTTER_PX}px`;
  el.style.height = `${terminal.rows * cell.height + pad('top') + pad('bottom')}px`;
}
