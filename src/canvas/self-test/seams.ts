import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { SceneResult } from '../../harness/runner';
import { KEY, makeTestPane, TestPane } from './pane';
import type { Rgba } from './pixels';
import { nth } from '../../bounds';

/** A canvas filled with a 0–255 gradient, horizontal or vertical. */
const gradientPage = (vertical: boolean) => `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  const img = g.createImageData(c.width, c.height);
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const v = ${vertical ? 'y' : 'x'};
    const i = (y * c.width + x) * 4;
    img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  termpaper.invalidate();
});</script>`;

const BG: [number, number, number] = [0x1e, 0x1e, 0x2e];
export const isBackground = (p: Rgba) => p[0] === BG[0] && p[1] === BG[1] && p[2] === BG[2];

/** No gap (background showing) and no seam: neighbors differ by at most `step`, except next to `breaks`. */
function smooth(values: Rgba[], step: number, breaks: number[] = []): string | null {
  let previous: Rgba | undefined;
  for (const [i, value] of values.entries()) {
    if (isBackground(value)) return `background at ${i}`;
    if (previous && Math.abs(value[0] - previous[0]) > step && !breaks.some((b) => Math.abs(b - i) <= 1)) {
      return `jump ${previous[0]}→${value[0]} at ${i}`;
    }
    previous = value;
  }
  return null;
}

const column = (pane: TestPane, x: number, y0: number, y1: number) =>
  Array.from({ length: y1 - y0 }, (_, i) => pane.pixel(x, y0 + i));

/** Seams, gaps and edge modes (RFC 9.7.5), one pane per zoom. */
async function seamChecks(pane: TestPane): Promise<string | null> {
  const { width: cw, height: ch } = pane.cell;
  await pane.send(`cv;k=${KEY};v=1;w=256;h=16`, gradientPage(false));
  await pane.send(`cv;k=${KEY};v=2;w=16;h=256`, gradientPage(true));
  await pane.send(`td;k=${KEY};t=1;v=1;r=2;c=32;a=stretch`);
  await pane.send(`td;k=${KEY};t=2;v=1;r=1;c=8;a=stretch;ed=t`);
  await pane.send(`td;k=${KEY};t=3;v=1;r=1;c=8;a=stretch;ed=c`);
  await pane.send(`td;k=${KEY};t=4;v=2;r=8;c=2;a=stretch`);
  await pane.send(`dr;k=${KEY};t=1`);
  await pane.feed(`\x1b[5;1H\x1b]1338;d;k=${KEY};t=2\x07${' '.repeat(32)}\x1b]1338;d;k=${KEY}\x07`);
  await pane.feed(`\x1b[7;1H\x1b]1338;d;k=${KEY};t=3\x07${' '.repeat(16)}\x1b]1338;d;k=${KEY}\x07`);
  await pane.feed(`\x1b[1;41H`);
  await pane.send(`dr;k=${KEY};t=4`);
  await pane.settle();

  const inside = 32 * cw;
  const step = (span: number) => Math.ceil(256 / span) + 2;
  for (const y of [Math.floor(ch / 2), ch - 1, ch, Math.floor(ch * 1.5)]) {
    const f = smooth(pane.row(y, 0, inside), step(inside));
    if (f) return `inside, row ${y}: ${f}`;
  }
  for (let x = 0; x < inside; x += 7) {
    if (Math.abs(pane.pixel(x, ch - 1)[0] - pane.pixel(x, ch)[0]) > 2) return `inside: seam between texture rows at x ${x}`;
  }
  const tileSpan = 8 * cw;
  const tiled = smooth(pane.row(4 * ch + Math.floor(ch / 2), 0, 32 * cw), step(tileSpan), [1, 2, 3].map((k) => k * tileSpan));
  if (tiled) return `tile: ${tiled}`;
  const clamped = pane.row(6 * ch + Math.floor(ch / 2), 0, 16 * cw);
  const edge = nth(clamped, tileSpan - 1)[0];
  if (edge < 245) return `clamp: edge value ${edge}`;
  // Past the edge, clamp repeats the source's last texel (255), not the last pixel's
  // bilinear mix: at 4 texels per pixel that pixel is 253.5 (Geometry.taps).
  const lastTexel = 255;
  for (const [x, [red]] of clamped.entries()) {
    if (x >= tileSpan && Math.abs(red - lastTexel) > 1) return `clamp: ${red} past the edge at ${x}, last texel ${lastTexel}`;
  }
  const vertical = smooth(column(pane, 40 * cw + Math.floor(cw / 2), 0, 8 * ch), step(8 * ch));
  if (vertical) return `vertical: ${vertical}`;
  return null;
}

export async function seams(): Promise<SceneResult> {
  const failures: string[] = [];
  const webview = getCurrentWebview();
  try {
    for (const zoom of [1, 1.25, 1.5, 2]) {
      await webview.setZoom(zoom);
      await new Promise((r) => setTimeout(r, 400));
      const pane = await makeTestPane();
      try {
        const failure = await seamChecks(pane);
        if (failure) failures.push(`zoom ${zoom}: ${failure}`);
      } finally {
        pane.dispose();
      }
    }
  } finally {
    // A failed check must not leave the window zoomed for the scenes after it.
    await webview.setZoom(1);
  }
  return { name: 'seams', passed: failures.length === 0, detail: failures.join('; ') || 'no gaps or seams at zoom 1, 1.25, 1.5, 2' };
}
