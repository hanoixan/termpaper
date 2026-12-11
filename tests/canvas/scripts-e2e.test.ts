import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { attachCanvasMode } from '../../src/canvas/attach';
import { PaneProtocol } from '../../src/protocol/pane-protocol';
import type { Consent } from '../../src/protocol/scopes';
import { fakeFactory, fromPage } from './fakes';
import { countingShortIds } from '../../src/protocol/scopes';

/**
 * The canvas checks in examples/canvas, end to end on the terminal's side: the
 * bytes each script wrote (captured against the Python client's FakeTerminal,
 * tests/fixtures/canvas-scripts) go through the pane's protocol and canvas mode
 * into the real vendored xterm, with pages faked.
 *   *.live.txt  a handshake scope (the terminal's replies stripped out)
 *   *.dry.txt   TP_DRY_RUN: an output-only scope
 */
const FIXTURES = resolve(__dirname, '../fixtures/canvas-scripts');
const STREAMS = [
  'image_mask.live', 'image_mask.dry', 'animate.live', 'custom_font.live', 'select_copy.live',
  'zoom_seams.live', 'nine_canvases.live', 'die_mid_run.dry',
];

/** Windows text-mode stdout: a lone LF goes out as CR LF. */
const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');

const write = (t: Terminal, data: string) => new Promise<void>((r) => t.write(data, r));

function pane(consent: Consent) {
  const terminal = new Terminal({ cols: 80, rows: 40, scrollback: 1000, allowProposedApi: true });
  const promptConsent = vi.fn();
  const protocol = new PaneProtocol({
    writeTerminal: (d) => terminal.write(d),
    writePty: () => {},
    metrics: () => ({ rows: 40, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 640 }),
    requestFrame: (fn) => fn(),
    promptConsent,
  }, undefined, consent, countingShortIds()); // the streams were captured against a test terminal that issued 1
  const { factory, pages } = fakeFactory();
  const mode = attachCanvasMode(terminal, protocol, factory);
  return { terminal, protocol, mode, pages, promptConsent };
}

async function play(name: string, consent: Consent) {
  const p = pane(consent);
  p.protocol.feed(new TextEncoder().encode(crlf(readFileSync(resolve(FIXTURES, `${name}.txt`), 'utf8'))));
  await new Promise((r) => setTimeout(r, 0));
  await write(p.terminal, '');
  return p;
}

describe('canvas check scripts, end to end', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  for (const name of STREAMS) {
    it(`${name}: with consent y, binds cells to textures that draw once the page sends a frame`, async () => {
      const p = await play(name, 'y');
      expect(p.promptConsent).not.toHaveBeenCalled();
      const bound = p.terminal.boundHandles();
      expect(bound.size).toBeGreaterThan(0);
      for (const page of p.pages) if (!page.destroyed) fromPage(page, '_frame');
      const drawable = [...bound].filter((h) => p.mode.provider.texture(h) !== undefined);
      expect(drawable.length).toBeGreaterThan(0);
      p.protocol.dispose();
      p.terminal.dispose();
    });

    it(`${name}: with consent p, shows one consent bar and makes no pages`, async () => {
      const p = await play(name, 'p');
      expect(p.promptConsent).toHaveBeenCalledTimes(1);
      expect(p.pages).toHaveLength(0);
      expect(p.terminal.boundHandles().size).toBe(0);
      p.protocol.dispose();
      p.terminal.dispose();
    });
  }

  describe('nine_canvases: nine live canvases against the limit of 8', () => {
    const stream = () => crlf(readFileSync(resolve(FIXTURES, 'nine_canvases.live.txt'), 'utf8'));
    /** The bars' handles in drawing order (the stream ends the scope, so look them up by their cells). */
    const handles = (p: ReturnType<typeof pane>) => {
      const all = [...p.terminal.boundHandles()].sort((a, b) => a - b);
      expect(all).toHaveLength(9);
      return all;
    };

    it('made all at once, canvas 1 freezes before its first frame and has nothing to show (RFC 9.8)', async () => {
      const p = await play('nine_canvases.live', 'y');
      for (const page of p.pages) if (!page.destroyed) fromPage(page, '_frame');
      await new Promise((r) => setTimeout(r, 0));
      const [first, ...rest] = handles(p);
      expect(p.mode.provider.texture(first)).toBeUndefined();
      for (const h of rest) expect(p.mode.provider.texture(h)).toBeDefined();
      p.protocol.dispose();
      p.terminal.dispose();
    });

    it('paced, so each page draws before the next canvas is made, canvas 1 freezes showing its last frame', async () => {
      const p = pane('y');
      const framed = new Set<object>();
      for (const part of stream().split(/(?=\x1b\]1533;)/)) {
        p.protocol.feed(new TextEncoder().encode(part));
        await new Promise((r) => setTimeout(r, 0));
        for (const page of p.pages) {
          if (!page.destroyed && !framed.has(page)) { framed.add(page); fromPage(page, '_frame'); }
        }
      }
      await write(p.terminal, '');
      await new Promise((r) => setTimeout(r, 0));
      expect(p.pages).toHaveLength(9);
      for (const h of handles(p)) expect(p.mode.provider.texture(h)).toBeDefined();
      p.protocol.dispose();
      p.terminal.dispose();
    });
  });
});
