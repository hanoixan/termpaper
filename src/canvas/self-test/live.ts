import type { SceneResult } from '../../harness/runner';
import { KEY, makeTestPane } from './pane';
import { isBackground } from './seams';

const ANIMATED = `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  const draw = (t) => {
    g.fillStyle = 'rgb(' + (40 + Math.floor(t / 8) % 200) + ',100,50)';
    g.fillRect(0, 0, c.width, c.height);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
});</script>`;

/** Live canvases update; frozen ones keep their last frame (RFC 9.8). */
export async function liveAndFrozen(): Promise<SceneResult> {
  const pane = await makeTestPane();
  try {
    await pane.send(`cv;k=${KEY};v=1;w=32;h=32`, ANIMATED);
    await pane.send(`td;k=${KEY};t=1;v=1;r=2;c=4`);
    await pane.send(`dr;k=${KEY};t=1`);
    await pane.settle();
    const at = () => pane.pixel(2 * pane.cell.width, pane.cell.height);
    const live1 = at();
    await pane.settle(300);
    const live2 = at();
    await pane.send(`cx;k=${KEY};v=1`);
    await pane.settle(500);
    const frozen1 = at();
    await pane.settle(300);
    const frozen2 = at();
    const passed = !isBackground(live1) && live1[0] !== live2[0] && frozen1[0] === frozen2[0] && !isBackground(frozen1);
    return { name: 'liveAndFrozen', passed, detail: `live ${live1} → ${live2}; frozen ${frozen1} → ${frozen2}` };
  } finally {
    pane.dispose();
  }
}

/**
 * Splitting a pane moves its container in the DOM (split-view.ts). Canvas pages
 * live outside it, so a live canvas keeps drawing afterwards instead of being
 * reloaded without its canvas.
 */
export async function splitKeepsCanvasLive(): Promise<SceneResult> {
  const pane = await makeTestPane();
  const host = pane.terminal.element!.parentElement!;
  const split = document.createElement('div');
  let frames = 0;
  const counting = pane.canvas.provider.onFrame(() => frames++);
  try {
    await pane.send(`cv;k=${KEY};v=1;w=32;h=32`, ANIMATED);
    await pane.send(`td;k=${KEY};t=1;v=1;r=2;c=4`);
    await pane.send(`dr;k=${KEY};t=1`);
    await pane.settle();
    const before = frames;
    // As split-view does: the leaf's container moves into a new split container.
    host.parentElement!.replaceChild(split, host);
    split.appendChild(host);
    await pane.settle(200);
    const reparented = frames;
    await pane.settle(500);
    const after = frames - reparented;
    const passed = before > 0 && after >= 10;
    return { name: 'splitKeepsCanvasLive', passed, detail: `${before} frames before the move, ${after} in 500 ms after it` };
  } finally {
    counting.dispose();
    pane.dispose();
    split.remove();
  }
}
