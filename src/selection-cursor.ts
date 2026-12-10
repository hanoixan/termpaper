/**
 * A pane's selection cursor: a cursor of its own over the screen and the scrollback, moved with the arrows,
 * Page Up and Down, Home and End (Ctrl+Home and Ctrl+End for the buffer's top and bottom), that selects as it
 * moves with Shift held (a run of text) or Shift+Ctrl held (a rectangle). A mouse Ctrl+drag (Option+Cmd+drag
 * on the Mac) makes a rectangle too (pane-wiring.ts, `startMouseRect`). xterm's own cursor stays at the prompt
 * meanwhile; the program gets no key until Esc.
 *
 * A rectangle is not xterm's selection (which is a run of text): it is drawn here, one box per row, and copied
 * by `getRectText`.
 */
import type { Terminal } from '@xterm/xterm';
import { cellMetrics } from './cell-metrics';
import { copyText } from './clipboard';

const NAV_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];

/**
 * Where the selection cursor goes after the end of a row's text: just past it, but never off the row (a full
 * row's text ends at its last cell).
 * @internal Exported for its tests.
 */
export function afterText(text: string, cols: number): number {
  return Math.max(0, Math.min(text.length, cols - 1));
}

export class SelectionCursor {
  private on = false;
  private cursorCol = 0;
  private cursorRow = 0;
  private anchorCol: number | null = null;
  private anchorRow: number | null = null;
  /** The cursor's box over xterm's screen (none for a mouse rectangle). */
  private overlay: HTMLElement | null = null;
  /** While on: the terminal's scroll, render and resize. */
  private watching: { dispose(): void }[] = [];
  private rectMode = false;
  private rectBoxes: HTMLElement[] = [];
  private screenEl: Element | null = null;

  constructor(private readonly terminal: Terminal, private readonly container: HTMLElement) {}

  get active(): boolean { return this.on; }

  enter(): void {
    if (this.on) return;
    const buf = this.terminal.buffer.active;
    this.cursorRow = buf.viewportY + buf.cursorY;
    this.cursorCol = buf.cursorX;

    // The cursor is a box over xterm's screen, not xterm's own cursor, which stays at the prompt.
    const screen = this.container.querySelector('.xterm-screen');
    this.screenEl = screen;
    if (screen) {
      const el = document.createElement('div');
      el.className = 'selection-cursor';
      screen.appendChild(el);
      this.overlay = el;
    }
    this.watch();

    // A selection made before starts nothing here.
    this.anchorCol = null;
    this.anchorRow = null;
    this.rectMode = false;
    this.clearRectBoxes();
    this.terminal.clearSelection();
    this.reposition();
  }

  /** On, following the terminal's scroll and render; off at its resize (the rows move under the cursor). */
  private watch(): void {
    this.on = true;
    this.watching = [
      this.terminal.onScroll(() => this.reposition()),
      this.terminal.onRender(() => this.reposition()),
      this.terminal.onResize(() => this.exit()),
    ];
  }

  /** Off, back at the bottom; a selection made stays, to be copied. */
  exit(): void {
    if (!this.on) return;
    this.on = false;
    this.overlay?.remove();
    this.overlay = null;
    this.clearRectBoxes();
    this.rectMode = false;
    this.screenEl = null;
    for (const d of this.watching) d.dispose();
    this.watching = [];
    this.anchorCol = null;
    this.anchorRow = null;
    this.terminal.scrollToBottom();
  }

  /** A key while on: true when it was taken here (every key is, but Ctrl+C with no rectangle: the terminal's copy). */
  handleKey(event: KeyboardEvent): boolean {
    if (event.type !== 'keydown') return true;
    const key = event.key;
    if (key === 'Escape') {
      this.exit();
      return true;
    }
    if (event.ctrlKey && (key === 'c' || key === 'C')) {
      const rectText = this.getRectText();
      if (rectText === null) return false;
      copyText(rectText);
      return true;
    }
    // Any other key is held from the program while the cursor is on.
    if (!NAV_KEYS.includes(key)) return true;

    const buf = this.terminal.buffer.active;
    const cols = this.terminal.cols;
    const maxRow = buf.baseY + this.terminal.rows - 1;
    if (event.shiftKey) {
      // Shift+Ctrl: a rectangle; Shift alone: a run of text. The anchor is where the cursor was.
      this.rectMode = event.ctrlKey;
      if (!this.rectMode) this.clearRectBoxes();
      if (this.anchorCol === null) {
        this.anchorCol = this.cursorCol;
        this.anchorRow = this.cursorRow;
      }
    } else {
      this.anchorCol = null;
      this.anchorRow = null;
      this.rectMode = false;
      this.clearRectBoxes();
      this.terminal.clearSelection();
    }
    const textEnd = (row: number) => {
      const line = buf.getLine(row);
      return line ? afterText(line.translateToString(true), cols) : 0;
    };

    switch (key) {
      case 'ArrowLeft':
        if (this.cursorCol > 0) this.cursorCol--;
        else if (this.cursorRow > 0) this.cursorCol = textEnd(--this.cursorRow);
        break;
      case 'ArrowRight':
        if (this.cursorCol < cols - 1) this.cursorCol++;
        else if (this.cursorRow < maxRow) {
          this.cursorRow++;
          this.cursorCol = 0;
        }
        break;
      case 'ArrowUp':
        this.cursorRow = Math.max(0, this.cursorRow - 1);
        break;
      case 'ArrowDown':
        this.cursorRow = Math.min(maxRow, this.cursorRow + 1);
        break;
      case 'PageUp':
        this.cursorRow = Math.max(0, this.cursorRow - this.terminal.rows);
        break;
      case 'PageDown':
        this.cursorRow = Math.min(maxRow, this.cursorRow + this.terminal.rows);
        break;
      case 'Home':
        if (event.ctrlKey) this.cursorRow = 0;
        this.cursorCol = 0;
        break;
      case 'End':
        if (event.ctrlKey) {
          this.cursorRow = maxRow;
          this.cursorCol = 0;
        } else this.cursorCol = textEnd(this.cursorRow);
        break;
    }
    this.ensureVisible();
    this.updateSelection();
    this.reposition();
    return true;
  }

  private ensureVisible(): void {
    const vp = this.terminal.buffer.active.viewportY;
    if (this.cursorRow < vp) this.terminal.scrollToLine(this.cursorRow);
    else if (this.cursorRow >= vp + this.terminal.rows) this.terminal.scrollToLine(this.cursorRow - this.terminal.rows + 1);
  }

  private updateSelection(): void {
    if (this.anchorCol === null || this.anchorRow === null) {
      this.terminal.clearSelection();
      this.clearRectBoxes();
      return;
    }
    if (this.rectMode) {
      this.terminal.clearSelection();
      this.updateRectBoxes();
      return;
    }
    this.clearRectBoxes();
    let [startCol, startRow, endCol, endRow] = [this.anchorCol, this.anchorRow, this.cursorCol, this.cursorRow];
    if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
      [startCol, startRow, endCol, endRow] = [endCol, endRow, startCol, startRow];
    }
    const cols = this.terminal.cols;
    const length = startRow === endRow ? endCol - startCol + 1 : (cols - startCol) + (endRow - startRow - 1) * cols + endCol + 1;
    this.terminal.select(startCol, startRow, length);
  }

  /** The cursor's box (and a rectangle's) where the cursor's cell is now in the viewport. */
  private reposition(): void {
    if (this.rectMode && this.anchorCol !== null) this.updateRectBoxes();
    if (!this.overlay) return;
    const dims = cellMetrics(this.terminal);
    const viewportRow = this.cursorRow - this.terminal.buffer.active.viewportY;
    if (!dims || viewportRow < 0 || viewportRow >= this.terminal.rows) {
      this.overlay.style.display = 'none';
      return;
    }
    Object.assign(this.overlay.style, {
      left: `${this.cursorCol * dims.width}px`,
      top: `${viewportRow * dims.height}px`,
      width: `${dims.width}px`,
      height: `${dims.height}px`,
      display: 'block',
    });
  }

  // A rectangle from the mouse.

  /** A rectangle starts at (`col`, `row`), a buffer row: on, with no cursor box. */
  startMouseRect(col: number, row: number): void {
    this.rectMode = true;
    this.anchorCol = col;
    this.anchorRow = row;
    this.cursorCol = col;
    this.cursorRow = row;
    this.screenEl ??= this.container.querySelector('.xterm-screen');
    if (!this.on) this.watch();
    this.updateRectBoxes();
  }

  updateMouseRect(col: number, row: number): void {
    this.cursorCol = col;
    this.cursorRow = row;
    this.updateRectBoxes();
  }

  /** The drag ended: the rectangle stays, shown, to be copied. */
  finishMouseRect(): void {}

  /** The rectangle's text, its rows a line each; null with no rectangle. */
  getRectText(): string | null {
    if (!this.rectMode || this.anchorCol === null || this.anchorRow === null) return null;
    const buf = this.terminal.buffer.active;
    const minCol = Math.min(this.anchorCol, this.cursorCol);
    const maxCol = Math.max(this.anchorCol, this.cursorCol);
    const minRow = Math.min(this.anchorRow, this.cursorRow);
    const maxRow = Math.max(this.anchorRow, this.cursorRow);
    const lines: string[] = [];
    for (let row = minRow; row <= maxRow; row++) {
      lines.push(buf.getLine(row)?.translateToString(false, minCol, maxCol + 1) ?? '');
    }
    return lines.join('\n');
  }

  private clearRectBoxes(): void {
    for (const el of this.rectBoxes) el.remove();
    this.rectBoxes = [];
  }

  /** A box for each of the rectangle's rows in the viewport. */
  private updateRectBoxes(): void {
    this.clearRectBoxes();
    if (this.anchorCol === null || this.anchorRow === null) return;
    const screen = this.screenEl ?? this.container.querySelector('.xterm-screen');
    const dims = cellMetrics(this.terminal);
    if (!screen || !dims) return;
    const minCol = Math.min(this.anchorCol, this.cursorCol);
    const maxCol = Math.max(this.anchorCol, this.cursorCol);
    const minRow = Math.min(this.anchorRow, this.cursorRow);
    const maxRow = Math.max(this.anchorRow, this.cursorRow);
    const top = this.terminal.buffer.active.viewportY;
    for (let row = Math.max(minRow, top); row <= Math.min(maxRow, top + this.terminal.rows - 1); row++) {
      const el = document.createElement('div');
      el.className = 'selection-rect';
      Object.assign(el.style, {
        left: `${minCol * dims.width}px`,
        top: `${(row - top) * dims.height}px`,
        width: `${(maxCol - minCol + 1) * dims.width}px`,
        height: `${dims.height}px`,
      });
      screen.appendChild(el);
      this.rectBoxes.push(el);
    }
  }

  dispose(): void {
    this.exit();
  }
}
