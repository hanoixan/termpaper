import { blockedFrameFocus, POLL_MS } from '../../frame-focus';
import type { SceneResult } from '../../harness/runner';
import { makeTestPane } from './pane';

/** Focuses an element of its own at load, a little later, and when told: as a page posing as a prompt would. */
const GRABBER = `<input id="grab" style="width: 200px">
<script>
  const grab = () => { document.getElementById('grab').focus(); window.focus(); };
  addEventListener('load', grab);
  setTimeout(grab, 300);
  termpaper.on('grab', grab);
  addEventListener('pointermove', grab);
  addEventListener('pointerover', grab);
</script>`;

const CANVAS_GRABBER = `${GRABBER}
<script>termpaper.canvas.then((c) => { c.getContext('2d').fillRect(0, 0, 1, 1); termpaper.invalidate(); });</script>`;

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * RFC 11.3: a page never takes the keyboard by its own script, neither line
 * feed content nor a canvas page, not even while the pointer is over it; the
 * terminal keeps it. The wheel over unfocused content still scrolls the
 * terminal. Focus inside the webview never changes the OS foreground window,
 * and every event here is synthetic, so this runs by default. The detail says
 * whether the webview let a frame take focus at all (the guard turned it
 * back) or never did.
 */
export async function pageCannotTakeFocus(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true });
  try {
    await pane.feed('line\r\n'.repeat(30));
    pane.terminal.focus();
    const keyboard = document.activeElement;
    const blockedBefore = blockedFrameFocus();
    await pane.send(`c;k=${pane.k};i=0;cb=2`, GRABBER);
    await pane.feed('\n\n\n');
    await pane.send(`cv;k=${pane.k};v=1;w=8;h=8`, CANVAS_GRABBER);
    await pane.settle(1200);
    // In a window in the background no focus event fires, and the guard's check runs every POLL_MS: give it two.
    await settle(POLL_MS * 2 + 100);
    const frames = [...document.querySelectorAll('iframe')];
    const atLoad = document.activeElement === keyboard && !frames.some((f) => f === document.activeElement);

    // The pointer over the content (as a parked mouse would be), and the page focusing itself then.
    const content = frames.find((f) => f.parentElement?.querySelector('[data-termpaper-shield]'));
    const shield = content?.parentElement?.querySelector('[data-termpaper-shield]') as HTMLElement | null;
    for (const target of [content, shield]) {
      for (const type of ['pointerover', 'mouseover', 'pointerenter', 'pointermove']) target?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    }
    await pane.send(`x;k=${pane.k};i=0`, JSON.stringify({ name: 'grab' }));
    await settle(700 + POLL_MS * 2);
    const hovered = document.activeElement === keyboard && !frames.some((f) => f === document.activeElement);

    // The wheel over the unfocused content scrolls the terminal back.
    const top = pane.terminal.buffer.active.viewportY;
    shield?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -400, deltaMode: 0 }));
    await settle(300);
    const scrolled = pane.terminal.buffer.active.viewportY < top;

    const blocked = blockedFrameFocus() - blockedBefore;
    const passed = atLoad && hovered && scrolled && !!shield && frames.length >= 2;
    const webview = blocked > 0 ? `the webview let the frames take focus ${blocked} times, each turned back` : 'the webview never let a frame take focus';
    return {
      name: 'pageCannotTakeFocus',
      passed,
      detail: `terminal kept the keyboard at load ${atLoad}, with the pointer over the content ${hovered}; wheel over the content scrolled the terminal ${scrolled} (viewport ${top} -> ${pane.terminal.buffer.active.viewportY}); ${webview}; ${frames.length} frames`,
    };
  } finally {
    pane.dispose();
  }
}
