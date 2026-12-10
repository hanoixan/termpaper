import { getCurrentWindow } from '@tauri-apps/api/window';
import type { SceneResult } from '../../harness/runner';
import { createTerminal, windowContexts } from '../../terminal';
import { LOSS_WAIT_MS, MAX_LIVE_CONTEXTS } from '../../pane-renderer';
import { KEY, makeTestPane, TestPane } from './pane';
import { rendererCanvas, type Rgba } from './pixels';
import { nth } from '../../bounds';
import { show, SW } from '../../harness/input';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A page that draws one green frame and never another: what shows after a new context was uploaded again. */
const SOLID = `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d'); g.fillStyle = 'rgb(0,200,0)'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate();
});</script>`;

/** A pane on a PaneRenderer, as the app's: a canvas texture over rows 0-1, cols 0-3, and red cells on row 4. */
async function drawnPane(): Promise<TestPane> {
  const pane = await makeTestPane(40, 8, { controlled: true });
  try {
    await pane.send(`cv;k=${KEY};v=1;w=16;h=16`, SOLID);
    await pane.send(`td;k=${KEY};t=1;v=1;r=2;c=4;a=stretch`);
    await pane.send(`dr;k=${KEY};t=1`);
    await pane.feed('\x1b[5;1H\x1b[48;2;255;0;0m    \x1b[0m');
    await pane.settle();
  } catch (err) {
    pane.dispose(); // the scene never gets the pane to dispose
    throw err;
  }
  return pane;
}

const center = (pane: TestPane, col: number, row: number) =>
  pane.pixel(Math.floor((col + 0.5) * pane.cell.width), Math.floor((row + 0.5) * pane.cell.height));
const isGreen = (p: Rgba) => p[1] > 150 && p[0] < 80 && p[2] < 80;
const isRed = (p: Rgba) => p[0] > 200 && p[1] < 60 && p[2] < 60;

/** What the renderer shows now: the texture cell and a red cell, or why it cannot be read. */
function look(pane: TestPane): { ok: boolean; detail: string } {
  try {
    const texture = center(pane, 1, 0);
    const text = center(pane, 1, 4);
    return { ok: isGreen(texture) && isRed(text), detail: `texture ${texture}, text ${text}` };
  } catch (e) {
    return { ok: false, detail: String(e) };
  }
}

async function until(ms: number, done: () => boolean): Promise<boolean> {
  const t0 = performance.now();
  while (!done()) {
    if (performance.now() - t0 > ms) return false;
    await sleep(50);
  }
  return true;
}

function loseContext(pane: TestPane): { canvas: HTMLCanvasElement; ext: WEBGL_lose_context } {
  const canvas = rendererCanvas(pane.terminal);
  const ext = canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context');
  if (!ext) throw new Error('no WEBGL_lose_context');
  ext.loseContext();
  return { canvas, ext };
}

/**
 * A context lost and given back by the browser within the addon's 3 s wait
 * (WEBGL_lose_context, then restoreContext): the addon recovers by itself,
 * text and the canvas texture with it, and the pane's renderer is not remade.
 */
export async function contextLossRestored(): Promise<SceneResult> {
  const pane = await drawnPane();
  const failures: string[] = [];
  const notes: string[] = [];
  try {
    const before = look(pane);
    notes.push(`before: ${before.detail}`);
    if (!before.ok) failures.push('the pane did not draw before the loss');
    const { canvas, ext } = loseContext(pane);
    await sleep(300);
    notes.push(`lost: ${look(pane).detail}`);
    ext.restoreContext();
    await sleep(500);
    await pane.settle();
    const after = look(pane);
    notes.push(`restored: ${after.detail}`);
    if (!after.ok) failures.push('text or texture missing after the context came back');
    if (rendererCanvas(pane.terminal) !== canvas) failures.push('the addon was remade');
    notes.push(`renderer ${pane.renderer!.mode}; log [${pane.rendererLog.join('; ')}]`);
  } catch (e) {
    failures.push(String(e));
  } finally {
    pane.dispose();
  }
  return { name: 'contextLossRestored', passed: failures.length === 0, detail: [...failures, ...notes].join('; ') };
}

/**
 * A context lost for good (WEBGL_lose_context, never restored in time): after
 * the addon's 3 s wait the pane's renderer makes a new addon, and the text and
 * the canvas texture, whose page draws no new frame, show again. Restoring the
 * old context afterwards changes nothing.
 */
export async function contextLossRecreated(): Promise<SceneResult> {
  const pane = await drawnPane();
  const failures: string[] = [];
  const notes: string[] = [];
  try {
    const before = look(pane);
    if (!before.ok) failures.push(`the pane did not draw before the loss (${before.detail})`);
    const t0 = performance.now();
    const { canvas, ext } = loseContext(pane);
    const remade = await until(8000, () => pane.rendererLog.some((l) => l.startsWith('webgl: recreated')));
    notes.push(remade ? `remade after ${(performance.now() - t0).toFixed(0)} ms` : 'not remade within 8 s');
    if (!remade) failures.push('the renderer was not remade');
    await pane.settle();
    const after = look(pane);
    notes.push(`after: ${after.detail}`);
    if (!after.ok) failures.push('text or texture missing on the new addon');
    if (remade && rendererCanvas(pane.terminal) === canvas) failures.push('still the lost canvas');
    ext.restoreContext();
    await sleep(300);
    await pane.settle();
    const later = look(pane);
    if (!later.ok) failures.push(`restoring the old context broke the new one (${later.detail})`);
    notes.push(`renderer ${pane.renderer!.mode}, ${pane.renderer!.failures} failures; log [${pane.rendererLog.join('; ')}]`);
  } catch (e) {
    failures.push(String(e));
  } finally {
    pane.dispose();
  }
  return { name: 'contextLossRecreated', passed: failures.length === 0, detail: [...failures, ...notes].join('; ') };
}

/**
 * A pane in a hidden tab gives its context back (no WebGL canvas while hidden)
 * and, shown again, draws on a new one: its text, and the canvas texture
 * uploaded again from the page's last frame.
 */
export async function hiddenTabReleases(): Promise<SceneResult> {
  const pane = await drawnPane();
  const failures: string[] = [];
  const notes: string[] = [];
  const host = pane.terminal.element!.parentElement!;
  try {
    const before = look(pane);
    if (!before.ok) failures.push(`the pane did not draw before hiding (${before.detail})`);
    // As TabManager.switchTab does: the tab's container is hidden, then its panes released.
    host.style.display = 'none';
    pane.renderer!.release();
    let canvasWhileHidden = true;
    try {
      rendererCanvas(pane.terminal);
    } catch {
      canvasWhileHidden = false;
    }
    if (canvasWhileHidden) failures.push('a WebGL canvas stayed while hidden');
    notes.push(`hidden: renderer ${pane.renderer!.mode}`);
    await sleep(200);
    host.style.display = '';
    pane.renderer!.restore();
    await pane.settle();
    const after = look(pane);
    notes.push(`shown: ${after.detail}, renderer ${pane.renderer!.mode}`);
    if (!after.ok) failures.push('text or texture missing once shown');
  } catch (e) {
    failures.push(String(e));
  } finally {
    pane.dispose();
  }
  return { name: 'hiddenTabReleases', passed: failures.length === 0, detail: [...failures, ...notes].join('; ') };
}

/**
 * Minimizing the window leaves every pane's size alone: a pane made as the
 * app makes it (createTerminal, its ResizeObserver and fit), filling the
 * window, must not resize while the window is minimized, or its pty would be
 * sent the 2x1 that FitAddon gives a 0-px parent. Records each resize the pty
 * would be sent (the pane's onResize, as split-view's resizePty), with the
 * window's size and visibility. Minimized without activating any window (it
 * never takes the focus), and left so: run last.
 */
export async function minimizeKeepsPtySize(): Promise<SceneResult> {
  const failures: string[] = [];
  const notes: string[] = [];
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', inset: '0', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(host);
  const pane = createTerminal(host);
  const resizes: string[] = [];
  let minimizedAt = 0;
  let windowResizes = 0;
  const onWindowResize = () => windowResizes++;
  const sub = pane.terminal.onResize(({ cols, rows }) => {
    const when = minimizedAt ? `+${(performance.now() - minimizedAt).toFixed(0)}ms` : 'before';
    resizes.push(`${cols}x${rows} ${when} (window ${innerWidth}x${innerHeight}, hidden ${document.hidden})`);
  });
  try {
    await sleep(300);
    const before = `${pane.terminal.cols}x${pane.terminal.rows}`;
    notes.push(`before ${before} (window ${innerWidth}x${innerHeight})`);
    resizes.length = 0;
    minimizedAt = performance.now();
    addEventListener('resize', onWindowResize);
    await show(null, SW.SHOWMINNOACTIVE);
    await sleep(3000);
    removeEventListener('resize', onWindowResize);
    const minimized = await getCurrentWindow().isMinimized().catch((e) => `unknown (${e})`);
    notes.push(`minimized ${minimized}: window ${innerWidth}x${innerHeight} (${windowResizes} resize events), host ${host.clientWidth}x${host.clientHeight}, hidden ${document.hidden} (${document.visibilityState})`);
    if (minimized !== true) failures.push('the window did not minimize');
    notes.push(`resizes while minimized: ${resizes.length ? resizes.join(', ') : 'none'}`);
    const after = `${pane.terminal.cols}x${pane.terminal.rows}`;
    if (after !== before) failures.push(`the pane went ${before} -> ${after} while minimized`);
  } catch (e) {
    failures.push(String(e));
  } finally {
    removeEventListener('resize', onWindowResize);
    sub.dispose();
    pane.terminal.dispose();
    host.remove();
  }
  return { name: 'minimizeKeepsPtySize', passed: failures.length === 0, detail: [...failures, ...notes].join('; ') };
}

/**
 * More panes than the window's budget (MAX_LIVE_CONTEXTS + 4): the least
 * recently used wait on DOM instead of taking each other's contexts, so none
 * is lost; focusing a waiting one gives it a context back.
 */
export async function contextCap(): Promise<SceneResult> {
  const failures: string[] = [];
  const notes: string[] = [];
  const panes: TestPane[] = [];
  try {
    for (let i = 0; i < MAX_LIVE_CONTEXTS + 4; i++) panes.push(await makeTestPane(20, 4, { controlled: true }));
    // Long enough for a lost context to be told (the addon's wait).
    await sleep(LOSS_WAIT_MS + 1000);
    const modes = panes.map((p) => p.renderer!.mode);
    notes.push(`modes ${modes.join(',')}; live ${windowContexts.live}`);
    if (windowContexts.live > MAX_LIVE_CONTEXTS) failures.push(`${windowContexts.live} contexts live`);
    if (modes.filter((m) => m === 'webgl').length !== MAX_LIVE_CONTEXTS) failures.push('not every context in use');
    if (modes.slice(0, 4).some((m) => m !== 'waiting')) failures.push('the oldest panes did not wait');
    const lost = panes.flatMap((p) => p.rendererLog.filter((l) => /lost|taken/.test(l)));
    if (lost.length) failures.push(`contexts lost: ${lost.join('; ')}`);
    const [first, fifth] = [nth(panes, 0).renderer!, nth(panes, 4).renderer!];
    first.touch();
    notes.push(`first pane focused: ${first.mode}, fifth ${fifth.mode}`);
    if (first.mode !== 'webgl' || fifth.mode !== 'waiting') failures.push('focusing a waiting pane did not move a context to it');
  } catch (e) {
    failures.push(String(e));
  } finally {
    for (const p of panes) p.dispose();
  }
  if (windowContexts.live !== 0) failures.push(`${windowContexts.live} contexts left after disposal`);
  return { name: 'contextCap', passed: failures.length === 0, detail: [...failures, ...notes].join('; ') };
}
