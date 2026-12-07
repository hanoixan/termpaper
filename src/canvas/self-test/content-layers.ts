/**
 * Line feed content under and over the text (RFC 8.4, vendor patch 34), as the WebGL renderer draws it: the
 * renderer is given a content cover as SegmentManager makes one, and its own pixels are read. A cell whose stored
 * background matches the topmost under-text item's mask is a hole (alpha 0: the content under the canvas shows),
 * any other covered cell draws its background over the content, the default one included; `nf` hides glyphs; the
 * selection and the block cursor draw over a hole. With no content, nothing changes.
 */
import type { SceneResult } from '../../harness/runner';
import type { ContentCover, ContentLayers } from '../../segment-manager';
import type { DrawMask } from '../types';
import { deviceCell, nextFrames, readCanvasPixels, rendererCanvas } from './pixels';
import { makeTestTerminal, write } from './smoke';

const COLS = 20;
const ROWS = 4;

/** A cover of the first `cols` columns of every row, by one under-text item with `mask` (or none: over the text). */
function cover(masks: (DrawMask | null)[], spans: [number, number, number][], noFg: [number, number][] = []): ContentCover {
  const used: DrawMask[] = [];
  const mask = new Int16Array(COLS * ROWS).fill(-1);
  spans.forEach(([which, c0, c1]) => {
    const m = masks[which];
    const index = m ? used.push(m) - 1 : -1;
    for (let row = 0; row < ROWS; row++) for (let c = c0; c <= c1; c++) if (index >= 0) mask[row * COLS + c] = index;
  });
  const nf = new Uint8Array(COLS * ROWS);
  for (const [row, col] of noFg) nf[row * COLS + col] = 1;
  return { version: Math.random(), cols: COLS, rows: ROWS, masks: used, mask, noFg: nf, tint: new Int32Array(COLS * ROWS * 3), textures: new Map() };
}

const layersOf = (value: ContentCover | null): ContentLayers => ({ cover: () => value, onChange: () => ({ dispose() {} }) });

/** Draw `text` with the content `layers` (transparent default background, as with content under the text), read cells' centre alphas. */
async function drawn(text: string, layers: ContentLayers | undefined, cells: [number, number][], selectFirst = false): Promise<number[][]> {
  const { terminal, webgl, host } = makeTestTerminal(COLS, ROWS);
  try {
    webgl.setTransparentBackground(true);
    webgl.setContentLayers(layers);
    await write(terminal, text);
    if (selectFirst) terminal.select(0, 0, 3);
    await nextFrames(3);
    const cell = deviceCell(terminal);
    return cells.map(([col, row]) => [...readCanvasPixels(rendererCanvas(terminal), Math.floor((col + 0.5) * cell.width), Math.floor((row + 0.5) * cell.height), 1, 1)]);
  } finally {
    terminal.dispose();
    host.remove();
  }
}

// Row 0: default cells 0–3, palette red (SGR 41) 4–7, true colour #ff8800 8–11, default 12–19 with a red one at 15.
const ROW = '    \x1b[41m    \x1b[48;2;255;136;0m    \x1b[0m   \x1b[41m \x1b[0m';

/** Masks `*`, `d`, a palette index and a true colour over columns 0–11: each matching cell a hole, the others opaque. */
export async function contentMasks(): Promise<SceneResult> {
  const at: [number, number][] = [[1, 0], [5, 0], [9, 0], [13, 0], [15, 0]];
  const run = async (mask: DrawMask) => (await drawn(ROW, layersOf(cover([mask], [[0, 0, 11]])), at)).map((p) => p[3]);
  const any = await run({ kind: 'any' });
  const dflt = await run({ kind: 'default' });
  const palette = await run({ kind: 'palette', index: 1 });
  const rgb = await run({ kind: 'rgb', rgb: 0xff8800 });
  // Uncovered cells (13, 15) look as without content: the default transparent, the red opaque.
  const want = { any: [0, 0, 0, 0, 255], dflt: [0, 255, 255, 0, 255], palette: [255, 0, 255, 0, 255], rgb: [255, 255, 0, 0, 255] };
  const passed = JSON.stringify({ any, dflt, palette, rgb }) === JSON.stringify(want);
  return { name: 'contentMasks', passed, detail: `alphas at columns 1, 5, 9, 13, 15: * ${any}; d ${dflt}; 1 ${palette}; #ff8800 ${rgb}` };
}

/** nf hides a covered glyph (its cell then shows only its background), not an uncovered one. */
export async function contentNoFg(): Promise<SceneResult> {
  const text = '\x1b[41m██\x1b[0m';
  const [hidden = [], shown = []] = await drawn(text, layersOf(cover([null], [[0, 0, 0]], [[0, 0]])), [[0, 0], [1, 0]]);
  // A full block in the default foreground over red: drawn, it is the foreground colour; hidden, the red background.
  const red = (p: number[]) => (p[0] ?? 0) > 200 && (p[1] ?? 255) < 60 && (p[2] ?? 255) < 60;
  const passed = red(hidden) && !red(shown);
  return { name: 'contentNoFg', passed, detail: `covered with nf ${hidden}, uncovered ${shown}` };
}

/** The selection over a hole draws as an overlay (the content shows through it, as through text's selection). */
export async function contentSelection(): Promise<SceneResult> {
  const layers = layersOf(cover([{ kind: 'any' }], [[0, 0, 19]]));
  const [selected = [], plain = []] = await drawn('    ', layers, [[1, 0], [10, 0]], true);
  const passed = (selected[3] ?? 0) > 0 && plain[3] === 0;
  return { name: 'contentSelection', passed, detail: `selected hole ${selected}, unselected hole ${plain}` };
}

/** Where two items under the text cover a cell, the topmost one's mask decides it (RFC 8.4). */
export async function contentOverlap(): Promise<SceneResult> {
  // Columns 0–7: an older item with `d`; columns 4–11: a newer one with `*` over it.
  const layers = layersOf(cover([{ kind: 'default' }, { kind: 'any' }], [[0, 0, 7], [1, 4, 11]]));
  const alphas = (await drawn(ROW, layers, [[1, 0], [5, 0], [9, 0]])).map((p) => p[3]);
  const passed = JSON.stringify(alphas) === JSON.stringify([0, 0, 0]);
  return { name: 'contentOverlap', passed, detail: `alphas at 1 (d, default), 5 (* over d, red), 9 (*, orange): ${alphas}` };
}

/** No content, or layers with nothing covered: every pixel as without the layers. */
export async function contentLookUnchanged(): Promise<SceneResult> {
  const at: [number, number][] = [[1, 0], [5, 0], [9, 0], [13, 0], [15, 0]];
  const plain = await drawn(ROW, undefined, at);
  const empty = await drawn(ROW, layersOf(null), at);
  const passed = JSON.stringify(plain) === JSON.stringify(empty);
  return { name: 'contentLookUnchanged', passed, detail: `without ${JSON.stringify(plain)}, with empty layers ${JSON.stringify(empty)}` };
}

/**
 * A tinted item (`tn`, vendor patch 35): its snapshot's alpha drawn in each cell's foreground colour, by a virtual
 * binding the cover gives an unbound cell. An opaque white snapshot over red text (SGR 31) draws red; a cell outside
 * the item keeps its plain background (transparent).
 */
export async function contentTint(): Promise<SceneResult> {
  const canvas = new OffscreenCanvas(16, 16);
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 16, 16);
  const bitmap = canvas.transferToImageBitmap();
  const value = cover([null], [[0, 0, 3]], [[0, 0], [0, 1], [0, 2], [0, 3]]);
  const handle = -1;
  for (let c = 0; c < 4; c++) value.tint.set([handle, 0, c], c * 3);
  value.textures.set(handle, {
    canvas: { id: handle, width: 16, height: 16, frame: 1, source: bitmap },
    x: 0, y: 0, w: 16, h: 16, rows: 1, cols: 4, scale: 'stretch', justify: 'cc', edges: 'cc', noFg: true, tint: true,
  });
  const [tinted = [], outside = []] = await drawn('\x1b[31m    \x1b[0m', layersOf(value), [[1, 0], [10, 0]]);
  bitmap.close();
  const red = (p: number[]) => (p[0] ?? 0) > 120 && (p[1] ?? 255) < 90 && (p[2] ?? 255) < 90 && (p[3] ?? 0) > 200;
  const passed = red(tinted) && outside[3] === 0;
  return { name: 'contentTint', passed, detail: `tinted cell ${tinted}, outside ${outside}` };
}
