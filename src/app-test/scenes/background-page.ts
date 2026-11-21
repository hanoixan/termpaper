/**
 * Webpage backgrounds (src/background-page.ts, src-tauri/src/background_page.rs), with the real engine's
 * input: the check's page (harness/checks/assets/background_page.html, one red all over) shows behind the
 * panes as the window draws them; trusted clicks, a wheel turn and keys over the panes reach the panes and
 * never the page; with network access off the page's fetch to a server on 127.0.0.1 is refused and never
 * reaches it, with it on the fetch does, and even then the page cannot call the app's commands; the frame
 * is not rendered while the window is minimised; and Background type Image takes it away again.
 */
import type { SceneResult } from '../../harness/runner';
import { cdp, show, SW } from '../../harness/input';
import { until } from '../../harness/wait';
import { BACKGROUND_FRAME_ID } from '../../background-page';
import { getSettings, updateSetting } from '../../settings';
import { Checks, Ctx, examples, logMark, SETTLE, sleep, split, waitForLog } from '../app';

/** Where the scene's server listens (the harness check's is 48123: both may run on one machine). */
const PORT = 48124;
/** The colour the check's page paints all over. */
const RED = [0xcc, 0x00, 0x33];

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
}

/** `expression` (a promise's value awaited) in the background frame's own DevTools target; null if there is none. */
async function inPage<T>(expression: string): Promise<T | null> {
  const { targetInfos } = await cdp<{ targetInfos: TargetInfo[] }>('Target.getTargets', {}, null);
  for (const t of targetInfos.filter((x) => x.type === 'iframe' && x.url.includes('tpbg'))) {
    let sessionId: string | null = null;
    try {
      ({ sessionId } = await cdp<{ sessionId: string }>('Target.attachToTarget', { targetId: t.targetId, flatten: true }, null));
      const reply = await cdp<{ result?: { value?: T } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, null, sessionId);
      return reply.result?.value ?? null;
    } finally {
      if (sessionId) await cdp('Target.detachFromTarget', { sessionId }, null).catch(() => {});
    }
  }
  return null;
}

interface PageState {
  tag: string;
  fetch: string;
  pointer: number;
  keys: number;
  focus: number;
}

const pageState = () => inPage<PageState>('window.__backgroundTest ? JSON.parse(JSON.stringify(window.__backgroundTest)) : null');

/** The page of `tag` loaded, its fetch answered. */
const loaded = (tag: string) => until(async () => {
  const s = await pageState().catch(() => null);
  return s && s.tag === tag && s.fetch !== 'pending' ? s : null;
}, `the background page ${tag}`, 15000, 100);

/** The window's own pixels at client points (Page.captureScreenshot, from its surface, frames composited). */
async function pixels(points: { x: number; y: number }[]): Promise<number[][]> {
  const { data } = await cdp<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true }, null);
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0);
  const sx = bitmap.width / window.innerWidth;
  const sy = bitmap.height / window.innerHeight;
  return points.map((p) => [...g.getImageData(Math.floor(p.x * sx), Math.floor(p.y * sy), 1, 1).data.slice(0, 3)]);
}

/** Whether the page's animations are paused (the scheme's runtime styles them so while hidden). */
const PAUSED = "[...document.documentElement.children].some((e) => e.tagName === 'STYLE' && e.textContent.includes('animation-play-state:paused'))";

const red = (c: number[]) => c.every((v, i) => Math.abs(v - RED[i]!) <= 24);

export async function backgroundPage(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('backgroundPage');
  const w = ctx.main;
  const assets = `${examples()}\\..\\harness\\checks\\assets`;
  const url = (tag: string) => `file:///${assets.split('\\').join('/')}/background_page.html?tag=${tag}&port=${PORT}`;
  const keep = (['backgroundType', 'backgroundPageUrl', 'backgroundPageNetwork', 'backgroundImageOpacity', 'backgroundImagePath'] as const)
    .map((k) => [k, getSettings()[k]] as const);
  const frame = () => document.getElementById(BACKGROUND_FRAME_ID) as HTMLIFrameElement | null;
  try {
    const server = await split(ctx, 0, 'vertical');
    await w.run(server, `python -m http.server ${PORT} --bind 127.0.0.1 --directory "${assets}"`);
    await w.waitForBuffer(server, new RegExp(`Serving HTTP on 127\\.0\\.0\\.1 port ${PORT}`), 20000);
    const saw = async () => [...(await w.text(server)).matchAll(/"GET (\S+) HTTP/g)].map((m) => m[1]!);

    updateSetting('backgroundImageOpacity', 100);
    updateSetting('backgroundPageNetwork', false);
    updateSetting('backgroundType', 'webpage');
    updateSetting('backgroundPageUrl', url('suite-off'));
    const off = await c.step('the page with network access off', () => loaded('suite-off'));
    await until(() => document.documentElement.classList.contains('tp-background-page') || null, 'the panes to let the page through', 5000);
    const f = frame();
    c.ok(!!f && f.getAttribute('sandbox') === 'allow-scripts' && f.inert && f.tabIndex === -1 && getComputedStyle(f).pointerEvents === 'none',
      `the frame is sandboxed and takes no input: ${f?.outerHTML.slice(0, 200)}`);
    c.ok(off?.fetch === 'blocked', `network access off: the page's fetch was ${off?.fetch}`);

    // What the window draws over each pane where its text is not: the page.
    const panes = ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves().map((l) => l.container.getBoundingClientRect());
    const points = panes.map((r) => ({ x: r.left + r.width * 0.9, y: r.top + r.height * 0.85 }));
    const drawn = await pixels(points);
    c.ok(drawn.every(red), `the page behind the panes: ${JSON.stringify(drawn)}`);

    // Trusted input over the panes: a click on each, a wheel turn, keys typed into the first.
    for (const p of points) await w.input.click(p);
    await w.input.wheel(points[0]!, -120);
    await w.run(0, 'echo bg-suite-keys');
    await w.waitForBuffer(0, /^bg-suite-keys$/m, 10000);
    await w.input.type('rem nothing');
    await w.input.key('Escape');
    await sleep(SETTLE.pageEvent);
    const after = await pageState();
    c.ok(!!after && after.pointer === 0 && after.keys === 0 && after.focus === 0, `the page got none of the input: ${JSON.stringify(after)}`);
    c.ok(document.activeElement !== f, 'the frame never has the keyboard');

    // Minimised, the frame is not rendered: the page pauses.
    const minimized = await show(null, SW.SHOWMINNOACTIVE);
    try {
      if (minimized) {
        await c.step('the frame not rendered while minimised', () => until(() => frame()?.style.display === 'none' || null, 'the frame hidden', 5000));
        await c.step('the page paused while minimised', () => until(() => inPage<boolean>(PAUSED).then((p) => p || null), 'the page paused', 5000, 100));
      } else {
        c.note('the window could not be minimised here: its pause not checked');
      }
    } finally {
      if (minimized) await show(null, SW.SHOWNOACTIVATE);
    }
    await c.step('the frame rendered again once shown', () => until(() => frame()?.style.display === 'block' || null, 'the frame shown', 5000));
    if (minimized) await c.step('the page going on once shown', () => until(() => inPage<boolean>(PAUSED).then((p) => p === false || null), 'the page going on', 5000, 100));

    updateSetting('backgroundPageNetwork', true);
    updateSetting('backgroundPageUrl', url('suite-on'));
    const on = await c.step('the page with network access on', () => loaded('suite-on'));
    c.ok(on?.fetch === 'ok', `network access on: the page's fetch was ${on?.fetch}`);
    // Even so, the app's commands are out of its reach (it has no origin of its own: Origin null).
    // WebView2 gives every frame the IPC script and its key: the page tries both its invoke and a request of
    // its own to the IPC endpoint with that key (its policy lets it reach http: with network access on).
    const invoked = await inPage<string>(`(async () => {
      const t = window.__TAURI_INTERNALS__;
      if (!t) return 'no IPC script';
      try { await t.invoke('list_shells'); return 'invoked'; } catch (e) { return 'refused: ' + String(e).slice(0, 80); }
    })()`);
    c.ok(invoked !== null && invoked !== 'no IPC script', `the page has no IPC script to try (the scene would prove nothing): ${invoked}`);
    c.ok(invoked !== 'invoked', `the page could call the app's commands: ${invoked}`);
    c.note(`the page's try at a command: ${invoked}`);
    const raw = await inPage<string>(`(async () => {
      // The key is the IPC script's own, but a page can catch it as the script sets its header.
      let key = '';
      const set = Headers.prototype.set;
      Headers.prototype.set = function (n, v) { if (String(n).toLowerCase() === 'tauri-invoke-key') key = v; return set.call(this, n, v); };
      try { await window.__TAURI_INTERNALS__?.invoke('list_shells'); } catch (e) {}
      Headers.prototype.set = set;
      if (!key) return 'no key caught';
      try {
        const r = await fetch('http://ipc.localhost/list_shells', { method: 'POST', body: '{}', headers: {
          'Content-Type': 'application/json', 'Tauri-Callback': '1', 'Tauri-Error': '2', 'Tauri-Invoke-Key': String(key) } });
        const text = await r.text();
        return r.ok ? 'answered: ' + text.slice(0, 80) : 'refused ' + r.status + ': ' + text.slice(0, 80);
      } catch (e) { return 'refused: ' + String(e).slice(0, 80); }
    })()`);
    c.ok(!!raw && raw !== 'no key caught' && !raw.startsWith('answered'), `the page's own request to the IPC endpoint, with the key it caught: ${raw}`);
    c.note(`its own request to the IPC endpoint: ${raw}`);
    await sleep(SETTLE.nothingHappens);
    const requests = await saw();
    c.ok(requests.includes('/ping-suite-on'), `network access on: the server saw ${JSON.stringify(requests)}`);
    c.ok(!requests.some((p) => /^\/(ping|nav)-suite-off/.test(p)), `network access off: the server was reached: ${JSON.stringify(requests)}`);

    // Network access off, the page sends its own frame to the server: refused, by the app's frame-src (the
    // document reports the violation, which this scene expects) or by the frame guard first (engine.rs logs
    // it), whichever WebView2 asks first; the request never leaves.
    const violations: string[] = [];
    const heard = (e: SecurityPolicyViolationEvent) => violations.push(`${e.effectiveDirective} ${e.blockedURI}`);
    document.addEventListener('securitypolicyviolation', heard);
    const mark = await logMark();
    try {
      updateSetting('backgroundPageNetwork', false);
      updateSetting('backgroundPageUrl', `${url('suite-nav-off')}&nav=1`);
      await c.step('the page trying to leave', () => until(async () => violations.find((v) => v.includes(`127.0.0.1:${PORT}`))
        ?? (await waitForLog(/a frame's navigation away from its page was refused/, mark, 1).catch(() => null)), 'its navigation refused', 15000, 200));
      await sleep(1500);
    } finally {
      document.removeEventListener('securitypolicyviolation', heard);
    }
    c.ok(violations.every((v) => v.startsWith('frame-src ')), `only the frame's navigation was refused in the app's document: ${JSON.stringify(violations)}`);
    const later = await saw();
    c.ok(!later.some((p) => /^\/(ping|nav)-suite(-nav)?-off/.test(p)), `network access off: the server was reached: ${JSON.stringify(later)}`);

    // Back to an image: the frame goes.
    updateSetting('backgroundType', 'image');
    await c.step('the frame gone for an image', () => until(() => (!frame() && !document.documentElement.classList.contains('tp-background-page')) || null, 'the frame to go', 5000));
  } finally {
    for (const [k, v] of keep) updateSetting(k, v as never);
  }
  return c.result();
}
