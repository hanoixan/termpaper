/**
 * The activity glyph on a pane's bar and on its tab: a braille pattern computed from the text on the
 * pane's screen (the user's design, 2026-11-09; reference/designs/native-window-look.md, decision 18).
 *
 * The screen is H rows by C columns; Hd4 is H / 4 and W is C / 2, both truncated. Each of the pattern's
 * 2 x 4 dots, X = 0..1 from the left and Y = 0..3 from the bottom, stands for a rectangle of the screen's
 * text: columns [X * W, (X + 1) * W), and rows counted upward from the screen's bottom row (0), where n
 * is the pane's row counter (the lines it has scrolled up, modulo Hd4): Y = 0 rows 0 to n, Y = 1 rows
 * n + 1 to n + Hd4, Y = 2 the next Hd4, Y = 3 the next, each inclusive. The bottom dots always stand for
 * the bottom lines, and the grid's top row, n + 3 * Hd4, is at most 4 * Hd4 - 1, on the screen: no row
 * above it is read (the scrollback rows of an earlier rule, rows [Y * Hd4 + n, (Y + 1) * Hd4 + n), are
 * gone with it; the user, 2026-11-10). A dot
 * with non-whitespace characters in its rectangle is on when the sum of their character codes, plus its
 * X and Y, plus the pane's flipflop, is odd; a dot with none is off, so an empty screen shows U+2800. The
 * flipflop (0 or 1) turns over each time the row counter wraps from Hd4 - 1 to 0.
 * The pattern is drawn in the terminal's text colour, yellow where any of those characters is drawn in
 * ANSI yellow, red where any is in ANSI red (red before yellow).
 *
 * A pane computes it a quarter second at a time while it gets output (`PaneGlyph`), hidden or not: its
 * tab shows the glyph of the pane that last got output.
 */
import type { IBufferCell, IBufferLine, Terminal } from '@xterm/xterm';

/** What the glyph is drawn in: the terminal's text colour, or the ANSI yellow or red it found. */
export type GlyphColour = 'text' | 'yellow' | 'red';

export interface Glyph {
  /** The braille pattern's code point, U+2800 to U+28FF. */
  code: number;
  colour: GlyphColour;
}

/** The empty pattern: a screen too small for the grid. */
export const EMPTY_GLYPH: Glyph = { code: 0x2800, colour: 'text' };

/**
 * The screen's text as the glyph reads it, a row at a time (no string or object per cell).
 * @internal Exported for its tests.
 */
export interface GlyphSource {
  /** The screen's rows (H) and columns. */
  readonly rows: number;
  readonly cols: number;
  /** Takes row `r` (0 the screen's bottom row, upward, below H): false where there is none. */
  load(r: number): boolean;
  /** The character code in column `col` of the row taken: its first code point; 0 for an empty cell and for a wide character's second cell. */
  code(col: number): number;
  /** That cell's foreground's palette index, -1 for the default colour, 256 colours and true colour. */
  palette(col: number): number;
}

/**
 * The braille dot bit of the dot at (X, Y), Y = 0 the bottom: the Braille block's dots 1, 2, 3, 7 down
 * the left column and 4, 5, 6, 8 down the right.
 * @internal Exported for its tests.
 */
export const DOT_BITS: readonly (readonly number[])[] = [
  // X = 0: Y = 0 (dot 7), 1 (dot 3), 2 (dot 2), 3 (dot 1).
  [0x40, 0x04, 0x02, 0x01],
  // X = 1: Y = 0 (dot 8), 1 (dot 6), 2 (dot 5), 3 (dot 4).
  [0x80, 0x20, 0x10, 0x08],
];

/** Whether `code` is Unicode whitespace (the White_Space property). */
function isSpace(code: number): boolean {
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  if (code < 0x85) return false;
  return code === 0x85 || code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a)
    || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000;
}

/** ANSI red and bright red, yellow and bright yellow, as palette indices. */
const RED = new Set([1, 9]);
const YELLOW = new Set([3, 11]);

/**
 * The glyph for the screen `src` holds, its row counter at `counter` (taken modulo Hd4 here) and its
 * flipflop at `flipflop` (0 or 1).
 * @internal Exported for its tests.
 */
export function computeGlyph(src: GlyphSource, counter: number, flipflop = 0): Glyph {
  const band = Math.floor(src.rows / 4);
  const half = Math.floor(src.cols / 2);
  if (band <= 0 || half <= 0) return EMPTY_GLYPH;
  const n = counter % band;
  // The parity of each dot's sum, and whether it has any character, by its X and Y.
  const odd = [0, 0, 0, 0, 0, 0, 0, 0];
  const any = [0, 0, 0, 0, 0, 0, 0, 0];
  let yellow = false;
  let red = false;
  for (let row = 0; row <= n + 3 * band; row++) {
    if (!src.load(row)) continue;
    // Y = 0 rows 0 to n; then Hd4 rows each.
    const y = row <= n ? 0 : 1 + Math.floor((row - n - 1) / band);
    for (let col = 0; col < 2 * half; col++) {
      const code = src.code(col);
      if (code === 0 || isSpace(code)) continue;
      const dot = (col < half ? 0 : 4) + y;
      odd[dot] = (odd[dot] ?? 0) ^ (code & 1);
      any[dot] = 1;
      if (!red) {
        const p = src.palette(col);
        if (RED.has(p)) red = true;
        else if (YELLOW.has(p)) yellow = true;
      }
    }
  }
  let bits = 0;
  for (let x = 0; x < 2; x++) {
    // show_dot = sum_of_characters > 0 ? ((sum_of_characters + X + Y + flipflop) & 1) : 0
    for (let y = 0; y < 4; y++) {
      const dot = x * 4 + y;
      if (any[dot] && ((odd[dot] ?? 0) + x + y + (flipflop & 1)) & 1) bits |= DOT_BITS[x]![y]!;
    }
  }
  return { code: 0x2800 + bits, colour: red ? 'red' : yellow ? 'yellow' : 'text' };
}

/**
 * Whether `code` may be one of several code points xterm keeps in one cell (its last is what
 * `getCode` gives): a surrogate (a character past the BMP), a combining mark, a variation selector or a
 * zero width joiner. Only then is the cell's text read, for its first code point.
 */
function mayBeCombined(code: number): boolean {
  return (code >= 0xd800 && code <= 0xdfff) || (code >= 0x0300 && code <= 0x036f) || (code >= 0x1ab0 && code <= 0x1aff)
    || (code >= 0x1dc0 && code <= 0x1dff) || (code >= 0x20d0 && code <= 0x20ff) || (code >= 0xfe00 && code <= 0xfe0f)
    || (code >= 0xfe20 && code <= 0xfe2f) || code === 0x200d;
}

/** A terminal's screen as a GlyphSource: the active buffer (the alternate screen too), as shown. */
class TerminalSource implements GlyphSource {
  private line: IBufferLine | undefined;
  private cell: IBufferCell | undefined;

  constructor(private readonly term: Terminal) {}

  get rows(): number {
    return this.term.rows;
  }

  get cols(): number {
    return this.term.cols;
  }

  load(r: number): boolean {
    const b = this.term.buffer.active;
    const y = b.viewportY + this.term.rows - 1 - r;
    this.line = y >= 0 ? b.getLine(y) : undefined;
    return !!this.line;
  }

  code(col: number): number {
    this.cell = this.line?.getCell(col, this.cell ?? this.term.buffer.active.getNullCell());
    const c = this.cell;
    if (!c || c.getWidth() === 0) return 0;
    const code = c.getCode();
    return mayBeCombined(code) ? (c.getChars().codePointAt(0) ?? 0) : code;
  }

  palette(): number {
    const c = this.cell;
    return c && c.isFgPalette() ? c.getFgColor() : -1;
  }
}

/** How often a pane that got output computes its glyph again. */
const GLYPH_TICK_MS = 250;

/** The panes whose text changed since their last tick. */
const changed = new Set<PaneGlyph>();
let ticking: ReturnType<typeof setTimeout> | null = null;

/**
 * Whether no pane has a glyph still to compute (none got output since its last tick).
 * @internal Exported for the app suite's snapshots, which pin the glyphs once they are still.
 */
export function glyphsSettled(): boolean {
  return changed.size === 0;
}

function tick(): void {
  ticking = null;
  const due = [...changed];
  changed.clear();
  for (const pane of due) pane.compute();
}

/**
 * A pane's glyph: its row counter, kept as its buffer scrolls, and its pattern computed again a quarter
 * second after output reached its screen (xterm's onWriteParsed), then each quarter second while output
 * goes on. `show` gets each new glyph.
 */
export class PaneGlyph {
  /**
   * The row counter: lines the buffer scrolled up (new lines at its bottom), modulo Hd4; a clear or a
   * reset leaves it, a resize sets it to 0. The flipflop turns over at each of its wraps from Hd4 - 1 to
   * 0 (not at a resize).
   */
  private counter = 0;
  /** The counter's wraps: the flipflop is their count's parity. */
  private wrapped = 0;
  private base = 0;
  private viewport = 0;
  private bufferType = '';
  private glyph: Glyph = EMPTY_GLYPH;
  private readonly source: TerminalSource;
  private readonly disposables: { dispose(): void }[];

  constructor(private readonly term: Terminal, private readonly show: (glyph: Glyph) => void) {
    this.source = new TerminalSource(term);
    this.remember();
    this.disposables = [
      term.onScroll(() => this.scrolled()),
      // A new size: the counter from 0 again (Hd4 may be another); the flipflop as it is.
      term.onResize(() => {
        this.counter = 0;
      }),
      term.onWriteParsed(() => this.touch()),
      term.buffer.onBufferChange(() => this.remember()),
    ];
  }

  /** The glyph last computed. */
  get current(): Glyph {
    return this.glyph;
  }

  /** The row counter (for the scenes and the harness). */
  get rowCounter(): number {
    return this.counter;
  }

  /** The flipflop, 0 or 1. */
  get flipflop(): number {
    return this.wrapped & 1;
  }

  /** How many times the row counter wrapped (for the scenes). */
  get wraps(): number {
    return this.wrapped;
  }

  /** One more line scrolled up: the counter on, wrapping at Hd4 and turning the flipflop over. */
  private step(): void {
    const band = Math.floor(this.term.rows / 4);
    if (band <= 0) return;
    this.counter += 1;
    if (this.counter >= band) {
      this.counter = 0;
      this.wrapped++;
    }
  }

  private remember(): void {
    const b = this.term.buffer.active;
    this.base = b.baseY;
    this.viewport = b.viewportY;
    this.bufferType = b.type;
  }

  /**
   * xterm's scroll event: a line added at the bottom (the base moves down one; or, the scrollback full or
   * on the alternate screen, neither the base nor the view moves), or the view scrolled by the user (only
   * the view moves), which is no new line. A clear's or a reset's base moving up counts nothing.
   */
  private scrolled(): void {
    const b = this.term.buffer.active;
    if (b.type === this.bufferType) {
      const added = b.baseY - this.base;
      if (added > 0 || (added === 0 && b.viewportY === this.viewport)) {
        for (let i = Math.max(added, 1); i > 0; i--) this.step();
      }
    }
    this.remember();
  }

  /** Output reached the screen: computed again at the next tick. */
  private touch(): void {
    changed.add(this);
    if (ticking === null) ticking = setTimeout(tick, GLYPH_TICK_MS);
  }

  /** Computes the glyph now, and shows it where it changed. */
  compute(): void {
    const next = computeGlyph(this.source, this.counter, this.flipflop);
    if (next.code === this.glyph.code && next.colour === this.glyph.colour) return;
    this.glyph = next;
    this.show(next);
  }

  dispose(): void {
    changed.delete(this);
    for (const d of this.disposables) d.dispose();
  }
}
