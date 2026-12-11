import type { SceneResult } from '../../harness/runner';
import { base64, makeTestPane, PART } from './pane';
import { isBackground } from './seams';
import { log } from '../../log';

/**
 * A gzip bomb for the gzipBomb scene: `mib` MiB of zeros in about 1 KB per MiB, built without ever
 * holding the zeros. Each MiB is the same deflate block (1 MiB of zeros at level 9, full-flushed so it
 * stands alone), then an empty final block. The trailer's CRC is left 0: a receiver that inflated it
 * all would still fail at the very end, but only after holding every byte, which is what the scene
 * checks it does not do.
 */
const BLOCK_LENGTH = 1037;
const BLOCK_BYTES: ReadonlyArray<readonly [number, number]> = [
  [0, 0xec], [1, 0xc1], [2, 0x31], [3, 0x01], [7, 194], [8, 160], [9, 245], [10, 79], [11, 109], [12, 8],
  [13, 95], [14, 160], [1031, 62], [1032, 3], [1035, 0xff], [1036, 0xff],
];

/** @internal Exported for its tests. */
export function gzipBomb(mib: number): Uint8Array {
  const header = [0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff];
  const out = new Uint8Array(header.length + mib * BLOCK_LENGTH + 2 + 8);
  out.set(header);
  for (let i = 0; i < mib; i++) {
    const at = header.length + i * BLOCK_LENGTH;
    for (const [offset, value] of BLOCK_BYTES) out[at + offset] = value;
  }
  const end = header.length + mib * BLOCK_LENGTH;
  out[end] = 0x03; // an empty final block (fixed Huffman, end of block)
  const size = (mib * 1024 * 1024) >>> 0;
  new DataView(out.buffer).setUint32(end + 2 + 4, size, true);
  return out;
}

/** The whole heap the page uses, where the browser reports it (Chromium's performance.memory). */
function heapBytes(): number | null {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? memory.usedJSHeapSize : null;
}

/** Bomb size: 2 GiB of zeros in about 2 MB, sent as a canvas page in multipart parts. */
const BOMB_MIB = 2048;
/** How much the heap may grow while the bomb is handled: the 10 MiB cap plus room for the parts. */
const HEAP_BUDGET = 192 * 1024 * 1024;

/**
 * A gzip bomb (RFC 3.3, 3.5, 11): a z payload that inflates to 2 GiB is dropped at the 10 MiB cap,
 * without being inflated whole, and the pane goes on working: a page sent after it draws.
 */
export async function gzipBombScene(): Promise<SceneResult> {
  const pane = await makeTestPane();
  const warnings: string[] = [];
  const warn = log.warn;
  log.warn = (source: string, ...parts: unknown[]) => {
    warnings.push(parts.map(String).join(' '));
    warn(source, ...parts);
  };
  let peak = 0;
  const base = heapBytes();
  const sampler = setInterval(() => {
    const now = heapBytes();
    if (now !== null && base !== null) peak = Math.max(peak, now - base);
  }, 20);
  try {
    const b64 = base64(gzipBomb(BOMB_MIB));
    const started = performance.now();
    for (let at = 0; at < b64.length; at += PART) {
      const last = at + PART >= b64.length;
      const keys = at === 0 ? `cv;k=${pane.k};v=1;w=16;h=16;z` : `cv;k=${pane.k};v=1`;
      await pane.feed(`\x1b]1533;${keys}${at === 0 ? '' : ';q'}${last ? '' : ';p'}:${b64.slice(at, at + PART)}\x07`);
    }
    // Queued behind the bomb's gunzip: it draws only once the bomb has been dealt with.
    await pane.send(`cv;k=${pane.k};v=2;w=16;h=16`,
      `<script>termpaper.canvas.then((c) => { const g = c.getContext('2d'); g.fillStyle = '#0c0'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate(); });</script>`);
    await pane.send(`td;k=${pane.k};t=1;v=1;r=1;c=2`);
    await pane.send(`td;k=${pane.k};t=2;v=2;r=1;c=2`);
    await pane.send(`dr;k=${pane.k};t=2`);
    await pane.settle(800);
    const ms = Math.round(performance.now() - started);
    const drawn = pane.pixel(pane.cell.width, Math.floor(pane.cell.height / 2));
    const dropped = warnings.some((w) => /TooLargeError/.test(w));
    const works = !isBackground(drawn) && drawn[1] > 150 && drawn[0] < 60;
    const bounded = base === null || peak < HEAP_BUDGET;
    return {
      name: 'gzipBomb',
      passed: dropped && works && bounded,
      detail: `${b64.length} Base64 characters for ${BOMB_MIB} MiB; dropped: ${dropped} (${warnings.find((w) => /TooLargeError/.test(w)) ?? 'no warning'}); ` +
        `next page drew ${drawn.join(',')}; heap growth ${base === null ? 'not reported' : `${Math.round(peak / 1048576)} MiB peak`}; ${ms} ms`,
    };
  } finally {
    clearInterval(sampler);
    log.warn = warn;
    pane.dispose();
  }
}
