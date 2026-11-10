/**
 * The activity glyph on a pane's bar and on its tab, version 2 (the user's design, 2026-11-10;
 * native-window-look.md, decision 20): a braille pattern of where the pane's screen changed.
 *
 * Every eighth of a second, a pane that got output in that time sums its live screen up as 4 x 2 cells
 * (screen-summary.ts) and compares them with the last sum: a dot for each cell whose hash changed. Its
 * flipflop turns over at each such frame, and the dots are drawn crossed with a checkerboard of it
 * ((X + Y + flipflop) % 2), so output that keeps coming keeps the glyph moving; the first quiet frame after
 * draws the last changed frame's dots alone, and then the glyph stays. Its colour is the screen's of most
 * precedence: red, yellow, other text, none. No fade: the glyph is drawn at full strength.
 *
 * Its tab shows the glyph of the pane that last got output.
 */
import type { IBufferCell, IBufferLine, Terminal } from '@xterm/xterm';
import { DEFAULT_COLOUR, higher, summarize, TRUE_COLOUR, type ScreenSource, type SummaryCell, type SummaryColour } from './screen-summary';

/** What the glyph is drawn in: none (the idle colour), other (the text colour), yellow or red. */
export type GlyphColour = SummaryColour;

export interface Glyph {
  /** The braille pattern's code point, U+2800 to U+28FF. */
  code: number;
  colour: GlyphColour;
}

export const EMPTY_GLYPH: Glyph = { code: 0x2800, colour: 'none' };

/** The grid the glyph is of: 4 rows of 2 cells. */
const ROWS = 4;
const COLS = 2;

/**
 * The braille bit of dot (X, Y), Y = 0 at the top: dots 1, 2, 3, 7 down the left column, 4, 5, 6, 8 down
 * the right.
 * @internal Exported for its tests.
 */
export const DOT_BITS: readonly (readonly number[])[] = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
];

/**
 * A pane's frames: what each eighth of a second makes of its screen's sums. Pure, for its tests.
 * @internal Exported for its tests.
 */
export class GlyphFrames {
  /** The last frame's sums (all 0 at first: a pane's first output lights the cells with text). */
  private previous: number[] = new Array<number>(ROWS * COLS).fill(0);
  /** The last changed frame's dots, by cell. */
  private dots: boolean[] = new Array<boolean>(ROWS * COLS).fill(false);
  private colour: GlyphColour = 'none';
  private flip = 0;
  /** Whether the frame before this one changed. */
  private lastChanged = false;

  get flipflop(): number {
    return this.flip;
  }

  /**
   * One frame: `grid` the screen's sums where it changed (output in the frame), else null; `all` every
   * cell counted as changed (the first frame after a resize). The glyph to show, or null to keep the one
   * shown. Whether frames are still wanted: `active`.
   */
  frame(grid: SummaryCell[] | null, all = false): Glyph | null {
    if (grid) {
      this.colour = 'none';
      this.flip ^= 1;
      for (let i = 0; i < ROWS * COLS; i++) {
        this.dots[i] = all || grid[i]!.hash !== this.previous[i];
        this.previous[i] = grid[i]!.hash;
        this.colour = higher(this.colour, grid[i]!.colour);
      }
      this.lastChanged = true;
      return this.glyph(true);
    }
    if (this.lastChanged) {
      this.lastChanged = false;
      return this.glyph(false);
    }
    return null;
  }

  /** Whether another frame may change the glyph. */
  get active(): boolean {
    return this.lastChanged;
  }

  /** The dots as a braille code point, crossed with the checkerboard when `checker`. */
  private glyph(checker: boolean): Glyph {
    let bits = 0;
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const on = this.dots[y * COLS + x]! !== (checker && (x + y + this.flip) % 2 === 1);
        if (on) bits |= DOT_BITS[x]![y]!;
      }
    }
    return { code: 0x2800 + bits, colour: this.colour };
  }
}

/**
 * Whether `code` may be one of several code points xterm keeps in one cell (its last is what `getCode`
 * gives): a surrogate, a combining mark, a variation selector or a zero width joiner. Only then is the
 * cell's text read.
 */
function mayBeCombined(code: number): boolean {
  return (code >= 0xd800 && code <= 0xdfff) || (code >= 0x0300 && code <= 0x036f) || (code >= 0x1ab0 && code <= 0x1aff)
    || (code >= 0x1dc0 && code <= 0x1dff) || (code >= 0x20d0 && code <= 0x20ff) || (code >= 0xfe00 && code <= 0xfe0f)
    || (code >= 0xfe20 && code <= 0xfe2f) || code === 0x200d;
}

/** A terminal's live screen as a ScreenSource: the bottom `rows` lines of the active buffer, whatever the view shows. */
class TerminalSource implements ScreenSource {
  private line: IBufferLine | undefined;
  private cell: IBufferCell | undefined;
  private text: string | null = null;

  constructor(private readonly term: Terminal) {}

  get rows(): number {
    return this.term.rows;
  }

  get cols(): number {
    return this.term.cols;
  }

  load(row: number): boolean {
    const b = this.term.buffer.active;
    this.line = b.getLine(b.baseY + row);
    return !!this.line;
  }

  code(col: number): number {
    this.cell = this.line?.getCell(col, this.cell ?? this.term.buffer.active.getNullCell());
    this.text = null;
    const c = this.cell;
    if (!c || c.getWidth() === 0) return 0;
    const code = c.getCode();
    if (!mayBeCombined(code)) return code;
    const chars = c.getChars();
    const first = chars.codePointAt(0) ?? 0;
    this.text = chars.slice(String.fromCodePoint(first).length) || null;
    return first;
  }

  rest(): string | null {
    return this.text;
  }

  fg(): number {
    const c = this.cell;
    if (!c || c.isFgDefault()) return DEFAULT_COLOUR;
    return c.isFgRGB() ? TRUE_COLOUR + c.getFgColor() : c.getFgColor();
  }

  bg(): number {
    const c = this.cell;
    if (!c || c.isBgDefault()) return DEFAULT_COLOUR;
    return c.isBgRGB() ? TRUE_COLOUR + c.getBgColor() : c.getBgColor();
  }
}

/** How often the panes' frames are. */
const FRAME_MS = 125;

/** The panes whose frames are still wanted (output this frame or the last). */
const active = new Set<PaneGlyph>();
let clock: ReturnType<typeof setTimeout> | null = null;

function tick(): void {
  clock = null;
  for (const pane of [...active]) {
    if (!pane.frame()) active.delete(pane);
  }
  if (active.size > 0) clock = setTimeout(tick, FRAME_MS);
}

/**
 * Whether no pane has a frame still to come.
 * @internal Exported for the app suite's snapshots, which pin the glyphs once they are still.
 */
export function glyphsSettled(): boolean {
  return active.size === 0;
}

/**
 * A pane's glyph: output reaching its screen (xterm's onWriteParsed) makes the next frame a changed one;
 * a resize makes the next one count every cell as changed. `show` gets each new glyph.
 */
export class PaneGlyph {
  private readonly frames = new GlyphFrames();
  private readonly source: TerminalSource;
  private changed = false;
  private resized = false;
  private glyph: Glyph = EMPTY_GLYPH;
  private readonly disposables: { dispose(): void }[];

  constructor(private readonly term: Terminal, private readonly show: (glyph: Glyph) => void) {
    this.source = new TerminalSource(term);
    this.disposables = [
      term.onWriteParsed(() => this.touch()),
      term.onResize(() => {
        this.resized = true;
        this.touch();
      }),
    ];
  }

  /** The glyph last shown. */
  get current(): Glyph {
    return this.glyph;
  }

  /** The flipflop, 0 or 1 (for the scenes and the harness). */
  get flipflop(): number {
    return this.frames.flipflop;
  }

  private touch(): void {
    this.changed = true;
    active.add(this);
    if (clock === null) clock = setTimeout(tick, FRAME_MS);
  }

  /** This pane's frame; whether it wants another. */
  frame(): boolean {
    const grid = this.changed ? summarize(this.source, ROWS, COLS) : null;
    const all = this.changed && this.resized;
    this.changed = false;
    if (all) this.resized = false;
    const next = this.frames.frame(grid, all);
    if (next && (next.code !== this.glyph.code || next.colour !== this.glyph.colour)) {
      this.glyph = next;
      this.show(next);
    }
    return this.changed || this.frames.active;
  }

  dispose(): void {
    active.delete(this);
    for (const d of this.disposables) d.dispose();
  }
}
