import type { SceneResult } from '../../harness/runner';
import { nextFrames, readCanvasPixels, rendererCanvas } from './pixels';
import { makeTestTerminal, write } from './smoke';

/** With a background image, the default background is transparent and explicit ones are not (spec 3.6). */
export async function transparentBackground(): Promise<SceneResult> {
  const { terminal, webgl, host } = makeTestTerminal(20, 4);
  try {
    webgl.setTransparentBackground(true);
    await write(terminal, 'x    \x1b[41m  \x1b[0m');
    await nextFrames(3);
    const cell = (terminal as any)._core._renderService.dimensions.device.cell;
    const at = (col: number) => [...readCanvasPixels(rendererCanvas(terminal), Math.floor((col + 0.5) * cell.width), Math.floor(cell.height / 2), 1, 1)];
    const [empty, red] = [at(2), at(5)];
    return { name: 'transparentBackground', passed: empty[3] === 0 && red[3] === 255, detail: `default ${empty}, red ${red}` };
  } finally {
    terminal.dispose();
    host.remove();
  }
}
