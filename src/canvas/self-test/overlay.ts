import type { SceneResult } from '../../harness/runner';
import { KEY, makeTestPane, TestPane } from './pane';
import { channelGaps, readCanvasPixels, rendererCanvas, Rgba, toPixels } from './pixels';
import { xtermInternals } from './xterm-internals';

const SOLID = (fill: string) => `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d'); g.fillStyle = '${fill}'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate();
});</script>`;

const osc = (body: string) => `\x1b]1338;${body}\x07`;
const centre = (pane: TestPane, col: number, row: number) =>
  pane.pixel(Math.floor((col + 0.5) * pane.cell.width), Math.floor((row + 0.5) * pane.cell.height));
const rgba = (packed: number): Rgba => [(packed >>> 24) & 255, (packed >>> 16) & 255, (packed >>> 8) & 255, packed & 255];
const near = (a: number[], b: number[], d: number) => channelGaps(b, a.slice(0, 3)).every((gap) => gap <= d);

/** The pixels of one cell, as [r, g, b, a] each. */
function cellPixels(pane: TestPane, col: number, row: number): Rgba[] {
  const { width, height } = pane.cell;
  return toPixels(readCanvasPixels(rendererCanvas(pane.terminal), Math.round(col * width), Math.round(row * height), Math.floor(width), Math.floor(height)));
}

/**
 * Selection and the block cursor draw over textures (RFC 9.7.4 step 4): the
 * selection tints the texture the way it tints text, and the cursor shows,
 * with the cell's glyph, even under nf.
 */
export async function selectionOverTexture(): Promise<SceneResult> {
  const pane = await makeTestPane();
  const failures: string[] = [];
  try {
    const BLUE: [number, number, number] = [0, 128, 255];
    pane.terminal.options.cursorStyle = 'block';
    pane.terminal.options.cursorInactiveStyle = 'block';
    await pane.send(`cv;k=${KEY};v=1;w=16;h=16`, SOLID(`rgb(${BLUE})`));
    await pane.send(`td;k=${KEY};t=1;v=1;r=1;c=4;a=stretch`);
    await pane.send(`td;k=${KEY};t=2;v=1;nf`);
    await pane.feed(`${osc(`d;k=${KEY};t=1`)}    ${osc(`d;k=${KEY}`)}\x1b[3;1H${osc(`d;k=${KEY};t=2`)}X${osc(`d;k=${KEY}`)}\x1b[3;1H`);
    await pane.settle();
    const unselected = centre(pane, 1, 0);
    if (!near(unselected, BLUE, 2)) failures.push(`texture ${unselected} is not ${BLUE}`);

    const core = xtermInternals(pane.terminal);
    const colors = core._themeService.colors;
    const selection = rgba((core._coreBrowserService.isFocused ? colors.selectionBackgroundTransparent : colors.selectionInactiveBackgroundTransparent).rgba);
    const a = selection[3] / 255;
    const blend = (c: number, over: number) => Math.round(c * (1 - a) + over * a);
    const want = [blend(BLUE[0], selection[0]), blend(BLUE[1], selection[1]), blend(BLUE[2], selection[2])];
    pane.terminal.select(0, 0, 4);
    await pane.settle();
    const selected = centre(pane, 1, 0);
    if (!near(selected, want, 4)) failures.push(`selected texture ${selected.slice(0, 3)}, want ${want} (selection ${selection})`);

    // The cursor sits on an nf cell holding X.
    core.coreService.isCursorInitialized = true;
    pane.terminal.clearSelection();
    await pane.settle();
    const cursor = rgba(colors.cursor.rgba);
    const accent = rgba(colors.cursorAccent.rgba);
    const cell = cellPixels(pane, 0, 2);
    const blue = cell.filter((p) => near(p, BLUE, 8)).length;
    const block = cell.filter((p) => near(p, cursor, 8)).length;
    const glyph = cell.filter((p) => near(p, accent, 60)).length;
    if (blue > 0 || block < cell.length / 4 || glyph === 0) {
      failures.push(`cursor cell: ${blue} texture, ${block} cursor and ${glyph} glyph pixels of ${cell.length}`);
    }
    return {
      name: 'selectionOverTexture',
      passed: failures.length === 0,
      detail: failures.join('; ') || `selected ${selected.slice(0, 3)} (texture ${unselected.slice(0, 3)}); cursor cell ${block} cursor, ${glyph} glyph pixels`,
    };
  } finally {
    pane.dispose();
  }
}
