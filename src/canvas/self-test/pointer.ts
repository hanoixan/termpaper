import { cellMetrics } from '../../cell-metrics';
import type { SceneResult } from './index';
import { KEY, makeTestPane, TestPane } from './pane';

/**
 * Black, and yellow 3 × 3 under every press, at the canvas pixel the page is
 * given. An `escape` message from the program presses Escape in the page, as
 * the user would once it has the keyboard (a script cannot type into it).
 */
const PAINT_PAGE = `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  g.fillStyle = 'rgb(0, 0, 0)';
  g.fillRect(0, 0, c.width, c.height);
  termpaper.invalidate();
  addEventListener('pointerdown', (e) => {
    g.fillStyle = 'rgb(255, 255, 0)';
    g.fillRect(Math.floor(e.offsetX) - 1, Math.floor(e.offsetY) - 1, 3, 3);
    termpaper.invalidate();
  });
});
termpaper.on('escape', () => dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));</script>`;

const screenOf = (pane: TestPane) => pane.terminal.element!.querySelector<HTMLElement>('.xterm-screen')!;

/**
 * A click at a client point on the pane's screen element: the PointerEvents,
 * and the compatibility mouse events a browser fires alongside them (which
 * synthetic PointerEvents do not), each in its place.
 */
function press(pane: TestPane, clientX: number, clientY: number): void {
  const screen = screenOf(pane);
  const pointer = (type: string, buttons: number) =>
    screen.dispatchEvent(new PointerEvent(type, {
      clientX, clientY, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons,
    }));
  const mouse = (type: string, buttons: number) =>
    screen.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true, button: 0, buttons }));
  mouse('mousemove', 0);
  pointer('pointerdown', 1);
  mouse('mousedown', 1);
  pointer('pointerup', 0);
  mouse('mouseup', 0);
  mouse('click', 0);
}

const describe = (el: Element | null) => (el ? `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ')[0] : ''}` : 'none');

/**
 * RFC 9.11, spec 3: pointer events through the real router reach a page that
 * paints the canvas pixel it is given, and the compositor shows that paint
 * back under the pointer: for a fitted texture (and nothing for a press in
 * its gap), and for a tiled one. Along the way, in the real browser: the
 * patched Terminal.cellAt names the cell under a point; the compatibility
 * mouse events of those presses never reach xterm, whose mouse reporting is
 * on (a program gets no reports for them, but does for a plain cell); and a
 * press gives the page's frame the keyboard (xterm does not take it back on
 * the consumed mousedown), which Escape in the page returns to the terminal.
 */
export async function pointerInput(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12);
  const reports: string[] = [];
  const data = pane.terminal.onData((d) => reports.push(d));
  try {
    await pane.send(`cv;k=${KEY};v=1;w=64;h=32`, PAINT_PAGE);
    // t1: the whole 64 × 32 canvas fitted into 8 × 4 cells, which are taller than 2:1, leaving gaps above and below.
    await pane.send(`td;k=${KEY};t=1;v=1;r=4;c=8;in`);
    // t2: a 16 × 16 tile two cells wide, repeated along a 12-cell run.
    await pane.send(`td;k=${KEY};t=2;v=1;x=0;y=0;w=16;h=16;r=1;c=2;a=stretch;ed=t;in`);
    await pane.send(`dr;k=${KEY};t=1`);
    await pane.send(`d;k=${KEY};t=2`);
    await pane.feed('            ');
    await pane.send(`d;k=${KEY}`);
    // A program with mouse reporting: any motion, SGR encoding.
    await pane.feed('\x1b[?1003h\x1b[?1006h');
    await pane.settle(600);
    const css = cellMetrics(pane.terminal)!;
    const rect = screenOf(pane).getBoundingClientRect();
    const point = (col: number, row: number): [number, number] => [rect.left + col * css.width, rect.top + row * css.height];
    const shown = ([x, y]: [number, number]) =>
      pane.pixel(Math.floor((x - rect.left) * devicePixelRatio), Math.floor((y - rect.top) * devicePixelRatio));
    const yellow = (p: number[]) => p[0] > 200 && p[1] > 200 && p[2] < 80;
    const middle = point(4, 2); // the middle of the fitted image
    const gap = point(4, 0.15); // above it, in the gap fit leaves
    const tile = point(5.5, 4.5); // the run's sixth cell: the second half of its third tile
    const hit = pane.terminal.cellAt(middle[0] + 1, middle[1] + 1);
    const cellOk = hit?.col === 4 && hit?.line === 2;
    // The image's top edge under the gap press: where a press wrongly delivered (clamped to the canvas) would paint.
    const fitted = 8 * css.width / 2; // the 64 × 32 canvas's height fitted to 8 cells' width
    const edge: [number, number] = [gap[0], rect.top + (4 * css.height - fitted) / 2 + 0.75];
    for (const p of [middle, gap, tile]) press(pane, p[0], p[1]);
    await pane.settle(400);
    const routedReports = reports.length;
    const got = { middle: shown(middle), gap: shown(gap), edge: shown(edge), tile: shown(tile) };
    // Just before Escape, still this pane's page frame: xterm did not take the keyboard back after the settle.
    const frame = document.activeElement;
    const focusIn = frame instanceof HTMLIFrameElement && frame.contentWindow !== null
      && pane.canvas.handler.host.recordFor(frame.contentWindow)?.page?.element === frame;
    // Escape in the page gives the keyboard back to the terminal.
    await pane.send(`x;k=${KEY};v=1`, JSON.stringify({ name: 'escape' }));
    await pane.settle(200);
    const back = document.activeElement;
    const focusBack = back === pane.terminal.textarea;
    // Controls, so no reports above means suppression: Shift over the page is xterm's, and so is a plain cell.
    const screen = screenOf(pane);
    const mouse = ([x, y]: [number, number], type: string, init: MouseEventInit = {}) =>
      screen.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0, ...init }));
    let seen = reports.length;
    mouse(middle, 'mousemove', { shiftKey: true });
    const shiftReported = reports.slice(seen).some((r) => r.startsWith('\x1b[<'));
    seen = reports.length;
    const plain = point(30.5, 9.5);
    screen.dispatchEvent(new PointerEvent('pointerdown', {
      clientX: plain[0], clientY: plain[1], bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1,
    }));
    mouse(plain, 'mousedown', { buttons: 1 });
    mouse(plain, 'mouseup', { buttons: 0 });
    const plainReports = reports.slice(seen).join('');
    const plainPress = /\x1b\[<0;31;10M/.test(plainReports) && /\x1b\[<0;31;10m/.test(plainReports);
    const passed = yellow(got.middle) && !yellow(got.gap) && !yellow(got.edge) && yellow(got.tile)
      && cellOk && routedReports === 0 && shiftReported && plainPress && focusIn && focusBack;
    return {
      name: 'pointerInput',
      passed,
      detail: `middle ${got.middle}; gap ${got.gap}, image edge under it ${got.edge}; tile ${got.tile}; cellAt ${hit ? `line ${hit.line} col ${hit.col}` : 'none'}`
        + `; reports over pages ${routedReports}, with Shift ${shiftReported}, plain cell press and release ${plainPress} (${JSON.stringify(plainReports)})`
        + `; focus after the presses ${describe(frame)}, after Escape ${describe(back)}`,
    };
  } finally {
    data.dispose();
    pane.dispose();
  }
}
