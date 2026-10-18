import type { Terminal } from '@xterm/xterm';
import type { WebglAddon } from '@xterm/addon-webgl';
import { PaneProtocol } from '../../protocol/pane-protocol';
import { encodeBase64Utf8 } from '../../protocol/wire';
import { attachCanvasMode, CanvasMode } from '../attach';
import { nextFrames, readCanvasPixels, rendererCanvas } from './pixels';
import { makeTestTerminal, write } from './smoke';

/** The output-only scope key the scenes use. */
export const KEY = 'SLFTST';

export interface TestPane {
  terminal: Terminal;
  webgl: WebglAddon;
  canvas: CanvasMode;
  /** One cell, in device pixels. */
  readonly cell: { width: number; height: number };
  feed(text: string): Promise<void>;
  /** Send a 1338 message, with an optional UTF-8 payload. */
  send(body: string, payload?: string): Promise<void>;
  /** Let pages draw, then let the renderer show it. */
  settle(ms?: number): Promise<void>;
  pixel(x: number, y: number): number[];
  row(y: number, x0: number, x1: number): number[][];
  dispose(): void;
}

/** A real terminal, renderer and canvas mode, fed directly (no PTY). */
export async function makeTestPane(cols = 60, rows = 12): Promise<TestPane> {
  const { terminal, webgl, host } = makeTestTerminal(cols, rows);
  const protocol = new PaneProtocol({
    writeTerminal: (data) => terminal.write(data),
    writePty: () => {},
    metrics: () => ({ rows, cols, cellWidth: 8, cellHeight: 16, dpr: devicePixelRatio, widthPx: 0, heightPx: 0 }),
    requestFrame: (fn) => requestAnimationFrame(fn),
    promptConsent: () => {},
  });
  const canvas = attachCanvasMode(terminal, protocol);
  webgl.setTextureProvider(canvas.provider);
  const feed = async (text: string) => {
    protocol.feed(new TextEncoder().encode(text));
    await write(terminal, '');
    await nextFrames(2);
  };
  const pane: TestPane = {
    terminal,
    webgl,
    canvas,
    get cell() {
      return (terminal as any)._core._renderService.dimensions.device.cell as { width: number; height: number };
    },
    feed,
    send: (body, payload) => feed(`\x1b]1338;${body}${payload === undefined ? '' : ':' + encodeBase64Utf8(payload)}\x07`),
    settle: async (ms = 400) => {
      await new Promise((r) => setTimeout(r, ms));
      terminal.refresh(0, rows - 1);
      await nextFrames(3);
    },
    pixel: (x, y) => [...readCanvasPixels(rendererCanvas(terminal), x, y, 1, 1)],
    row: (y, x0, x1) => {
      const data = readCanvasPixels(rendererCanvas(terminal), x0, y, x1 - x0, 1);
      const out: number[][] = [];
      for (let i = 0; i < data.length; i += 4) out.push([data[i], data[i + 1], data[i + 2], data[i + 3]]);
      return out;
    },
    dispose: () => {
      protocol.dispose();
      terminal.dispose();
      host.remove();
    },
  };
  await pane.send(`sc;k=${KEY}`);
  return pane;
}
