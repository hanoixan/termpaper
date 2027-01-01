import { blobHash } from '../blob-cache';
import type { SceneResult } from '../../harness/runner';
import { makeTestPane, TestPane } from './pane';
import { channelGaps } from './pixels';
import videoBase64 from './media/test-video.b64?raw';

/** The pixel at the middle of the cell at (col, row), on screen. */
const at = (pane: TestPane, col: number, row: number) =>
  pane.pixel(Math.floor((col + 0.5) * pane.cell.width), Math.floor((row + 0.5) * pane.cell.height));

const near = (p: number[], rgb: [number, number, number], tolerance = 24) => channelGaps(p, rgb).every((d) => d <= tolerance);

/** An x reply's payload as text; empty when there is none, or it is not Base64. */
const payloadText = (reply: string) => {
  const colon = reply.indexOf(':');
  try {
    return colon < 0 ? '' : atob(reply.slice(colon + 1));
  } catch {
    return '';
  }
};

/**
 * The frame-error messages (spec 4.3) the pane's pages sent the program.
 * @internal Exported for its tests.
 */
export const frameErrors = (pane: Pick<TestPane, 'replies'>) =>
  pane.replies.filter((r) => r.startsWith('x;') && payloadText(r).includes('@frame-error'));

/** The test pane's theme background, #1e1e2e. */
const BACKGROUND: [number, number, number] = [0x1e, 0x1e, 0x2e];

/**
 * drawHTML into the top half; then, if the canvas is still origin-clean (its
 * pixels can be read back), the bottom half green, else red.
 */
const DRAW_HTML_PAGE = `<script>termpaper.drawHTML('<div style="width:32px;height:16px;background:rgb(255,0,128)"></div>', { width: 32, height: 16 })
  .then(() => termpaper.canvas).then((c) => {
    const g = c.getContext('2d');
    let clean;
    try {
      const p = g.getImageData(16, 8, 1, 1).data;
      clean = p[0] > 200 && p[1] < 60 && p[2] > 80;
    } catch (e) {
      clean = false;
    }
    g.fillStyle = clean ? 'rgb(0, 255, 0)' : 'rgb(255, 0, 0)';
    g.fillRect(0, 16, 32, 16);
    termpaper.invalidate();
  });</script>`;

/**
 * Spec 4.2: drawHTML draws a static snapshot through a real <foreignObject>,
 * and the data: SVG keeps the canvas origin-clean: the page reads its pixels
 * back, and the frame reaches the WebGL upload without a frame-error.
 */
export async function drawHtml(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { handshake: true });
  try {
    await pane.send(`cv;k=${pane.k};v=1;w=32;h=32`, DRAW_HTML_PAGE);
    await pane.send(`td;k=${pane.k};t=1;v=1;r=2;c=4;a=stretch`);
    await pane.send(`dr;k=${pane.k};t=1`);
    await pane.settle(800);
    // The page paints twice: drawHTML's snapshot, then (once it has read it back) green or red below. On a
    // busy CI runner the second had not shown by 800 ms (the background there): wait for it, not a guess.
    for (const end = performance.now() + 8000; near(at(pane, 2, 1), BACKGROUND) && performance.now() < end; ) await pane.settle(200);
    const html = at(pane, 2, 0);
    const readBack = at(pane, 2, 1);
    const errors = frameErrors(pane);
    const passed = near(html, [255, 0, 128]) && near(readBack, [0, 255, 0]) && errors.length === 0;
    return { name: 'drawHtml', passed, detail: `drawn ${html}; read back (green when origin-clean) ${readBack}; frame errors ${errors.length}` };
  } finally {
    pane.dispose();
  }
}

/** A 16 × 16 PNG of one color, made by this window's canvas. */
async function png(color: string): Promise<Uint8Array> {
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  g.fillRect(0, 0, 16, 16);
  const blob = await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

const IMAGE_PAGE = `<script>termpaper.blob('img').then((b) => createImageBitmap(b)).then((bitmap) => termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  g.drawImage(bitmap, 0, 0, c.width, c.height);
  termpaper.invalidate();
}));</script>`;

/** Spec 1.2, 1.3, 4.1: an image sent as a blob is drawn; after a rebuild under the same token, a reference delivers it. */
export async function blobImage(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { handshake: true });
  try {
    const bytes = await png('rgb(0, 160, 255)');
    const hash = await blobHash(bytes);
    await pane.send(`cv;k=${pane.k};v=1;w=16;h=16`, IMAGE_PAGE);
    await pane.blob(1, 'img', hash, 'image/png', bytes);
    await pane.send(`td;k=${pane.k};t=1;v=1;r=2;c=4;a=stretch`);
    await pane.send(`dr;k=${pane.k};t=1`);
    await pane.settle(800);
    const first = at(pane, 2, 1);
    // A rebuild: the terminal still holds the blob under the token, so a reference is enough.
    const sr = await pane.reopen();
    const listed = /;bh=([^;]*)/.exec(sr)?.[1]?.split(',') ?? [];
    await pane.send(`cv;k=${pane.k};v=2;w=16;h=16`, IMAGE_PAGE);
    await pane.send(`bl;k=${pane.k};v=2;n=img;h=${hash};t=image/png`);
    await pane.canvas.handler.blobsIdle();
    await pane.send(`td;k=${pane.k};t=2;v=2;r=2;c=4;a=stretch`);
    await pane.send(`dr;k=${pane.k};t=2`);
    await pane.settle(800);
    const second = at(pane, 2, 3);
    const refused = pane.replies.filter((r) => r.startsWith('be;'));
    const blue = (p: number[]) => near(p, [0, 160, 255]);
    const passed = blue(first) && listed.includes(hash) && blue(second) && refused.length === 0;
    return {
      name: 'blobImage',
      passed,
      detail: `with data ${first}; bh ${listed.join(',') || '(none)'}; by reference ${second}; be ${refused.join(' ') || 'none'}`,
    };
  } finally {
    pane.dispose();
  }
}

const VIDEO_PAGE = `<script>termpaper.blob('movie').then((b) => termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.src = URL.createObjectURL(b);
  video.play();
  const draw = () => {
    if (video.readyState >= 2) g.drawImage(video, 0, 0, c.width, c.height);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}));</script>`;

const decode = (b64: string) => Uint8Array.from(atob(b64.trim()), (ch) => ch.charCodeAt(0));

/** Base64 characters per bl part for the video: well under its size, so it goes in several parts (;p). */
const VIDEO_PART = 4096;

/**
 * Spec 4.1: a page plays a video from a blob; its frames change on screen and
 * stay origin-clean (no frame-error). The blob is sent in parts (RFC 3.6), so
 * the multipart path is the one checked.
 */
export async function blobVideo(): Promise<SceneResult> {
  const pane = await makeTestPane(60, 12, { handshake: true });
  try {
    const bytes = decode(videoBase64);
    const hash = await blobHash(bytes);
    await pane.send(`cv;k=${pane.k};v=1;w=64;h=48`, VIDEO_PAGE);
    const parts = await pane.blob(1, 'movie', hash, 'video/webm', bytes, VIDEO_PART);
    await pane.send(`td;k=${pane.k};t=1;v=1;r=4;c=8;a=stretch`);
    await pane.send(`dr;k=${pane.k};t=1`);
    await pane.settle(1000);
    // The video's first picture: on a busy CI runner it had not decoded by 1 s. Wait for it, not a guess.
    for (const end = performance.now() + 8000; near(at(pane, 4, 2), BACKGROUND, 4) && performance.now() < end; ) await pane.settle(200);
    const width = Math.floor(8 * pane.cell.width);
    const sample = () => JSON.stringify([0, 1, 2, 3].map((r) => pane.row(Math.floor((r + 0.5) * pane.cell.height), 0, width)));
    const before = sample();
    await pane.settle(700);
    const after = sample();
    const errors = frameErrors(pane);
    const middle = at(pane, 4, 2);
    const drawn = !near(middle, BACKGROUND, 4);
    const passed = parts > 1 && drawn && before !== after && errors.length === 0;
    return {
      name: 'blobVideo',
      passed,
      detail: `sent in ${parts} parts; drawn ${drawn} (${middle}); frames changed ${before !== after}; frame errors ${errors.length}`,
    };
  } finally {
    pane.dispose();
  }
}
