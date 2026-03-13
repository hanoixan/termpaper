import { Terminal } from '@xterm/xterm';

export class SelectionCursor {
  private _active = false;
  private _cursorCol = 0;
  private _cursorRow = 0;
  private _anchorCol: number | null = null;
  private _anchorRow: number | null = null;
  private _overlayEl: HTMLElement | null = null;
  private _scrollDisposable: { dispose(): void } | null = null;
  private _renderDisposable: { dispose(): void } | null = null;
  private _resizeDisposable: { dispose(): void } | null = null;
  private _rectMode = false;
  private _rectHighlights: HTMLElement[] = [];
  private _screenEl: Element | null = null;

  private terminal: Terminal;
  private container: HTMLElement;

  get active(): boolean { return this._active; }

  constructor(terminal: Terminal, container: HTMLElement) {
    this.terminal = terminal;
    this.container = container;
  }

  enter(): void {
    if (this._active) return;
    this._active = true;

    const buf = this.terminal.buffer.active;
    this._cursorRow = buf.viewportY + buf.cursorY;
    this._cursorCol = buf.cursorX;

    // Create overlay cursor
    const screen = this.container.querySelector('.xterm-screen');
    this._screenEl = screen;
    if (screen) {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;box-sizing:border-box;border:2px solid yellow;pointer-events:none;z-index:15;';
      screen.appendChild(el);
      this._overlayEl = el;
    }

    // Subscribe to terminal events
    this._scrollDisposable = this.terminal.onScroll(() => this._repositionOverlay());
    this._renderDisposable = this.terminal.onRender(() => this._repositionOverlay());
    this._resizeDisposable = this.terminal.onResize(() => this.exit());

    // Clear any existing selection and anchor
    this._anchorCol = null;
    this._anchorRow = null;
    this._rectMode = false;
    this._clearRectHighlights();
    this.terminal.clearSelection();

    this._repositionOverlay();
  }

  exit(): void {
    if (!this._active) return;
    this._active = false;

    if (this._overlayEl) {
      this._overlayEl.remove();
      this._overlayEl = null;
    }

    this._clearRectHighlights();
    this._rectMode = false;
    this._screenEl = null;

    this._scrollDisposable?.dispose();
    this._renderDisposable?.dispose();
    this._resizeDisposable?.dispose();
    this._scrollDisposable = null;
    this._renderDisposable = null;
    this._resizeDisposable = null;

    this._anchorCol = null;
    this._anchorRow = null;

    this.terminal.scrollToBottom();
    // Keep any selection intact for Ctrl+C copying
  }

  handleKey(event: KeyboardEvent): boolean {
    if (event.type !== 'keydown') return true;

    const key = event.key;

    if (key === 'Escape') {
      this.exit();
      return true;
    }

    // Ctrl+C: copy rectangle text if in rect mode, otherwise let terminal handle it
    if (event.ctrlKey && (key === 'c' || key === 'C')) {
      const rectText = this.getRectText();
      if (rectText !== null) {
        navigator.clipboard.writeText(rectText).catch(() => {});
        return true;
      }
      return false;
    }

    const buf = this.terminal.buffer.active;
    const cols = this.terminal.cols;
    const maxRow = buf.baseY + this.terminal.rows - 1;

    // Determine if this is a navigation key
    const isNav = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
      'PageUp', 'PageDown', 'Home', 'End'].includes(key);

    if (isNav) {
      // Shift handling: set anchor before movement
      if (event.shiftKey && event.ctrlKey) {
        // Shift+Ctrl → rectangle selection mode
        this._rectMode = true;
        if (this._anchorCol === null) {
          this._anchorCol = this._cursorCol;
          this._anchorRow = this._cursorRow;
        }
      } else if (event.shiftKey) {
        // Shift only → linear selection mode
        this._rectMode = false;
        this._clearRectHighlights();
        if (this._anchorCol === null) {
          this._anchorCol = this._cursorCol;
          this._anchorRow = this._cursorRow;
        }
      } else {
        this._anchorCol = null;
        this._anchorRow = null;
        this._rectMode = false;
        this._clearRectHighlights();
        this.terminal.clearSelection();
      }

      // Movement
      switch (key) {
        case 'ArrowLeft':
          this._cursorCol--;
          if (this._cursorCol < 0) {
            if (this._cursorRow > 0) {
              this._cursorRow--;
              const line = buf.getLine(this._cursorRow);
              this._cursorCol = line ? line.translateToString(true).length : cols - 1;
            } else {
              this._cursorCol = 0;
            }
          }
          break;
        case 'ArrowRight':
          this._cursorCol++;
          if (this._cursorCol >= cols) {
            if (this._cursorRow < maxRow) {
              this._cursorRow++;
              this._cursorCol = 0;
            } else {
              this._cursorCol = cols - 1;
            }
          }
          break;
        case 'ArrowUp':
          this._cursorRow = Math.max(0, this._cursorRow - 1);
          break;
        case 'ArrowDown':
          this._cursorRow = Math.min(maxRow, this._cursorRow + 1);
          break;
        case 'PageUp':
          this._cursorRow = Math.max(0, this._cursorRow - this.terminal.rows);
          break;
        case 'PageDown':
          this._cursorRow = Math.min(maxRow, this._cursorRow + this.terminal.rows);
          break;
        case 'Home':
          if (event.ctrlKey) {
            this._cursorRow = 0;
            this._cursorCol = 0;
          } else {
            this._cursorCol = 0;
          }
          break;
        case 'End':
          if (event.ctrlKey) {
            this._cursorRow = maxRow;
            this._cursorCol = 0;
          } else {
            const line = buf.getLine(this._cursorRow);
            this._cursorCol = line ? line.translateToString(true).length : 0;
          }
          break;
      }

      this._ensureVisible();
      this._updateSelection();
      this._repositionOverlay();
      return true;
    }

    // Block all other keys while in mode
    return true;
  }

  private _ensureVisible(): void {
    const buf = this.terminal.buffer.active;
    const vp = buf.viewportY;
    if (this._cursorRow < vp) {
      this.terminal.scrollToLine(this._cursorRow);
    } else if (this._cursorRow >= vp + this.terminal.rows) {
      this.terminal.scrollToLine(this._cursorRow - this.terminal.rows + 1);
    }
  }

  private _updateSelection(): void {
    if (this._anchorCol !== null && this._anchorRow !== null) {
      if (this._rectMode) {
        this.terminal.clearSelection();
        this._updateRectHighlights();
        return;
      }

      // Linear selection
      this._clearRectHighlights();

      let startCol = this._anchorCol;
      let startRow = this._anchorRow;
      let endCol = this._cursorCol;
      let endRow = this._cursorRow;

      // Normalize so start <= end
      if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
        [startCol, startRow, endCol, endRow] = [endCol, endRow, startCol, startRow];
      }

      const cols = this.terminal.cols;
      if (startRow === endRow) {
        this.terminal.select(startCol, startRow, endCol - startCol + 1);
      } else {
        const length = (cols - startCol) + (endRow - startRow - 1) * cols + endCol + 1;
        this.terminal.select(startCol, startRow, length);
      }
    } else {
      this.terminal.clearSelection();
      this._clearRectHighlights();
    }
  }

  private _repositionOverlay(): void {
    // Refresh rect highlights on scroll/render
    if (this._rectMode && this._anchorCol !== null) {
      this._updateRectHighlights();
    }

    if (!this._overlayEl) return;

    const dims = (this.terminal as any)?._core?._renderService?.dimensions?.css?.cell;
    if (!dims) {
      this._overlayEl.style.display = 'none';
      return;
    }

    const buf = this.terminal.buffer.active;
    const viewportRow = this._cursorRow - buf.viewportY;

    if (viewportRow < 0 || viewportRow >= this.terminal.rows) {
      this._overlayEl.style.display = 'none';
    } else {
      this._overlayEl.style.left = `${this._cursorCol * dims.width}px`;
      this._overlayEl.style.top = `${viewportRow * dims.height}px`;
      this._overlayEl.style.width = `${dims.width}px`;
      this._overlayEl.style.height = `${dims.height}px`;
      this._overlayEl.style.display = 'block';
    }
  }

  // -- Rectangle selection: mouse-driven API --

  startMouseRect(col: number, row: number): void {
    this._rectMode = true;
    this._anchorCol = col;
    this._anchorRow = row;
    this._cursorCol = col;
    this._cursorRow = row;

    if (!this._screenEl) {
      this._screenEl = this.container.querySelector('.xterm-screen');
    }

    // Lightweight active state for mouse rect (no yellow cursor overlay)
    if (!this._active) {
      this._active = true;
      this._scrollDisposable = this.terminal.onScroll(() => this._repositionOverlay());
      this._renderDisposable = this.terminal.onRender(() => this._repositionOverlay());
      this._resizeDisposable = this.terminal.onResize(() => this.exit());
    }

    this._updateRectHighlights();
  }

  updateMouseRect(col: number, row: number): void {
    this._cursorCol = col;
    this._cursorRow = row;
    this._updateRectHighlights();
  }

  finishMouseRect(): void {
    // Keep highlights and rect state so Ctrl+C can copy
  }

  getRectText(): string | null {
    if (!this._rectMode || this._anchorCol === null || this._anchorRow === null) {
      return null;
    }

    const buf = this.terminal.buffer.active;
    const minCol = Math.min(this._anchorCol, this._cursorCol);
    const maxCol = Math.max(this._anchorCol, this._cursorCol);
    const minRow = Math.min(this._anchorRow, this._cursorRow);
    const maxRow = Math.max(this._anchorRow, this._cursorRow);

    const lines: string[] = [];
    for (let row = minRow; row <= maxRow; row++) {
      const line = buf.getLine(row);
      if (line) {
        lines.push(line.translateToString(false, minCol, maxCol + 1));
      } else {
        lines.push('');
      }
    }
    return lines.join('\n');
  }

  // -- Rectangle highlight rendering --

  private _clearRectHighlights(): void {
    for (const el of this._rectHighlights) {
      el.remove();
    }
    this._rectHighlights = [];
  }

  private _updateRectHighlights(): void {
    this._clearRectHighlights();

    const screen = this._screenEl || this.container.querySelector('.xterm-screen');
    if (!screen) return;

    const dims = (this.terminal as any)?._core?._renderService?.dimensions?.css?.cell;
    if (!dims) return;

    const buf = this.terminal.buffer.active;
    const minCol = Math.min(this._anchorCol!, this._cursorCol);
    const maxCol = Math.max(this._anchorCol!, this._cursorCol);
    const minRow = Math.min(this._anchorRow!, this._cursorRow);
    const maxRow = Math.max(this._anchorRow!, this._cursorRow);

    const vpTop = buf.viewportY;
    const vpBottom = vpTop + this.terminal.rows - 1;

    for (let row = minRow; row <= maxRow; row++) {
      const viewportRow = row - vpTop;
      if (viewportRow < 0 || viewportRow > vpBottom - vpTop) continue;

      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;background:rgba(255,255,0,0.25);pointer-events:none;z-index:14;';
      el.style.left = `${minCol * dims.width}px`;
      el.style.top = `${viewportRow * dims.height}px`;
      el.style.width = `${(maxCol - minCol + 1) * dims.width}px`;
      el.style.height = `${dims.height}px`;
      screen.appendChild(el);
      this._rectHighlights.push(el);
    }
  }

  dispose(): void {
    if (this._active) this.exit();
  }
}
