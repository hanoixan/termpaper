import type { SceneResult } from './index';
import { makeTestPane, TestPane } from './pane';
import { nextFrames } from './pixels';
import { encodeBase62 } from '../../protocol/base62';
import maskLiveStream from '../../../tests/fixtures/canvas-scripts/image_mask.live.txt?raw';
import maskDryStream from '../../../tests/fixtures/canvas-scripts/image_mask.dry.txt?raw';
import animateStream from '../../../tests/fixtures/canvas-scripts/animate.live.txt?raw';
import selectCopyStream from '../../../tests/fixtures/canvas-scripts/select_copy.live.txt?raw';

/**
 * The canvas check scripts (examples/canvas), played on the GPU from the bytes
 * they wrote (captured against the Python client's FakeTerminal; see
 * tests/canvas/scripts-e2e.test.ts). Real pages draw, and the renderer must
 * show their pictures in the bound cells.
 */

/** Windows text-mode stdout: a lone LF goes out as CR LF. */
const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');

function bound(pane: TestPane): { row: number; col: number }[] {
  const b = pane.terminal.buffer.active;
  const out: { row: number; col: number }[] = [];
  for (let y = b.viewportY; y < b.viewportY + pane.terminal.rows; y++) {
    for (let x = 0; x < pane.terminal.cols; x++) if (pane.terminal.getCellBinding(y, x)) out.push({ row: y - b.viewportY, col: x });
  }
  return out;
}

const centre = (pane: TestPane, col: number, row: number) =>
  pane.pixel(Math.floor((col + 0.5) * pane.cell.width), Math.floor((row + 0.5) * pane.cell.height));

/**
 * Passes when the stream bound cells, and at least `minDiffer` of them look
 * different with the texture provider than without it (what they look like
 * undrawn), in at least 4 distinct colours: a picture, not a flat fill.
 */
async function streamScene(name: string, stream: string, wait: number, minDiffer = 0.8): Promise<SceneResult> {
  // The streams were captured against a test terminal that issued short id 1 (as scripts-e2e.test.ts
  // does): Termpaper's own ids are random, and a live stream's messages under 1 would match no scope.
  let issued = 0;
  const pane = await makeTestPane(60, 24, { shortIds: () => encodeBase62(++issued) });
  try {
    await pane.feed(crlf(stream));
    await pane.settle(wait);
    const cells = bound(pane);
    const drawn = cells.map((c) => centre(pane, c.col, c.row).join(','));
    pane.webgl.setTextureProvider(undefined);
    pane.terminal.refresh(0, pane.terminal.rows - 1);
    await nextFrames(3);
    const plain = cells.map((c) => centre(pane, c.col, c.row).join(','));
    const differ = drawn.filter((p, i) => p !== plain[i]).length;
    const colours = new Set(drawn).size;
    const passed = cells.length > 0 && differ >= cells.length * minDiffer && colours >= 4;
    const step = Math.max(1, Math.floor(cells.length / 6));
    const sample = cells.flatMap((c, i) => (i % step === 0 ? [`(${c.row},${c.col}) drawn ${drawn[i]} plain ${plain[i]}`] : []))
      .slice(0, 6).join('; ');
    return { name, passed, detail: `bound ${cells.length}, differ from plain ${differ}, distinct colours ${colours}; ${sample}` };
  } finally {
    pane.dispose();
  }
}

export const imageMaskLive = () => streamScene('imageMaskLive', maskLiveStream, 1000);
export const imageMaskDry = () => streamScene('imageMaskDry', maskDryStream, 1000);
// animate.py's 480 x 240 canvas is fitted (the default scale) into 40 x 8 cells,
// which are wider than 2:1, so it is letterboxed: at the test pane's cell size
// the 4 columns at each side stay plain (64 of 320 cells), by design.
export const animateLive = () => streamScene('animateLive', animateStream, 1000, 0.6);
export const selectCopyLive = () => streamScene('selectCopyLive', selectCopyStream, 1000);
