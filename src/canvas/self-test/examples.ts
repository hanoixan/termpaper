/**
 * Scenes for the examples' shared pages (examples/pages; canvas examples spec 7.3). Each loads the real
 * page, as the programs send it, into a real canvas, and checks what reaches the screen.
 */
import { blobHash } from '../blob-cache';
import type { SceneResult } from '../../harness/runner';
import { makeTestPane, TestPane } from './pane';
import { channelGaps, type Rgba } from './pixels';
import { nth } from '../../bounds';
import bannerPage from '../../../examples/pages/banner.html?raw';
import playerPage from '../../../examples/pages/player.html?raw';
import tilesPage from '../../../examples/pages/tiles.html?raw';
import viewerPage from '../../../examples/pages/viewer.html?raw';
import videoBase64 from './media/test-video.b64?raw';

/**
 * A page as the examples send it (examples/_shared.py page()): a script that sets window.CONFIG, then the page.
 * @internal Exported for its tests.
 */
export function withConfig(page: string, config: Record<string, unknown>): string {
  return `<script>window.CONFIG=${JSON.stringify(config)};</script>\n${page}`;
}

/** The test pane's theme background, #1e1e2e. */
const BACKGROUND = [0x1e, 0x1e, 0x2e];
const near = (p: number[], rgb: number[], tolerance = 24) => channelGaps(p, rgb).every((d) => d <= tolerance);
/** The largest difference between two colors, in any channel. */
const apart = (a: number[], b: number[]) => Math.max(...channelGaps(b, a));
type Rgb = [number, number, number];
const sum = (c: Rgb) => c[0] + c[1] + c[2];
const shown = (c: number[]) => c.slice(0, 3).map(Math.round).join(',');
/** The pixel (col + fx, row + fy) cells from the top left, on screen. */
const at = (pane: TestPane, col: number, row: number, fx = 0.5, fy = 0.5) =>
  pane.pixel(Math.floor((col + fx) * pane.cell.width), Math.floor((row + fy) * pane.cell.height));

/** A cell's mean color, inside a one-pixel margin. */
function cellMean(pane: TestPane, col: number, row: number): Rgb {
  const { width, height } = pane.cell;
  const total: Rgb = [0, 0, 0];
  let n = 0;
  const x0 = Math.floor(col * width) + 1, x1 = Math.floor((col + 1) * width) - 1;
  for (let y = Math.floor(row * height) + 1; y < Math.floor((row + 1) * height) - 1; y++) {
    for (const p of pane.row(y, x0, x1)) {
      total[0] += p[0];
      total[1] += p[1];
      total[2] += p[2];
      n++;
    }
  }
  const count = Math.max(1, n);
  return [total[0] / count, total[1] / count, total[2] / count];
}

/**
 * The data of each event named `name` that the pane's pages sent the program (x), in order.
 * @internal Exported for its tests.
 */
export function pageEvents(pane: Pick<TestPane, 'replies'>, name: string): any[] {
  const out: any[] = [];
  for (const reply of pane.replies) {
    if (!reply.startsWith('x;')) continue;
    try {
      const bytes = Uint8Array.from(atob(reply.slice(reply.indexOf(':') + 1)), (ch) => ch.charCodeAt(0));
      const message = JSON.parse(new TextDecoder().decode(bytes));
      if (message && message.name === name) out.push(message.data);
    } catch {
      // not a JSON payload
    }
  }
  return out;
}

async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (!test()) {
    if (performance.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

/**
 * The tile atlas (rogue): the twelve map tiles are opaque (the same on a red and on a blue background) and
 * distinct, and the bottom half is a darker copy, for remembered cells (review focus 3).
 */
export async function exampleTiles(): Promise<SceneResult> {
  const pane = await makeTestPane(40, 6);
  try {
    const k = pane.k;
    const map = '#.+>~@gor!$?';
    await pane.send(`cv;k=${k};v=1;w=256;h=192`, withConfig(tilesPage, { scale: 1 }));
    await pane.send(`td;k=${k};t=100;v=1;g=16x12;nf;a=stretch`);
    const row = (t: number, bg: number) => `\x1b]1533;d;k=${k};t=${t};u=32;n=95\x07\x1b[${bg}m${map}\x1b[49m\x1b]1533;d;k=${k}\x07\r\n`;
    await pane.feed(row(100, 41) + row(100, 44) + row(196, 41));
    await pane.settle(800);
    const lit = [...map].map((_, i) => cellMean(pane, i, 0));
    const onBlue = [...map].map((_, i) => cellMean(pane, i, 1));
    const dim = [...map].map((_, i) => cellMean(pane, i, 2));
    const opaque = lit.every((c, i) => apart(c, nth(onBlue, i)) <= 6);
    const distinct = lit.every((c, i) => lit.slice(i + 1).every((other) => apart(c, other) >= 6));
    const darker = lit.every((c, i) => sum(nth(dim, i)) < sum(c) - 30);
    return {
      name: 'exampleTiles',
      passed: opaque && distinct && darker,
      detail: `opaque ${opaque}, distinct ${distinct}, dim half darker ${darker}; lit ${lit.map(shown).join(' | ')}; dim ${dim.map(shown).join(' | ')}`,
    };
  } finally {
    pane.dispose();
  }
}

/**
 * The glyph atlas (banner): a tinted texture cut as banner.py cuts it has coverage where the letter is drawn
 * (the page draws each letter in a typeface, centred in a box as wide as the shared face's glyph), in the
 * cell's foreground color, and none in its space column or in a space. And each glyph stays in its slot:
 * with the shadow style, 'w' (slot 87) sits under 'g' (slot 71), whose descender is lit; the shadow of that
 * descender must not reach the top of 'w's texture, which is blank (above a lowercase letter).
 */
export async function exampleBanner(): Promise<SceneResult> {
  const pane = await makeTestPane(40, 6);
  try {
    const k = pane.k;
    const U = Math.round(pane.cell.width), V = Math.round(pane.cell.height), H = 3;
    const cut = (t: number, v: number, code: number, w: number) => {
      const slot = code - 32;
      return pane.send(`td;k=${k};t=${t};v=${v};x=${(slot % 16) * 4 * U};y=${Math.floor(slot / 16) * H * V};w=${w * U};h=${H * V};r=${H};c=${w};tn;a=stretch`);
    };
    await pane.send(`cv;k=${k};v=1;w=${64 * U};h=${6 * H * V}`, withConfig(bannerPage, { height: H, style: 'block', cell: [U, V] }));
    await pane.send(`cv;k=${k};v=2;w=${64 * U};h=${6 * H * V}`, withConfig(bannerPage, { height: H, style: 'shadow', cell: [U, V] }));
    // 'I' (code 73, slot 41) is 3 pixels and a space wide; ' ' (slot 0) 1 and a space; 'w' (119) 3 and a space.
    await cut(73, 1, 73, 4);
    await cut(32, 1, 32, 2);
    await cut(219, 2, 119, 4);
    await cut(220, 2, 73, 4);
    // The top row of each block: 'I's stroke runs through it; above a lowercase 'w' it is blank.
    await pane.feed(`\x1b[31m\x1b]1533;d;k=${k};t=73\x07I   \x1b]1533;d;k=${k};t=32\x07  \x1b]1533;d;k=${k}\x07\r\n`
      + `\x1b]1533;d;k=${k};t=219\x07w\x1b]1533;d;k=${k}\x07\r\n`
      + `\x1b]1533;d;k=${k};t=220\x07I   \x1b]1533;d;k=${k}\x07\x1b[39m\r\n`);
    await pane.settle(800);
    const ink = (p: Rgba) => !near(p, BACKGROUND, 30) && p[0] > p[1] + 40;
    const blank = (p: Rgba) => near(p, BACKGROUND, 12);
    // The most-inked pixel over cells [c0, c1) of row r, scanned at several heights in the row.
    const inkIn = (r: number, c0: number, c1: number): Rgba | null => {
      const x0 = Math.floor(c0 * pane.cell.width), width = Math.floor((c1 - c0) * pane.cell.width);
      for (const f of [0.2, 0.4, 0.6, 0.8]) {
        const found = pane.row(Math.floor((r + f) * pane.cell.height), x0, width).find((p) => ink(p as Rgba));
        if (found) return found as Rgba;
      }
      return null;
    };
    const letter = inkIn(0, 0, 3);
    const samples = { spaceColumn: at(pane, 3, 0), space: at(pane, 4, 0), spaceGlyph: at(pane, 5, 0) };
    // The top t pixels of 'w's block, where an unclipped shadow of 'g' would land (t as the page has it).
    const t = Math.max(1, Math.round(U / 4));
    const top = Math.round(pane.cell.height);
    let leak: number[] | null = null;
    for (let y = top; y < top + t && !leak; y++) {
      leak = pane.row(y, 0, Math.floor(4 * pane.cell.width)).find((p) => !blank(p)) ?? null;
    }
    const shadowPage = inkIn(2, 0, 4);  // the shadow page draws its letters too (all four cells of 'I', as above)
    const glyphs = !!letter && blank(samples.spaceColumn) && blank(samples.space) && blank(samples.spaceGlyph);
    const clipped = !leak && !!shadowPage;
    return {
      name: 'exampleBanner',
      passed: glyphs && clipped,
      detail: `'I' ${letter ? shown(letter) : 'no ink'}; ${Object.entries(samples).map(([n, p]) => `${n} ${shown(p)}`).join('; ')}; shadow page 'I' ${shadowPage ? shown(shadowPage) : 'no ink'}, above 'w' ${leak ? `coverage ${shown(leak)}` : 'none'}`,
    };
  } finally {
    pane.dispose();
  }
}

/** The player page: frames of the generated clip reach the screen, changing, and the page reports its time. */
export async function examplePlayer(): Promise<SceneResult> {
  const pane = await makeTestPane(40, 8, { handshake: true });
  try {
    const bytes = Uint8Array.from(atob(videoBase64.trim()), (ch) => ch.charCodeAt(0));
    const hash = await blobHash(bytes);
    await pane.send(`cv;k=${pane.k};v=1;w=64;h=48`, withConfig(playerPage, { probe: false, loop: true }));
    await pane.blob(1, 'video', hash, 'video/webm', bytes);
    await pane.send(`td;k=${pane.k};t=1;v=1;r=3;c=8;in`);
    await pane.send(`dr;k=${pane.k};t=1`);
    await pane.settle(1200);
    const width = Math.floor(8 * pane.cell.width);
    const sample = () => JSON.stringify([0, 1, 2].map((r) => pane.row(Math.floor((r + 0.5) * pane.cell.height), 0, width)));
    const before = sample();
    await pane.settle(700);
    const after = sample();
    const middle = at(pane, 4, 1);
    const times = pageEvents(pane, 'time');
    const errors = pageEvents(pane, 'error');
    const playing = times.some((t) => t && t.d > 0 && t.t > 0);
    const drawn = !near(middle, BACKGROUND, 4);
    return {
      name: 'examplePlayer',
      passed: drawn && before !== after && playing && errors.length === 0,
      detail: `drawn ${drawn} (${shown(middle)}); frames changed ${before !== after}; time events ${times.length}, last ${JSON.stringify(times[times.length - 1])}; errors ${JSON.stringify(errors)}`,
    };
  } finally {
    pane.dispose();
  }
}

/** A 32 x 16 PNG, its left half red and its right half blue. */
async function twoColors(): Promise<Uint8Array> {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 16;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgb(255, 0, 0)';
  g.fillRect(0, 0, 16, 16);
  g.fillStyle = 'rgb(0, 0, 255)';
  g.fillRect(16, 0, 16, 16);
  const blob = await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * The viewer page: the probe reports the picture's size; the real page shows its decoded pixels, by
 * reference to the blob the probe had, and says drawn.
 */
export async function exampleViewer(): Promise<SceneResult> {
  const pane = await makeTestPane(40, 8, { handshake: true });
  try {
    const bytes = await twoColors();
    const hash = await blobHash(bytes);
    await pane.send(`cv;k=${pane.k};v=2;w=1;h=1`, withConfig(viewerPage, { probe: true }));
    await pane.blob(2, 'image', hash, 'image/png', bytes);
    await until(() => pageEvents(pane, 'size').length > 0, 4000);
    const size = pageEvents(pane, 'size')[0];
    await pane.send(`cx;k=${pane.k};v=2`);
    await pane.send(`cv;k=${pane.k};v=1;w=64;h=32`, withConfig(viewerPage, { probe: false }));
    await pane.send(`bl;k=${pane.k};v=1;n=image;h=${hash};t=image/png`);
    await pane.canvas.handler.blobsIdle();
    await pane.send(`td;k=${pane.k};t=1;v=1;r=2;c=8`);
    await pane.send(`dr;k=${pane.k};t=1`);
    const drawn = await until(() => pageEvents(pane, 'drawn').length > 0, 4000);
    await pane.settle(600);
    const left = at(pane, 1, 0), right = at(pane, 6, 1);
    const errors = pageEvents(pane, 'error');
    const sized = !!size && size.width === 32 && size.height === 16;
    return {
      name: 'exampleViewer',
      passed: sized && drawn && near(left, [255, 0, 0]) && near(right, [0, 0, 255]) && errors.length === 0,
      detail: `size ${JSON.stringify(size)}; drawn ${drawn}; left ${shown(left)}; right ${shown(right)}; errors ${JSON.stringify(errors)}`,
    };
  } finally {
    pane.dispose();
  }
}
