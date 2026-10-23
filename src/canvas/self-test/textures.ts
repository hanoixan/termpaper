import type { SceneResult } from '../../harness/runner';
import { KEY, makeTestPane, TestPane } from './pane';
import { nextFrames, rendererCanvas } from './pixels';
import { isBackground } from './seams';

const centre = (pane: TestPane, col: number, row: number) =>
  pane.pixel(Math.floor((col + 0.5) * pane.cell.width), Math.floor((row + 0.5) * pane.cell.height));

/**
 * Over the transparent default background (a background image), a
 * half-transparent texture pixel leaves alpha ≈ its own, not its square, and
 * its colour premultiplied once: rgba(255,0,0,0.5) is ≈ 128,0,0,128.
 */
export async function textureAlpha(): Promise<SceneResult> {
  const pane = await makeTestPane(20, 4);
  try {
    pane.webgl.setTransparentBackground(true);
    await pane.send(`cv;k=${KEY};v=1;w=16;h=16`, `<script>termpaper.canvas.then((c) => {
      const g = c.getContext('2d'); g.fillStyle = 'rgba(255,0,0,0.5)'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate();
    });</script>`);
    await pane.send(`td;k=${KEY};t=1;v=1;r=1;c=2;a=stretch`);
    await pane.send(`dr;k=${KEY};t=1`);
    await pane.settle();
    // The test renderer keeps its drawing buffer, so start one frame from clear,
    // and read the drawing buffer itself (a 2D copy would unpremultiply it).
    const canvas = rendererCanvas(pane.terminal);
    const gl = canvas.getContext('webgl2')!;
    const x = Math.floor(0.5 * pane.cell.width);
    const y = Math.floor(0.5 * pane.cell.height);
    const read = () => {
      const out = new Uint8Array(4);
      gl.readPixels(x, canvas.height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      const [r = 0, g = 0, b = 0, a = 0] = out;
      return [r, g, b, a] as const;
    };
    const settled = read();
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const cleared = read();
    pane.terminal.refresh(0, pane.terminal.rows - 1);
    await nextFrames(2);
    const pixel = read();
    const passed = Math.abs(pixel[3] - 128) <= 8 && Math.abs(pixel[0] - 128) <= 8;
    const detail = `pixel ${pixel} (128,0,0,128 wanted; 64 is alpha squared, or red premultiplied twice); before the clear ${settled}, cleared ${cleared}`;
    return { name: 'textureAlpha', passed, detail };
  } finally {
    pane.dispose();
  }
}

/**
 * A page that shrinks its canvas below the texture's source rectangle: texel
 * reads clamp to the canvas's edge instead of reading outside it.
 */
export async function texelClamp(): Promise<SceneResult> {
  const pane = await makeTestPane();
  try {
    await pane.send(`cv;k=${KEY};v=1;w=32;h=32`, `<script>termpaper.canvas.then((c) => {
      const g = c.getContext('2d'); g.fillStyle = '#f00'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate();
      setTimeout(() => {
        c.width = 4; c.height = 4;
        const h = c.getContext('2d'); h.fillStyle = '#0f0'; h.fillRect(0, 0, 4, 4); termpaper.invalidate();
      }, 300);
    });</script>`);
    await pane.send(`td;k=${KEY};t=1;v=1;r=1;c=4;a=stretch`);
    await pane.send(`dr;k=${KEY};t=1`);
    await pane.settle(800);
    const far = centre(pane, 3, 0);
    const passed = !isBackground(far) && far[1] > 200 && far[0] < 50;
    return { name: 'texelClamp', passed, detail: `past the shrunk canvas: ${far} (its green edge wanted)` };
  } finally {
    pane.dispose();
  }
}
