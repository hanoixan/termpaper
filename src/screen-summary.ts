/**
 * A screen summed up as an H x W grid of cells (the user's design, 2026-11-10; native-window-look.md,
 * decision 20): for each cell, a hash of its text and the colour of most precedence among its text's
 * colours. General: any H and W, no DOM, read through `ScreenSource` a row at a time with no string or
 * object made per character. The activity glyph (activity-glyph.ts) takes a 4 x 2 grid of it.
 *
 * - Cell edges are spread evenly: row edges at floor(r * rows / H) for r = 0..H, column edges at
 *   floor(c * cols / W); every row and column of the screen is in a cell.
 * - The hash is 32-bit FNV-1a over each non-whitespace character's code points with its screen's id and
 *   its row and column in that screen. A cell of whitespace alone is 0; a hash that comes out 0
 *   otherwise is 1.
 * - Several screens placed in one area (`summarizePlaced`, the panes of a tab): each character counts
 *   once, in the cell that holds its centre.
 * - The colour: of the non-whitespace characters' foregrounds and backgrounds (a coloured background
 *   behind spaces does not count), the one of most precedence: red, then yellow, then other; a cell
 *   without text has none. Red and yellow are judged by hue on the colour the program asked for, before
 *   the configuration adjusts it: a palette index by the standard xterm palette's RGB (not the theme), a
 *   true colour as given; the default colours are other.
 */

/** A cell's colour, by precedence: none (no text) < other < yellow < red. */
export type SummaryColour = 'none' | 'other' | 'yellow' | 'red';

export interface SummaryCell {
  colour: SummaryColour;
  /** 0: whitespace alone. */
  hash: number;
}

/** A colour as the screen gives it: DEFAULT, a palette index 0-255, or TRUE_COLOUR | 0xRRGGBB. */
export const DEFAULT_COLOUR = -1;
export const TRUE_COLOUR = 0x1000000;

/** The screen, a row at a time (no string or object made per character). */
export interface ScreenSource {
  readonly rows: number;
  readonly cols: number;
  /** Takes row `row`, 0 the top: false where there is none. */
  load(row: number): boolean;
  /** The first code point in column `col` of the row taken: 0 for an empty cell and a wide character's second cell. */
  code(col: number): number;
  /** The rest of that cell's code points (a combined character's), or null: what the hash takes too. */
  rest(col: number): string | null;
  /** Its foreground and background (DEFAULT_COLOUR, an index, or TRUE_COLOUR | rgb). */
  fg(col: number): number;
  bg(col: number): number;
}

/** Whether `code` is Unicode whitespace (the White_Space property). */
function isSpace(code: number): boolean {
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  if (code < 0x85) return false;
  return code === 0x85 || code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a)
    || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000;
}

const RANK: Record<SummaryColour, number> = { none: 0, other: 1, yellow: 2, red: 3 };
const BY_RANK: SummaryColour[] = ['none', 'other', 'yellow', 'red'];

/** The colour of more precedence. */
export function higher(a: SummaryColour, b: SummaryColour): SummaryColour {
  return RANK[a] >= RANK[b] ? a : b;
}

/**
 * An RGB colour's class: red at a hue of 345 to 15 degrees, yellow at 40 to 70, each with an HSL
 * saturation of at least 50% and a lightness of 25% to 85%; other otherwise.
 * @internal Exported for its tests.
 */
export function classify(r: number, g: number, b: number): SummaryColour {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return 'other';
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  if (s < 0.5 || l < 0.25 || l > 0.85) return 'other';
  let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  if (h >= 345 || h <= 15) return 'red';
  if (h >= 40 && h <= 70) return 'yellow';
  return 'other';
}

/**
 * The standard xterm palette's RGB for index `i` (0-255): the 16 colours, the 6 x 6 x 6 cube, the greys.
 * @internal Exported for its tests.
 */
export function xtermRgb(i: number): [number, number, number] {
  const sixteen = [
    0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5,
    0x7f7f7f, 0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff,
  ];
  if (i < 16) {
    const c = sixteen[i]!;
    return [c >> 16, (c >> 8) & 0xff, c & 0xff];
  }
  if (i < 232) {
    const level = [0, 95, 135, 175, 215, 255];
    const n = i - 16;
    return [level[Math.floor(n / 36)]!, level[Math.floor(n / 6) % 6]!, level[n % 6]!];
  }
  const v = 8 + 10 * (i - 232);
  return [v, v, v];
}

/** Each palette index's class, worked out once. */
const PALETTE: SummaryColour[] = Array.from({ length: 256 }, (_, i) => classify(...xtermRgb(i)));

/**
 * The class of a colour as the screen gives it.
 * @internal Exported for its tests.
 */
export function colourOf(colour: number): SummaryColour {
  if (colour === DEFAULT_COLOUR) return 'other';
  if (colour >= TRUE_COLOUR) {
    const rgb = colour - TRUE_COLOUR;
    return classify(rgb >> 16, (rgb >> 8) & 0xff, rgb & 0xff);
  }
  return PALETTE[colour] ?? 'other';
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** FNV-1a: `h` with the 4 bytes of `v` folded in. */
function fold(h: number, v: number): number {
  for (let k = 0; k < 4; k++) {
    h ^= (v >>> (k * 8)) & 0xff;
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

/**
 * A screen placed in an area (pixels): its id (in the hash), its top left, and its cells' size.
 */
export interface PlacedScreen {
  source: ScreenSource;
  id: number;
  left: number;
  top: number;
  cellWidth: number;
  cellHeight: number;
}

/**
 * Screens placed in an area of `areaWidth` x `areaHeight` px summed up as `height` x `width` cells, row by
 * row (cell (y, x) at y * width + x), the area split evenly (row edges at floor(r * areaHeight / height),
 * column edges at floor(c * areaWidth / width)). Each character counts once, in the cell that holds its
 * centre; its hash takes its screen's id and its row and column in that screen. Several screens may meet
 * in a cell (the panes of a tab, activity-glyph.ts).
 */
export function summarizePlaced(screens: PlacedScreen[], areaWidth: number, areaHeight: number, height: number, width: number): SummaryCell[] {
  const n = height * width;
  const hashes = new Array<number>(n).fill(FNV_OFFSET);
  const any = new Array<boolean>(n).fill(false);
  const ranks = new Array<number>(n).fill(0);
  const rowEdges = Array.from({ length: height + 1 }, (_, r) => Math.floor((r * areaHeight) / height));
  const colEdges = Array.from({ length: width + 1 }, (_, c) => Math.floor((c * areaWidth) / width));
  /** The grid row or column whose edges hold `at` (-1 outside the area). */
  const band = (edges: number[], at: number) => {
    if (at < 0 || at >= edges[edges.length - 1]!) return -1;
    let i = 0;
    while (at >= edges[i + 1]!) i++;
    return i;
  };
  for (const s of screens) {
    const src = s.source;
    for (let row = 0; row < src.rows; row++) {
      const y = band(rowEdges, s.top + (row + 0.5) * s.cellHeight);
      if (y < 0 || !src.load(row)) continue;
      for (let col = 0; col < src.cols; col++) {
        const code = src.code(col);
        if (code === 0 || isSpace(code)) continue;
        const x = band(colEdges, s.left + (col + 0.5) * s.cellWidth);
        if (x < 0) continue;
        const i = y * width + x;
        let h = fold(hashes[i]!, code);
        const rest = src.rest(col);
        if (rest) for (const ch of rest) h = fold(h, ch.codePointAt(0)!);
        h = fold(fold(h, s.id), row);
        hashes[i] = fold(h, col);
        any[i] = true;
        if (ranks[i]! < RANK.red) {
          ranks[i] = Math.max(ranks[i]!, RANK[colourOf(src.fg(col))], RANK[colourOf(src.bg(col))]);
        }
      }
    }
  }
  const cells: SummaryCell[] = [];
  for (let i = 0; i < n; i++) {
    cells.push(any[i] ? { colour: BY_RANK[Math.max(1, ranks[i]!)]!, hash: hashes[i] || 1 } : { colour: 'none', hash: 0 });
  }
  return cells;
}

/**
 * One screen alone summed up as `height` x `width` cells: its rows and columns split evenly.
 * @internal Exported for its tests.
 */
export function summarize(src: ScreenSource, height: number, width: number): SummaryCell[] {
  return summarizePlaced([{ source: src, id: 0, left: 0, top: 0, cellWidth: 1, cellHeight: 1 }], src.cols, src.rows, height, width);
}
