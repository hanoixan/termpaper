import type { Terminal } from '@xterm/xterm';

export function nextFrames(n: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(n);
  });
}

/** A pixel: red, green, blue and alpha, 0–255. */
export type Rgba = [number, number, number, number];

/** RGBA bytes, four to a pixel. */
export function toPixels(data: Uint8ClampedArray): Rgba[] {
  const out: Rgba[] = [];
  for (let i = 0; i + 3 < data.length; i += 4) {
    const [r = 0, g = 0, b = 0, a = 0] = data.subarray(i, i + 4);
    out.push([r, g, b, a]);
  }
  return out;
}

/** For each channel of `want`, how far `have`'s is from it: NaN (near nothing) where `have` has none. */
export function channelGaps(have: ArrayLike<number>, want: ArrayLike<number>): number[] {
  return Array.from(want, (v, i) => Math.abs((have[i] ?? NaN) - v));
}

/** Copy part of a canvas (WebGL ones need preserveDrawingBuffer) into RGBA bytes. */
export function readCanvasPixels(canvas: HTMLCanvasElement, x: number, y: number, w: number, h: number): Uint8ClampedArray {
  const copy = document.createElement('canvas');
  copy.width = w;
  copy.height = h;
  const g = copy.getContext('2d')!;
  g.drawImage(canvas, x, y, w, h, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

/** A terminal's cell size in device pixels, which its canvas is drawn in. */
export function deviceCell(terminal: Terminal): { width: number; height: number } {
  const size = terminal.cellSize();
  if (!size) throw new Error('the terminal is not open');
  return size.device;
}

/** The WebGL addon's canvas: the one in .xterm-screen that is not the link layer. */
export function rendererCanvas(terminal: Terminal): HTMLCanvasElement {
  const canvases = [...terminal.element!.querySelectorAll<HTMLCanvasElement>('.xterm-screen canvas')];
  const found = canvases.find((c) => !c.classList.contains('xterm-link-layer'));
  if (!found) throw new Error('no WebGL canvas');
  return found;
}
