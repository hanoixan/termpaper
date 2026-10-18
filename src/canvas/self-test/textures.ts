import type { SceneResult } from './index';
import { KEY, makeTestPane, TestPane } from './pane';
import { isBackground } from './seams';

const centre = (pane: TestPane, col: number, row: number) =>
  pane.pixel(Math.floor((col + 0.5) * pane.cell.width), Math.floor((row + 0.5) * pane.cell.height));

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
