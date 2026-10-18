/**
 * Termpaper canvas mode (RFC 9.4, 9.7): binds printed cells to textures.
 */
import { IBuffer } from 'common/buffer/Types';
import { IAttributeData, IBufferLine } from 'common/Types';
import { Attributes } from 'common/buffer/Constants';
import { DrawMask, IDrawPen } from 'common/canvas/Types';

interface IAnchor {
  /** Absolute buffer line of the anchor, lowered as lines are trimmed. */
  line: number;
  /** Logical column of the anchor (RFC 9.7.3). */
  col: number;
  /** Hard line moves from the anchor to `cacheLine`, so each print counts only new lines. */
  cacheLine: number;
  cacheRows: number;
}

/** The soft wraps before the last line `_logicalCol` was asked about, so the next line counts one more. */
interface IWrapCache {
  buffer: IBuffer;
  line: IBufferLine;
  /** Absolute line, lowered as lines are trimmed. */
  y: number;
  cols: number;
  wraps: number;
}

interface ISnapshot {
  pen: IDrawPen | null;
  anchor: IAnchor | null;
}

export class DrawPen {
  private _pen: IDrawPen | null = null;
  private _anchor: IAnchor | null = null;
  private readonly _saved = new Map<IBuffer, ISnapshot>();
  private _wraps: IWrapCache | null = null;

  public get pen(): IDrawPen | null {
    return this._pen;
  }

  /** Set or clear the pen. The anchor is the next cell printed (RFC 9.4). */
  public set(pen: IDrawPen | null): void {
    this._pen = pen;
    this._anchor = null;
  }

  /** RIS, a buffer switch: no pen, and no saved pen to restore. */
  public reset(): void {
    this.set(null);
    this._saved.clear();
  }

  /** DECSC and SCOSC save the pen with the other cursor attributes. */
  public save(buffer: IBuffer): void {
    this._saved.set(buffer, { pen: this._pen, anchor: this._anchor && { ...this._anchor } });
  }

  /** DECRC and SCORC restore it; with nothing saved, there is no pen. */
  public restore(buffer: IBuffer): void {
    const saved = this._saved.get(buffer);
    this._pen = saved ? saved.pen : null;
    this._anchor = saved?.anchor ? { ...saved.anchor } : null;
  }

  /** `amount` lines left the top of `buffer`, the active buffer. */
  public trimmed(buffer: IBuffer, amount: number): void {
    for (const anchor of [this._anchor, this._saved.get(buffer)?.anchor]) {
      if (anchor) {
        anchor.line -= amount;
        anchor.cacheLine -= amount;
      }
    }
    if (this._wraps?.buffer === buffer) this._wraps.y -= amount;
  }

  /**
   * Termpaper canvas mode (RFC 9.7.3): absolute lines `top` to `bottom` of `buffer`,
   * the active buffer, moved by `amount` inside a scroll region (up −1, down +1)
   * without the cursor's absolute line changing. The pen's lines move with them,
   * so the next line printed counts as a line move.
   */
  public regionScrolled(buffer: IBuffer, top: number, bottom: number, amount: number): void {
    const shift = (line: number): number => (line >= top && line <= bottom ? line + amount : line);
    for (const anchor of [this._anchor, this._saved.get(buffer)?.anchor]) {
      if (anchor) {
        anchor.line = shift(anchor.line);
        anchor.cacheLine = shift(anchor.cacheLine);
      }
    }
    if (this._wraps?.buffer === buffer) this._wraps.y = shift(this._wraps.y);
  }

  /** Bind the `width` cells just printed at column `x` of absolute line `y`, as the pen says. */
  public stamp(buffer: IBuffer, line: IBufferLine, y: number, x: number, width: number, code: number, attr: IAttributeData, cols: number): void {
    const pen = this._pen;
    if (!pen) return;
    let handle: number;
    let mask: DrawMask;
    let row = 0;
    let col = 0;
    if (pen.glyph) {
      const glyph = pen.glyph;
      const i = code - glyph.base;
      if (i < 0 || (glyph.count !== undefined && i >= glyph.count) || i >= glyph.handles.length || !glyph.handles[i]) return;
      handle = glyph.handles[i];
      mask = glyph.masks[i];
    } else {
      const logical = this._logicalCol(buffer, y, x, cols);
      if (!this._anchor) this._anchor = { line: y, col: logical, cacheLine: y, cacheRows: 0 };
      row = this._rowsTo(buffer, y) + pen.offset[0];
      col = logical - this._anchor.col + pen.offset[1];
      handle = pen.handle;
      mask = pen.mask;
    }
    if (!maskMatches(mask, attr.bg)) return;
    for (let i = 0; i < width; i++) {
      const ext = attr.extended.clone();
      ext.texHandle = handle;
      ext.texRow = row;
      ext.texCol = col + i;
      line.setCellExtended(x + i, ext);
    }
  }

  /**
   * Column `x` of line `y`, plus the width of the soft-wrapped lines before it in
   * its logical line. The wrap count is cached, so a long logical line costs one
   * step per line instead of a scan back per character, and it keeps counting
   * wrapped lines that were trimmed from the top of the buffer.
   */
  private _logicalCol(buffer: IBuffer, y: number, x: number, cols: number): number {
    const line = buffer.lines.get(y);
    if (!line) return x;
    const cache = this._wraps;
    const valid = cache !== null && cache.buffer === buffer && cache.cols === cols;
    let wraps: number;
    if (!line.isWrapped) {
      wraps = 0;
    } else if (valid && cache.y === y && cache.line === line) {
      wraps = cache.wraps;
    } else if (valid && cache.y === y - 1 && cache.line === buffer.lines.get(y - 1)) {
      wraps = cache.wraps + 1;
    } else {
      wraps = softWraps(buffer, y);
    }
    this._wraps = { buffer, line, y, cols, wraps };
    return x + cols * wraps;
  }

  private _rowsTo(buffer: IBuffer, y: number): number {
    const anchor = this._anchor!;
    if (y !== anchor.cacheLine) {
      anchor.cacheRows += hardLines(buffer, anchor.cacheLine, y);
      anchor.cacheLine = y;
    }
    return anchor.cacheRows;
  }
}

/**
 * Hard line moves from line `from` to line `to`: the lines between them that
 * begin a logical line. Soft wraps do not count (RFC 9.7.3). Lines already
 * trimmed from the buffer count as hard lines.
 */
export function hardLines(buffer: IBuffer, from: number, to: number): number {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  let n = 0;
  for (let y = lo + 1; y <= hi; y++) {
    if (y < 0 || !buffer.lines.get(y)?.isWrapped) n++;
  }
  return to >= from ? n : -n;
}

/** The soft-wrapped lines before line `y` in its logical line, as far as the buffer still holds them. */
export function softWraps(buffer: IBuffer, y: number): number {
  let wraps = 0;
  for (let l = y; l > 0 && buffer.lines.get(l)?.isWrapped; l--) wraps++;
  return wraps;
}

/** The mask test on the cell's stored background attribute (RFC 9.7.1). */
export function maskMatches(mask: DrawMask, bg: number): boolean {
  switch (mask.kind) {
    case 'any':
      return true;
    case 'default':
      return (bg & Attributes.CM_MASK) === Attributes.CM_DEFAULT;
    case 'palette': {
      const mode = bg & Attributes.CM_MASK;
      return (mode === Attributes.CM_P16 || mode === Attributes.CM_P256) && (bg & Attributes.PCOLOR_MASK) === mask.index;
    }
    case 'rgb':
      return (bg & Attributes.CM_MASK) === Attributes.CM_RGB && (bg & Attributes.RGB_MASK) === mask.rgb;
  }
}
