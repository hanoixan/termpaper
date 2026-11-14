import { pageRender } from '../../freeze/page-render';
import { CAPTURE_CLASS, ScreenCapture } from '../../freeze/screen-capture';
import type { Still } from '../../freeze/still';
import type { SceneResult } from '../../harness/runner';
import { makeTestPane, TestPane } from './pane';
import { channelGaps, rendererCanvas } from './pixels';
import videoBase64 from './media/test-video.b64?raw';

/**
 * Spike tolerance (spec 1, success criterion 2): at most 0.7% of pixels more than 24 apart in any channel.
 * @internal Exported for its tests.
 */
export const FIDELITY_CHANNEL = 24;
/** @internal Exported for its tests. */
export const FIDELITY_FRACTION = 0.007;

/**
 * The share of RGBA pixels with any channel more than FIDELITY_CHANNEL apart.
 * @internal Exported for its tests.
 */
export function differingPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let bad = 0;
  const n = Math.min(a.length, b.length) / 4;
  for (let i = 0; i < n * 4; i += 4) {
    if (channelGaps(a.subarray(i, i + 4), b.subarray(i, i + 4)).some((d) => d > FIDELITY_CHANNEL)) bad++;
  }
  return n ? bad / n : 1;
}

/** A still's RGBA, drawn at `width` × `height` (default its own size). */
function pixels(still: Still, width = still.width, height = still.height): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d')!;
  if (still.bitmap) g.drawImage(still.bitmap, 0, 0, width, height);
  return g.getImageData(0, 0, width, height).data;
}

/** b scaled to a's size, compared with it. */
const differing = (a: Still, b: Still) => differingPixels(pixels(a), pixels(b, a.width, a.height));

const percent = (share: number) => `${(share * 100).toFixed(2)}%`;
const near = (p: ArrayLike<number>, rgba: number[], tolerance = FIDELITY_CHANNEL) => channelGaps(p, rgba).every((d) => d <= tolerance);
const BACKGROUND = [0x1e, 0x1e, 0x2e];

/** The pixel at the middle of cell (col, row), on screen. */
const cell = (pane: TestPane, col: number, row: number) =>
  pane.pixel(Math.floor((col + 0.5) * pane.cell.width), Math.floor((row + 0.5) * pane.cell.height));

const line = (pane: TestPane, y: number) => pane.terminal.buffer.active.getLine(y)?.translateToString(true) ?? '';

/** The pane's live content frame. */
const frameOf = (pane: TestPane) => pane.terminal.element!.querySelector<HTMLIFrameElement>('.xterm-screen iframe');

/** The live frame as it looks now, by screen capture (exact alpha): the reference a still is compared with. */
async function reference(frame: HTMLIFrameElement): Promise<Still | null> {
  const r = frame.getBoundingClientRect();
  return new ScreenCapture().capture(frame, { width: r.width, height: r.height });
}

/** Waits until the pane's `index`-th freeze is done and its frame has been replaced, at most `ms`. */
async function frozen(pane: TestPane, frame: HTMLIFrameElement, index = 0, ms = 8000) {
  const end = performance.now() + ms;
  while (performance.now() < end && !(pane.freezes[index]?.done && !frame.isConnected)) await new Promise((r) => setTimeout(r, 50));
  return pane.freezes[index] ?? null;
}

/** Shows `html` as line feed content of `rows` rows in an output-only pane, lets it draw, and returns its frame. */
async function content(pane: TestPane, html: string, rows: number, keys = '') {
  await pane.send(`c;k=${pane.k};i=0;h=${rows}${keys}`, html);
  await pane.feed('\n'.repeat(rows));
  await pane.settle(800);
  const frame = frameOf(pane);
  if (!frame) throw new Error('no line feed content');
  return frame;
}

const SMALL = `<div style="font: 16px sans-serif; color: rgb(255, 255, 255); padding: 4px">
  <b style="color: rgb(255, 200, 0)">Frozen</b> text over <span style="background: rgba(0, 128, 255, 0.5)">half-transparent blue</span>
</div>
<div style="width: 160px; height: 20px; background: linear-gradient(90deg, rgb(255, 0, 0), rgba(0, 255, 0, 0.3))"></div>`;

/** Spec 2.2, 2.3: small content ends; page render makes a still within tolerance of the live frame, and replaces the frame. */
export async function freezePageSmall(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true });
  try {
    const frame = await content(pane, SMALL, 4);
    const live = await reference(frame);
    await pane.send(`sc;k=${pane.k};x`);
    const record = await frozen(pane, frame);
    const share = live && record?.still ? differing(record.still, live) : 1;
    const shown = !!pane.terminal.element!.querySelector('.xterm-screen img.termpaper-still');
    const passed = record?.made === 'page' && share <= FIDELITY_FRACTION && !frame.isConnected && shown;
    return { name: 'freezePageSmall', passed, detail: `made by ${record?.made ?? 'nothing'}; ${percent(share)} of pixels differ; frame gone ${!frame.isConnected}; still shown ${shown}` };
  } finally {
    pane.dispose();
  }
}

// The video is shown at its own size (64 x 48): the compositor scales video from YUV at the
// display size, which a still cannot reproduce, so an upscaled small video differs by about 1%.
const HEAVY = `<style>
  @keyframes slide { from { transform: translateX(0); } to { transform: translateX(300px); } }
  #mover { width: 40px; height: 40px; background: rgb(255, 0, 128); animation: slide 2s linear infinite; }
  canvas, video { display: inline-block; vertical-align: top; margin: 2px; }
</style>
<div id="mover"></div>
<canvas id="c2d" width="120" height="60"></canvas><canvas id="gl" width="120" height="60"></canvas><video id="v" muted autoplay loop width="64" height="48" src="data:video/webm;base64,${videoBase64.trim()}"></video>
<script>
  const g = document.getElementById('c2d').getContext('2d');
  let t = 0;
  let running = true;
  (function draw() {
    if (!running) return;
    g.fillStyle = 'rgb(' + (t % 255) + ', 80, 200)';
    g.fillRect(0, 0, 120, 60);
    t += 3;
    requestAnimationFrame(draw);
  })();
  const gl = document.getElementById('gl').getContext('webgl');
  gl.clearColor(0.1, 0.9, 0.3, 1);
  gl.clear(gl.COLOR_BUFFER_BIT); // drawn once, then idle: page render needs preserveDrawingBuffer
  termpaper.on('hold', () => {
    running = false;
    for (const a of document.getAnimations()) a.pause();
    document.getElementById('v').pause();
  });
</script>`;

/**
 * Spec 2.3: heavy content (a CSS animation, a 2D canvas, an idle WebGL canvas,
 * a video). The page holds still first, so the reference and the still show
 * the same moment; the still must match within tolerance, WebGL included.
 */
export async function freezePageHeavy(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true });
  try {
    const frame = await content(pane, HEAVY, 9);
    await pane.send(`x;k=${pane.k};i=0`, JSON.stringify({ name: 'hold' }));
    await pane.settle(400);
    const live = await reference(frame);
    const began = performance.now();
    await pane.send(`sc;k=${pane.k};x`);
    const record = await frozen(pane, frame);
    const ms = Math.round(performance.now() - began);
    const share = live && record?.still ? differing(record.still, live) : 1;
    const shown = !!pane.terminal.element!.querySelector('.xterm-screen img.termpaper-still');
    const passed = record?.made === 'page' && share <= FIDELITY_FRACTION && !frame.isConnected && shown;
    return { name: 'freezePageHeavy', passed, detail: `made by ${record?.made ?? 'nothing'} in ${ms} ms; ${percent(share)} of pixels differ; frame gone ${!frame.isConnected}; still shown ${shown}` };
  } finally {
    pane.dispose();
  }
}

const WEDGED = `<div style="width: 100%; height: 100%; background: rgba(255, 160, 0, 0.6)"></div>
<script>termpaper.on('wedge', () => setTimeout(() => { const end = Date.now() + 4000; while (Date.now() < end) {} }, 0));</script>`;
// Wedged for 4 s, well past the 2 s page render timeout, not forever: a destroyed
// frame's script keeps running, and a renderer process another frame keeps alive
// would stay busy, hanging every page put in it later in the run.

/** Spec 2.5: a wedged script does not answer the page render; after 2 s screen capture makes the still instead. */
export async function freezeFallbackWedged(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true });
  try {
    const frame = await content(pane, WEDGED, 3);
    const live = await reference(frame);
    await pane.send(`x;k=${pane.k};i=0`, JSON.stringify({ name: 'wedge' }));
    const wedged = performance.now();
    await pane.settle(300);
    const began = performance.now();
    await pane.send(`sc;k=${pane.k};x`);
    const record = await frozen(pane, frame);
    const ms = Math.round(performance.now() - began);
    const share = live && record?.still ? differing(record.still, live) : 1;
    const passed = JSON.stringify(record?.tried) === '["page","screen"]' && record?.made === 'screen' && ms >= 2000 && ms < 3000 &&
      share <= FIDELITY_FRACTION && !frame.isConnected;
    // Let the wedge run out, so the frames of the scenes after this one are not held up.
    await new Promise((r) => setTimeout(r, Math.max(0, wedged + 4500 - performance.now())));
    return { name: 'freezeFallbackWedged', passed, detail: `tried ${record?.tried.join(', ')}; made by ${record?.made ?? 'nothing'} after ${ms} ms; ${percent(share)} of pixels differ; frame gone ${!frame.isConnected}` };
  } finally {
    pane.dispose();
  }
}

const SOLID = (colour: string) =>
  `<script>termpaper.canvas.then((c) => { const g = c.getContext('2d'); g.fillStyle = '${colour}'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate(); });</script>`;

/** Spec 2.1, 3.1: an l=r canvas's scope ends: the canvas goes, its cells are erased to blank, and their rows are marked. */
export async function disappearCanvas(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12);
  try {
    await pane.send(`cv;k=${pane.k};v=1;w=32;h=32;l=r`, SOLID('rgb(0, 200, 255)'));
    await pane.send(`td;k=${pane.k};t=1;v=1;r=3;c=6;a=stretch`);
    await pane.send(`dr;k=${pane.k};t=1`);
    await pane.feed('under\r\n');
    await pane.settle(800);
    const drawn = cell(pane, 2, 1);
    await pane.send(`sc;k=${pane.k};x`);
    await pane.settle(300);
    const after = cell(pane, 2, 1);
    const bound = [0, 1, 2].some((y) => [0, 1, 2, 3, 4, 5].some((x) => pane.terminal.getCellBinding(y, x) !== undefined));
    const marked = pane.collapse.marked();
    const passed = near(drawn, [0, 200, 255]) && near(after, BACKGROUND) && !bound && JSON.stringify(marked) === '[0,1,2]' && line(pane, 3) === 'under';
    return { name: 'disappearCanvas', passed, detail: `drawn ${drawn}; after ${after}; cells still bound ${bound}; marked ${marked.join(',')}; line 3 "${line(pane, 3)}"` };
  } finally {
    pane.dispose();
  }
}

/** Spec 2.2, 3.1: l=r content ends: it goes at once, and its rows are marked. */
export async function disappearContent(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true });
  try {
    const frame = await content(pane, '<div style="width: 100%; height: 100%; background: rgb(255, 0, 255)"></div>', 3, ';l=r');
    // Line feed content shows through a transparent hole in the renderer's canvas.
    const hole = cell(pane, 2, 1);
    await pane.send(`sc;k=${pane.k};x`);
    await pane.settle(300);
    const marked = pane.collapse.marked();
    const left = pane.terminal.element!.querySelectorAll('.xterm-screen iframe, .xterm-screen img').length;
    const passed = hole[3] === 0 && !frame.isConnected && left === 0 && JSON.stringify(marked) === '[0,1,2]' && pane.freezes.length === 0;
    return { name: 'disappearContent', passed, detail: `hole ${hole}; frame gone ${!frame.isConnected}; left ${left}; marked ${marked.join(',')}; freezes ${pane.freezes.length}` };
  } finally {
    pane.dispose();
  }
}

/**
 * Spec 1.3, 3.2: an output-only program shows l=r content and an l=r canvas
 * and prints a line; the shell's prompt mark ends its scope, both vanish, and
 * in the same mark their blank rows are deleted: the line moves to the top.
 */
export async function collapseAtPrompt(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true });
  try {
    await content(pane, '<div style="width: 100%; height: 100%; background: rgb(255, 0, 255)"></div>', 3, ';l=r');
    await pane.send(`cv;k=${pane.k};v=1;w=32;h=32;l=r`, SOLID('rgb(0, 200, 255)'));
    await pane.send(`td;k=${pane.k};t=1;v=1;r=2;c=6;a=stretch`);
    await pane.send(`dr;k=${pane.k};t=1`);
    await pane.feed('after\r\n');
    await pane.settle(800);
    const before = line(pane, 5);
    await pane.feed('\x1b]133;A\x07$ ');
    await pane.settle(400);
    const lines = [0, 1, 2].map((y) => line(pane, y));
    const left = pane.terminal.element!.querySelectorAll('.xterm-screen iframe, .xterm-screen img').length;
    const passed = before === 'after' && lines[0] === 'after' && lines[1] === '$ ' && left === 0 && pane.collapse.marked().length === 0;
    return { name: 'collapseAtPrompt', passed, detail: `line 5 before "${before}"; lines now ${JSON.stringify(lines)}; items left ${left}` };
  } finally {
    pane.dispose();
  }
}

// Fixed to the frame's edges: height 100% of the document's auto-height body would be 0 tall.
const HALF_RED = '<div style="position: fixed; inset: 0; background: rgba(255, 0, 0, 0.5)"></div>';

/** A pixel of a still, at its middle. */
function middle(still: Still): Uint8ClampedArray {
  const p = pixels(still);
  const i = ((Math.floor(still.height / 2) * still.width) + Math.floor(still.width / 2)) * 4;
  return p.slice(i, i + 4);
}

/**
 * Spec 2.3 (Windows): with Screen capture, content on screen ends; DevTools
 * captures it with exact alpha (half-transparent red stays half-transparent),
 * it matches a page render of the same frame, and the terminal is shown again.
 */
export async function freezeScreenOnScreen(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true, capture: 'screen' });
  try {
    const frame = await content(pane, HALF_RED, 3);
    const r = frame.getBoundingClientRect();
    const page = await pageRender(frame, { width: r.width, height: r.height });
    // Its PNG decoded, to compare pixels with (a page render sends no bitmap where it can encode one).
    const rendered = page?.png ? { bitmap: await createImageBitmap(page.png), width: page.width, height: page.height } : page;
    // The terminal's visibility (its pixels cannot tell: a line feed pane's renderer draws the
    // default background transparent): visible before, hidden while Rust captures, visible after.
    const terminal = rendererCanvas(pane.terminal);
    const before = getComputedStyle(terminal).visibility;
    let during: string | null = null;
    let polling = true;
    const poll = (async () => {
      while (polling && during === null) {
        if (document.documentElement.classList.contains(CAPTURE_CLASS)) during = getComputedStyle(terminal).visibility;
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
    await pane.send(`sc;k=${pane.k};x`);
    const record = await frozen(pane, frame);
    polling = false;
    await poll;
    const p = record?.still ? middle(record.still) : new Uint8ClampedArray(4);
    const share = rendered && record?.still ? differing(record.still, rendered) : 1;
    rendered?.bitmap?.close();
    const hidden = document.documentElement.classList.contains(CAPTURE_CLASS);
    await pane.settle(200);
    const after = getComputedStyle(terminal).visibility;
    const terminalHidden = before === 'visible' && during === 'hidden';
    const passed = record?.made === 'screen' && near(p, [255, 0, 0, 128], 8) && share <= FIDELITY_FRACTION && terminalHidden && !hidden && after === 'visible';
    return { name: 'freezeScreenOnScreen', passed, detail: `made by ${record?.made ?? 'nothing'}; middle ${[...p]}; ${percent(share)} differ from a page render; terminal ${before} before, ${during ?? 'never seen'} during the capture, ${after} after; capture class left ${hidden}` };
  } finally {
    pane.dispose();
  }
}

// The video sits in a corner, under the half-transparent green, away from the middle that is checked.
// Started by play(), not autoplay: a muted autoplay video out of view may be paused by the browser itself.
const TICKING = `<video id="v" muted loop width="16" height="12" style="position: fixed; left: 0; top: 0" src="data:video/webm;base64,${videoBase64.trim()}"></video>
<div style="position: fixed; inset: 0; background: rgba(0, 255, 0, 0.5)"></div>
<script>
  const v = document.getElementById('v');
  v.play().catch(() => {});
  setInterval(() => window.parent.postMessage({ type: 'termpaper', name: 'tick' }, '*'), 50);
  window.addEventListener('message', (e) => {
    if (e.data?.name === 'played?') window.parent.postMessage({ type: 'termpaper', name: 'played', t: v.currentTime, paused: v.paused }, '*');
  });
</script>`;

/** How far the frame's video has played, asked by message (its own timers may be stopped); null if it does not answer in 1 s. */
function played(frame: HTMLIFrameElement): Promise<{ t: number; paused: boolean } | null> {
  return new Promise((resolve) => {
    const done = (answer: { t: number; paused: boolean } | null) => {
      window.removeEventListener('message', on);
      clearTimeout(timer);
      resolve(answer);
    };
    const on = (event: MessageEvent) => {
      if (event.source === frame.contentWindow && event.data?.name === 'played') done({ t: event.data.t, paused: event.data.paused });
    };
    const timer = setTimeout(() => done(null), 1000);
    window.addEventListener('message', on);
    frame.contentWindow?.postMessage({ name: 'played?' }, '*');
  });
}

/** Quiet windows of 200 ms in a row that count as the timers having stopped. */
const QUIET_WINDOWS = 3;

/**
 * Spec 2.4 (Windows): content scrolled out of view ends with Screen capture.
 * It cannot be captured, so it is paused: its timers and its video stop. Scrolled
 * back into view, it is captured and destroyed.
 */
export async function freezeScreenOffScreen(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { lineFeed: true, capture: 'screen' });
  let ticks = 0;
  const count = (event: MessageEvent) => {
    if (event.data?.name === 'tick') ticks++;
  };
  window.addEventListener('message', count);
  try {
    const frame = await content(pane, TICKING, 3);
    await pane.feed('\r\n'.repeat(30)); // scrolled out: Termpaper hides the frame
    await pane.settle(300);
    // Live off screen: ticking, and the video playing.
    const ticking = ticks;
    const t0 = await played(frame);
    await new Promise((r) => setTimeout(r, 500));
    const t1 = await played(frame);
    const playing = !!t0 && !!t1 && t1.t > t0.t;
    await pane.send(`sc;k=${pane.k};x`);
    // Paused: no ticks for QUIET_WINDOWS windows in a row, while the frame is still there.
    let quiet = 0;
    for (let i = 0; i < 30 && quiet < QUIET_WINDOWS; i++) {
      const seen = ticks;
      await new Promise((r) => setTimeout(r, 200));
      quiet = ticks === seen ? quiet + 1 : 0;
    }
    const stopped = quiet >= QUIET_WINDOWS;
    const t2 = await played(frame);
    await new Promise((r) => setTimeout(r, 600));
    const t3 = await played(frame);
    const videoStopped = !!t2 && !!t3 && t2.paused && t3.t === t2.t;
    const waited = frame.isConnected && !pane.freezes[0]?.done;
    pane.terminal.scrollToTop();
    const record = await frozen(pane, frame);
    const p = record?.still ? middle(record.still) : new Uint8ClampedArray(4);
    const passed = ticking > 0 && playing && stopped && videoStopped && waited && record?.made === 'screen' && near(p, [0, 255, 0, 128], 8) && !frame.isConnected;
    const at = (t: { t: number; paused: boolean } | null) => (t ? `${t.t.toFixed(3)}${t.paused ? ' paused' : ''}` : 'no answer');
    return {
      name: 'freezeScreenOffScreen',
      passed,
      detail: `ticks before ${ticking}; video off screen ${at(t0)} → ${at(t1)}; ticks stopped ${stopped} (${quiet} quiet windows); video after the pause ${at(t2)} → ${at(t3)}; waited off screen ${waited}; made by ${record?.made ?? 'nothing'}; middle ${[...p]}; frame gone ${!frame.isConnected}`,
    };
  } finally {
    window.removeEventListener('message', count);
    pane.dispose();
  }
}
