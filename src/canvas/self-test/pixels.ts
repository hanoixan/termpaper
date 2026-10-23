import type { Terminal } from '@xterm/xterm';

export function nextFrames(n: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(n);
  });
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
