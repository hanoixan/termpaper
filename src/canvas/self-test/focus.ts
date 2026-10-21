import { blockedFrameFocus } from '../../frame-focus';
import type { SceneResult } from './index';
import { makeTestPane } from './pane';

/** Focuses an element of its own at load and again a little later, as a page posing as a prompt would. */
const GRABBER = `<input id="grab" style="width: 200px">
<script>
  const grab = () => { document.getElementById('grab').focus(); window.focus(); };
  addEventListener('load', grab);
  setTimeout(grab, 300);
</script>`;

const CANVAS_GRABBER = `${GRABBER}
<script>termpaper.canvas.then((c) => { c.getContext('2d').fillRect(0, 0, 1, 1); termpaper.invalidate(); });</script>`;

/**
 * RFC 11.3: a page never takes the keyboard by its own script, neither line
 * feed content nor a canvas page; the terminal keeps it. Focus inside the
 * webview never changes the OS foreground window, so this runs by default.
 * The detail says whether the webview let the frame take focus at all (the
 * guard turned it back) or never did.
 */
export async function pageCannotTakeFocus(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true });
  try {
    pane.terminal.focus();
    const keyboard = document.activeElement;
    const blockedBefore = blockedFrameFocus();
    await pane.send(`c;k=${pane.k};i=0;h=3`, GRABBER);
    await pane.feed('\n\n\n');
    await pane.send(`cv;k=${pane.k};v=1;w=8;h=8`, CANVAS_GRABBER);
    await pane.settle(1200);
    const frames = [...document.querySelectorAll('iframe')];
    const active = document.activeElement;
    const blocked = blockedFrameFocus() - blockedBefore;
    const passed = active === keyboard && !frames.some((f) => f === active) && frames.length >= 2;
    const which = active === keyboard ? 'the terminal kept the keyboard' : `the keyboard is on ${active?.tagName ?? 'nothing'}`;
    const webview = blocked > 0 ? `the webview let the frames take focus ${blocked} times, each turned back` : 'the webview never let a frame take focus';
    return { name: 'pageCannotTakeFocus', passed, detail: `${which}; ${webview}; ${frames.length} frames` };
  } finally {
    pane.dispose();
  }
}
