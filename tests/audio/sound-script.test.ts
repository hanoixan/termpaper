import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { attachCanvasMode } from '../../src/canvas/attach';
import { PaneProtocol } from '../../src/protocol/pane-protocol';
import { LineFeedHandler } from '../../src/protocol/handlers/line-feed';
import { SegmentManager } from '../../src/segment-manager';
import { AudioPages, followMute } from '../../src/audio/pages';
import { WindowAudio } from '../../src/audio/window-audio';
import { fakeFactory } from '../canvas/fakes';
import { allowWarnings, LOADED_NOT_SENT } from '../fixtures/console';

/**
 * examples/canvas/sound.py (its TP_DRY_RUN stream) in the app's wiring: a
 * canvas page and line feed content that are refused sound, each with its
 * icon once the window is unmuted, in a window that starts muted or not.
 */
const STREAM = readFileSync(resolve(__dirname, '../fixtures/canvas-scripts/sound.dry.txt'), 'utf8')
  .replace(/\r?\n/g, '\r\n') // Windows text-mode stdout
  .replace(/\x1b\]1533;sc;k=\w+;x\x07/, ''); // live, tp.run() keeps the scope open
const write = (t: Terminal, d: string) => new Promise<void>((r) => t.write(d, r));
const tick = () => new Promise((r) => setTimeout(r, 0));

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.innerHTML = '';
});

async function app(startMuted: boolean) {
  let muted = false;
  const call = vi.fn(async (cmd: string, args?: { muted?: boolean }) => {
    if (cmd === 'set_window_muted') muted = !!args?.muted;
    return { muted, playingAudio: false };
  });
  const audio = new WindowAudio(call as never, (async () => () => {}) as never, null, () => 'main');
  const frames: (() => void)[] = [];
  let now = 0;
  const pages = new AudioPages({ now: () => now, raf: (f) => frames.push(f), caf: () => {} });
  disposers.push(() => pages.dispose());
  followMute(pages, audio); // as getAudioPages does, before start resolves (window/chrome.ts does not await it)
  await audio.start(startMuted);
  const step = () => { now += 100; frames.splice(0).forEach((f) => f()); };

  const root = document.createElement('div');
  document.body.appendChild(root);
  const terminal = new Terminal({ cols: 80, rows: 24, scrollback: 1000, allowProposedApi: true });
  disposers.push(() => terminal.dispose());
  const el = document.createElement('div');
  const screen = document.createElement('div');
  screen.className = 'xterm-screen';
  el.appendChild(screen);
  root.appendChild(el);
  Object.defineProperty(terminal, 'element', { value: el });
  screen.getBoundingClientRect = () => ({ left: 0, top: 0, right: 640, bottom: 384, width: 640, height: 384 }) as DOMRect;
  (terminal as unknown as { cellAt: unknown }).cellAt = (x: number, y: number) =>
    ({ col: Math.floor(x / 8), line: Math.floor(y / 16), width: 8, height: 16 });
  const segments = new SegmentManager(root);
  segments.init(terminal);
  const protocol = new PaneProtocol({
    writeTerminal: (d) => terminal.write(d), writePty: () => {},
    metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
    requestFrame: (fn) => fn(), promptConsent: () => {},
  }, undefined, 'y');
  protocol.addHandler(new LineFeedHandler(segments, protocol, pages));
  const { factory, pages: canvasPages } = fakeFactory();
  attachCanvasMode(terminal, protocol, factory, pages);
  protocol.feed(new TextEncoder().encode(STREAM));
  await tick();
  await write(terminal, '');
  await tick();
  return { audio, pages, step, canvasPages, root };
}

const blocked = (source: Window) =>
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_audio', data: { state: 'blocked' } }, source }));

describe('sound.py in the app\'s wiring', () => {
  for (const startMuted of [true, false]) {
    it(`shows both icons once the window is unmuted (starting ${startMuted ? 'muted' : 'unmuted'})`, async () => {
      allowWarnings(LOADED_NOT_SENT);
      const t = await app(startMuted);
      const canvas = t.canvasPages[0];
      const content = t.root.querySelector('iframe');
      expect(canvas).toBeDefined();
      expect(content?.contentWindow).toBeTruthy();
      content!.getBoundingClientRect = () => ({ left: 0, top: 200, right: 640, bottom: 328, width: 640, height: 128 }) as DOMRect;
      blocked(canvas.window);
      blocked(content!.contentWindow!);
      t.step();
      const shown = () => [t.pages.iconOf(canvas.window), t.pages.iconOf(content!.contentWindow!)]
        .map((icon) => icon?.style.display === 'block');
      expect(shown()).toEqual(startMuted ? [false, false] : [true, true]); // a muted window shows no icons
      await t.audio.setMuted(false);
      t.step();
      expect(shown()).toEqual([true, true]);
    });
  }
});
