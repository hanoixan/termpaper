/**
 * The activity glyph on a tab (the user's design, 2026-11-10; native-window-look.md, decisions 20 and 21):
 * a braille pattern of where the tab's panes changed. Version 3: one per tab, over all its panes; the
 * pane bar shows its pane's change time instead (pane-header.ts).
 *
 * Every eighth of a second, a tab whose panes got output in that time sums its panes' live screens up as
 * 4 x 2 cells over its pane area (screen-summary.ts) and compares them with the last sum. A cell with no text has no dot, one whose text is still has a dot, and one
 * whose text changed has a dot only on this frame's checkerboard squares ((X + Y + flipflop) % 2, the
 * flipflop turning at each frame with output); a quiet frame shows every cell with text. Its
 * colour is the screens' of most precedence: red, yellow, other text, none. No fade: the glyph is drawn
 * at full strength.
 */
import type { IBufferCell, IBufferLine, Terminal } from '@xterm/xterm';
import { log } from './log';
import { DEFAULT_COLOUR, higher, summarize, summarizePlaced, TRUE_COLOUR, type PlacedScreen, type ScreenSource, type SummaryCell, type SummaryColour } from './screen-summary';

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
 * A tab's frames: what each eighth of a second makes of its screens' sums. Pure, for its tests.
 *
 * The dot rule (the user's, replacing version 2's changed dots crossed with a checkerboard): a cell whose
 * hash is 0 (whitespace alone) has no dot; a cell whose text did not change has a dot; a cell whose text
 * changed has a dot only on the checkerboard's squares this frame ((X + Y + flipflop) % 2 is 1). The
 * flipflop turns over at each frame with output, so changing text flickers and still text shows steady;
 * a quiet frame has nothing changed, so it shows every cell with text, and the glyph stays so.
 * @internal Exported for its tests.
 */
export class GlyphFrames {
  /** The last frame's sums (all 0 at first: a pane's first output counts its text cells as changed). */
  private previous: number[] = new Array<number>(ROWS * COLS).fill(0);
  /** Which cells changed at the last frame with output, by cell. */
  private changed: boolean[] = new Array<boolean>(ROWS * COLS).fill(false);
  private colour: GlyphColour = 'none';
  private flip = 0;
  /** Whether the frame before this one had output. */
  private lastChanged = false;

  get flipflop(): number {
    return this.flip;
  }

  /**
   * One frame: `grid` the screen's sums where it changed (output, or a resize or a change of the layout,
   * in the frame), else null. Each cell is compared with the last sums, a resize's frame too (the user's
   * "compare as usual", hand check 7). The glyph to show, or null to keep the one shown. Whether frames
   * are still wanted: `active`.
   */
  frame(grid: SummaryCell[] | null): Glyph | null {
    if (grid) {
      this.colour = 'none';
      this.flip ^= 1;
      for (let i = 0; i < ROWS * COLS; i++) {
        this.changed[i] = grid[i]!.hash !== this.previous[i];
        this.previous[i] = grid[i]!.hash;
        this.colour = higher(this.colour, grid[i]!.colour);
      }
      this.lastChanged = true;
      return this.glyph();
    }
    if (this.lastChanged) {
      // Quiet: nothing changed since; every cell with text has its dot.
      this.lastChanged = false;
      this.changed.fill(false);
      return this.glyph();
    }
    return null;
  }

  /** The cells that changed at the last frame (row by row, top first), as 0s and 1s. */
  changedMask(): string {
    return this.changed.map((d) => (d ? 1 : 0)).join('');
  }

  /** Whether another frame may change the glyph. */
  get active(): boolean {
    return this.lastChanged;
  }

  /** The cells' dots by the rule, as a braille code point. */
  private glyph(): Glyph {
    let bits = 0;
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const i = y * COLS + x;
        const on = this.previous[i] === 0 ? false : !this.changed[i] ? true : (x + y + this.flip) % 2 === 1;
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

/** How many dots a pattern has on. */
function popCount(bits: number): number {
  let n = 0;
  for (let b = bits; b; b &= b - 1) n++;
  return n;
}

/** How often the tabs' frames are. */
const FRAME_MS = 125;

/** The tabs whose frames are still wanted (output this frame or the last). */
const active = new Set<TabGlyph>();
let clock: ReturnType<typeof setTimeout> | null = null;

function tick(): void {
  clock = null;
  for (const tab of [...active]) {
    if (!tab.frame()) active.delete(tab);
  }
  if (active.size > 0) clock = setTimeout(tick, FRAME_MS);
}

/**
 * Whether no tab has a frame still to come.
 * @internal Exported for the app suite's snapshots, which pin the glyphs once they are still.
 */
export function glyphsSettled(): boolean {
  return active.size === 0;
}

/**
 * A tab's panes summed up as its glyph's 4 x 2 grid (decision 21). One pane alone: its rows and columns
 * split as decision 20 split them (row edges at floor(r * rows / 4), the column edge at floor(cols / 2)),
 * so the glyph is version 2's to the bit. Several: the grid over the bounding box of their terminals'
 * boxes (the text areas), split by pixels, each character in the cell that holds its centre; pane bars,
 * dividers and padding inside that box hold no characters.
 * @internal Exported for its tests.
 */
export function summarizeTab(screens: PlacedScreen[]): SummaryCell[] {
  if (screens.length === 1) return summarize(screens[0]!.source, ROWS, COLS);
  if (screens.length === 0) return summarizePlaced([], 0, 0, ROWS, COLS);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of screens) {
    left = Math.min(left, s.left);
    top = Math.min(top, s.top);
    right = Math.max(right, s.left + s.source.cols * s.cellWidth);
    bottom = Math.max(bottom, s.top + s.source.rows * s.cellHeight);
  }
  const inBox = screens.map((s) => ({ ...s, left: s.left - left, top: s.top - top }));
  return summarizePlaced(inBox, right - left, bottom - top, ROWS, COLS);
}

/** What a tab's glyph needs of one of its panes. */
interface GlyphPane {
  paneId: string;
  terminal: Terminal;
  /** The pane's own box (its bar, its terminal), where the tab is laid out. */
  container: HTMLElement;
}

/** What a tab's glyph needs of its layout: its pane area, its panes, and its split tree (for a hidden tab). */
interface GlyphLayout {
  area: HTMLElement;
  panes(): GlyphPane[];
  /** The tree's root: a pane, or a split of children by sizes (`vertical`: side by side). */
  root(): GlyphNode | null;
}

/** A node of the tab's tree, as the glyph lays a hidden tab out. */
export type GlyphNode = { kind: 'leaf'; paneId: string } | { kind: 'split'; direction: 'horizontal' | 'vertical'; sizes: number[]; shown?: number[]; children: GlyphNode[] };

/** A pane's terminal placed in its tab's area: its top left and its cells' size, in px. */
interface Placement {
  left: number;
  top: number;
  cellWidth: number;
  cellHeight: number;
}

/** A string's FNV-1a hash: a pane's id as a number, for the summary's hash. */
function idHash(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Each pane's box in an area of `width` x `height` from the tree's sizes (the ones shown where the focused
 * pane is enlarged): a hidden tab, never laid out since it was made.
 * @internal Exported for its tests.
 */
export function layoutBoxes(node: GlyphNode | null, left: number, top: number, width: number, height: number, out = new Map<string, { left: number; top: number; width: number; height: number }>()) {
  if (!node) return out;
  if (node.kind === 'leaf') {
    out.set(node.paneId, { left, top, width, height });
    return out;
  }
  const sizes = node.shown?.length === node.children.length ? node.shown : node.sizes;
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  let at = 0;
  node.children.forEach((child, i) => {
    const share = (sizes[i] ?? 0) / total;
    if (node.direction === 'vertical') layoutBoxes(child, left + at * width, top, share * width, height, out);
    else layoutBoxes(child, left, top + at * height, width, share * height, out);
    at += share;
  });
  return out;
}

/**
 * A tab's glyph, over all its panes (version 3, decision 21): the tab's pane area as one 4 x 2 grid, each
 * pane's live screen placed in it by its terminal's box, each character in the cell that holds its
 * centre. Bytes any pane receives, a resize or a change of the layout make the next frame a changed one,
 * its cells compared with the last as always (after a resize, only the cells whose text moved light). A
 * hidden tab is laid out as it was last shown, or by its tree's sizes where it never was. `show` gets
 * each new glyph.
 */
export class TabGlyph {
  private readonly frames = new GlyphFrames();
  private readonly sources = new Map<string, { terminal: Terminal; source: TerminalSource }>();
  /** Where each pane was when the tab was last shown, and the area's size then. */
  private shown: { width: number; height: number; places: Map<string, Placement> } | null = null;
  private changed = false;
  private glyph: Glyph = EMPTY_GLYPH;

  constructor(private readonly layout: GlyphLayout, private readonly show: (glyph: Glyph) => void, private readonly name = '') {}

  /** The glyph last shown. */
  get current(): Glyph {
    return this.glyph;
  }

  /** The flipflop, 0 or 1 (for the scenes and the harness). */
  get flipflop(): number {
    return this.frames.flipflop;
  }

  /** A pane of the tab received bytes. */
  output(): void {
    this.changed = true;
    this.wake();
  }

  /** A resize or a change of the layout (a split, a close, a divider, the window): a frame, compared as usual. */
  relayout(): void {
    this.changed = true;
    this.wake();
  }

  private wake(): void {
    active.add(this);
    if (clock === null) clock = setTimeout(tick, FRAME_MS);
  }

  /** The screen of `pane`, read through one source per terminal. */
  private sourceOf(pane: GlyphPane): TerminalSource {
    const kept = this.sources.get(pane.paneId);
    if (kept && kept.terminal === pane.terminal) return kept.source;
    const source = new TerminalSource(pane.terminal);
    this.sources.set(pane.paneId, { terminal: pane.terminal, source });
    return source;
  }

  /** The panes placed in the tab's area now: laid out, as last shown, or by the tree's sizes. */
  private placed(): PlacedScreen[] {
    const panes = this.layout.panes();
    for (const id of [...this.sources.keys()]) if (!panes.some((p) => p.paneId === id)) this.sources.delete(id);
    const area = this.layout.area.getBoundingClientRect();
    if (area.width > 0 && area.height > 0) {
      const places = new Map<string, Placement>();
      for (const pane of panes) {
        const screen = pane.container.querySelector('.xterm-screen')?.getBoundingClientRect();
        if (!screen || screen.width <= 0 || pane.terminal.cols <= 0 || pane.terminal.rows <= 0) continue;
        places.set(pane.paneId, {
          left: screen.left - area.left, top: screen.top - area.top,
          cellWidth: screen.width / pane.terminal.cols, cellHeight: screen.height / pane.terminal.rows,
        });
      }
      this.shown = { width: area.width, height: area.height, places };
    }
    let width = this.shown?.width ?? 0;
    let height = this.shown?.height ?? 0;
    let places = this.shown?.places;
    if (!places || panes.some((p) => !places!.has(p.paneId))) {
      // Never laid out with these panes: by the tree's sizes, in the window's size.
      width ||= typeof window !== 'undefined' ? window.innerWidth : 800;
      height ||= typeof window !== 'undefined' ? window.innerHeight : 600;
      const boxes = layoutBoxes(this.layout.root(), 0, 0, width, height);
      places = new Map();
      for (const pane of panes) {
        const b = boxes.get(pane.paneId);
        if (!b || pane.terminal.cols <= 0 || pane.terminal.rows <= 0) continue;
        places.set(pane.paneId, { left: b.left, top: b.top, cellWidth: b.width / pane.terminal.cols, cellHeight: b.height / pane.terminal.rows });
      }
    }
    const screens: PlacedScreen[] = [];
    for (const pane of panes) {
      const at = places.get(pane.paneId);
      if (at) screens.push({ source: this.sourceOf(pane), id: idHash(pane.paneId), ...at });
    }
    return screens;
  }

  /** This tab's frame; whether it wants another. */
  frame(): boolean {
    let grid: SummaryCell[] | null = null;
    if (this.changed) {
      grid = summarizeTab(this.placed());
    }
    this.changed = false;
    const next = this.frames.frame(grid);
    // The log: each frame that shows 7 or 8 dots, with its sums, which cells changed and the flipflop
    // (hand check 7: all 8 dots on a screen of little text).
    const dots = next ? popCount(next.code - 0x2800) : 0;
    if (dots >= 7) {
      log.info('glyph', `tab ${this.name}: ${grid ? 'changed' : 'quiet'} frame, ${next ? `U+${next.code.toString(16)}` : 'kept'}`
        + `, flipflop ${this.frames.flipflop}, changed ${this.frames.changedMask()}`
        + `${grid ? `; sums ${grid.map((c) => (c.hash >>> 0).toString(16)).join(' ')}` : ''}`);
    }
    if (next && (next.code !== this.glyph.code || next.colour !== this.glyph.colour)) {
      this.glyph = next;
      this.show(next);
    }
    return this.changed || this.frames.active;
  }

  dispose(): void {
    active.delete(this);
  }
}
