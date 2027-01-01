/**
 * A pane's screen set from its box (terminal.ts's fit): what fits the box, or, by the pane's rule
 * (screen-rule.ts, Maximize Focused Pane), its screen kept and grown only. A screen larger than its box is
 * laid out whole (class `screen-clipped` on the host), placed so its lowest text is at the box's bottom and
 * at least 6 characters of it in view (screen-rule.ts `clipAnchor`); placed again as its text changes
 * (`replaceClipped`, terminal.ts).
 */
import type { Terminal } from '@xterm/xterm';
import { TEXT_GUTTER_PX } from './scroll-bar';
import { clipAnchor, clipped, screenFor, type AnchorRow, type Dims } from './screen-rule';

/** What `applyScreen` uses of a terminal. */
export type ScreenTerminal = Pick<Terminal, 'cols' | 'rows' | 'element' | 'resize' | 'cellSize'> & {
  readonly buffer: { readonly active: { readonly baseY: number; getLine(y: number): { translateToString(trimRight?: boolean): string; getCell(x: number): { getChars(): string; getWidth(): number } | undefined } | undefined } };
};

/** Each terminal's last box (`proposed`), for `replaceClipped`; and its clipped screen's offset in px. */
const boxes = new WeakMap<ScreenTerminal, Dims>();
const offsets = new WeakMap<ScreenTerminal, { x: number; y: number }>();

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
  boxes.set(terminal, proposed);
  place(terminal, proposed);
}

/** A clipped screen placed again for its text now (its output changed): nothing for one that fits its box. */
export function replaceClipped(terminal: ScreenTerminal): void {
  const box = boxes.get(terminal);
  if (box && terminal.element?.parentElement?.classList.contains('screen-clipped')) place(terminal, box);
}

/** How far a clipped screen is moved left (`x`) and down (`y`) past its box's lower left, in px; 0 for one that fits. */
export function clipOffsetPx(terminal: ScreenTerminal): { x: number; y: number } {
  return offsets.get(terminal) ?? { x: 0, y: 0 };
}

/**
 * The screen's rows as `clipAnchor` reads them, its lowest row with text found by its text alone: that row's
 * cells (a wide character's second cell null), every other row empty. Read at each frame of a clipped pane's
 * output, so the rest of the screen is not read cell by cell.
 */
function screenRows(terminal: ScreenTerminal): AnchorRow[] {
  const buffer = terminal.buffer.active;
  const rows: AnchorRow[] = Array.from({ length: terminal.rows }, () => []);
  for (let y = terminal.rows - 1; y >= 0; y--) {
    const line = buffer.getLine(buffer.baseY + y);
    if (!line?.translateToString(true).trim()) continue;
    rows[y] = Array.from({ length: terminal.cols }, (_, x) => {
      const cell = line.getCell(x);
      return cell && cell.getWidth() === 0 ? null : cell?.getChars() ?? '';
    });
    break;
  }
  return rows;
}

/** The screen laid out whole in the host, anchored at its lowest text, when larger than `box`; or fitted to it as usual. */
function place(terminal: ScreenTerminal, box: Dims): void {
  const el = terminal.element;
  const host = el?.parentElement;
  if (!el || !host) return;
  const screen = { cols: terminal.cols, rows: terminal.rows };
  const on = clipped(screen, box);
  host.classList.toggle('screen-clipped', on);
  const cell = terminal.cellSize()?.css;
  if (!on || !cell) {
    el.style.width = '';
    el.style.height = '';
    el.style.bottom = '';
    el.style.left = '';
    offsets.delete(terminal);
    return;
  }
  const style = getComputedStyle(el);
  const pad = (side: string) => parseFloat(style.getPropertyValue(`padding-${side}`)) || 0;
  const width = terminal.cols * cell.width + pad('left') + pad('right') + TEXT_GUTTER_PX;
  const height = terminal.rows * cell.height + pad('top') + pad('bottom');
  el.style.width = `${width}px`;
  el.style.height = `${height}px`;
  const { rowsBelow, colsLeft } = clipAnchor(screenRows(terminal), screen, box);
  // Never past the screen's own edges in px: the box is mostly a part of a cell larger than its whole cells,
  // and no blank may show above the first row or right of the last column.
  const offset = {
    x: Math.min(colsLeft * cell.width, Math.max(0, width - host.clientWidth)),
    y: Math.min(rowsBelow * cell.height, Math.max(0, height - host.clientHeight)),
  };
  offsets.set(terminal, offset);
  el.style.bottom = `${-offset.y}px`;
  el.style.left = `${-offset.x}px`;
}
