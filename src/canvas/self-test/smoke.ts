import { Terminal } from '@xterm/xterm';
import { WebglAddon } from '@xterm/addon-webgl';
import { deviceCell, nextFrames, readCanvasPixels, rendererCanvas } from './pixels';
import type { SceneResult } from '../../harness/runner';

/** Make a terminal with the vendored WebGL renderer, keeping its drawing buffer for readback. */
export function makeTestTerminal(cols = 80, rows = 24): { terminal: Terminal; webgl: WebglAddon; host: HTMLElement } {
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '0', top: '0', width: '1000px', height: '600px' });
  document.body.appendChild(host);
  const terminal = new Terminal({ cols, rows, fontSize: 14, allowTransparency: true, theme: { background: '#1e1e2e' } });
  terminal.open(host);
  const webgl = new WebglAddon(true);
  terminal.loadAddon(webgl);
  return { terminal, webgl, host };
}

export function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((r) => terminal.write(data, r));
}

/** The vendored WebGL renderer draws: a true-color red background shows red. */
export async function webglSmoke(): Promise<SceneResult> {
  const { terminal, host } = makeTestTerminal();
  try {
    await write(terminal, '\x1b[48;2;255;0;0m    \x1b[0m');
    await nextFrames(3);
    const cell = deviceCell(terminal);
    const p = readCanvasPixels(rendererCanvas(terminal), Math.floor(cell.width * 1.5), Math.floor(cell.height / 2), 1, 1);
    const passed = p[0] === 255 && p[1] === 0 && p[2] === 0;
    return { name: 'webglSmoke', passed, detail: `pixel ${[...p]}` };
  } finally {
    terminal.dispose();
    host.remove();
  }
}
