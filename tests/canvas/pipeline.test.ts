import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachCanvasMode } from '../../src/canvas/attach';
import { PaneProtocol } from '../../src/protocol/pane-protocol';
import type { Consent } from '../../src/protocol/scopes';
import { encodeBase64Utf8 } from '../../src/protocol/wire';
import { createMockTerminal } from '../protocol/mock-terminal';
import { fakeFactory, fromPage } from './fakes';

const osc = (body: string) => `\x1b]1533;${body}\x07`;

function pane(placeholder = false, consent: Consent = 'y') {
  document.body.innerHTML = '';
  const term = createMockTerminal();
  term.queueWrites = true;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const protocol = new PaneProtocol({
    writeTerminal: (d) => term.write(d),
    writePty: () => {},
    metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 17, dpr: 1, widthPx: 640, heightPx: 408 }),
    requestFrame: (fn) => fn(),
    promptConsent: vi.fn(),
  }, undefined, consent); // granted unless a test asks: content shows
  const { factory, pages } = fakeFactory(placeholder);
  const mode = attachCanvasMode(term, protocol, factory);
  return { term, protocol, mode, pages, container };
}

describe('canvas pipeline', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('runs a program\'s canvas, texture and draw run through to the pen and the provider', () => {
    const p = pane();
    const frames = vi.fn();
    p.mode.provider.onFrame(frames);
    p.protocol.feed(new TextEncoder().encode(
      osc('sc;k=AAAAAA') + osc(`cv;k=AAAAAA;v=1;w=8;h=8:${encodeBase64Utf8('<p>')}`) + osc('td;k=AAAAAA;t=1;v=1') +
      osc('d;k=AAAAAA;t=1') + 'hi' + osc('d;k=AAAAAA'),
    ));
    const handle = p.mode.handler.registry.lookup(p.mode.handler.scopeId(p.protocol.scopes.find('AAAAAA')!), 1)!.handle;
    expect(document.querySelector('.canvas-pages')).not.toBeNull();
    expect(p.mode.provider.texture(handle)).toBeUndefined();   // no frame yet: cells keep their text
    fromPage(p.pages[0], '_frame');
    expect(frames).toHaveBeenCalled();
    expect(p.mode.provider.texture(handle)).toMatchObject({ rows: 1, cols: 1, canvas: { frame: 1 } });
    p.term.flush();
    expect(p.term.setDrawPen.mock.calls.map(([pen]: [{ handle: number } | null]) => pen?.handle ?? null)).toEqual([handle, null]);
  });

  it('holds a draw run behind the consent bar, and on Allow binds its cells as their text is printed (RFC 6.7)', async () => {
    const p = pane(false, 'p');
    p.protocol.feed(new TextEncoder().encode(
      osc('sc;k=AAAAAA') + osc(`cv;k=AAAAAA;v=1;w=8;h=8:${encodeBase64Utf8('<p>')}`) + osc('td;k=AAAAAA;t=1;v=1') +
      osc('d;k=AAAAAA;t=1') + 'hi' + osc('d;k=AAAAAA') + 'after',
    ));
    p.term.flush();
    expect(p.term.setDrawPen).not.toHaveBeenCalled();
    expect(p.pages).toHaveLength(0);
    p.protocol.setConsent('y');
    await new Promise((resolve) => setTimeout(resolve, 0));
    p.term.flush();
    const handle = p.mode.handler.registry.lookup(p.mode.handler.scopeId(p.protocol.scopes.find('AAAAAA')!), 1)!.handle;
    expect(p.term.setDrawPen.mock.calls.map(([pen]: [{ handle: number } | null]) => pen?.handle ?? null)).toEqual([handle, null]);
  });

  it('keeps cells on their own text until the page has drawn, even if its source is a loaded placeholder', () => {
    const p = pane(true);
    p.protocol.feed(new TextEncoder().encode(
      osc('sc;k=AAAAAA') + osc(`cv;k=AAAAAA;v=1;w=8;h=8:${encodeBase64Utf8('<p>')}`) + osc('td;k=AAAAAA;t=1;v=1'),
    ));
    const handle = p.mode.handler.registry.lookup(p.mode.handler.scopeId(p.protocol.scopes.find('AAAAAA')!), 1)!.handle;
    expect(p.pages[0].source).not.toBeNull();
    expect(p.mode.provider.texture(handle)).toBeUndefined();
    fromPage(p.pages[0], '_frame');
    expect(p.mode.provider.texture(handle)).toBeDefined();
  });

  it('ends a draw run at the shell\'s next prompt mark, even if the program never did', () => {
    const p = pane();
    p.protocol.feed(new TextEncoder().encode(
      osc('sc;k=AAAAAA') + osc(`cv;k=AAAAAA;v=1;w=8;h=8:${encodeBase64Utf8('<p>')}`) + osc('td;k=AAAAAA;t=1;v=1') + osc('d;k=AAAAAA;t=1') + 'hi',
    ));
    p.term.flush();
    expect(p.term.pen).not.toBeNull();
    p.term.osc(9, '9;C:\Users');
    expect(p.term.pen).toBeNull();
  });

  it('looks again at what is on screen when the window is hidden or shown, and finds pages again after output (RFC 3.8)', () => {
    const p = pane();
    const refresh = vi.spyOn(p.protocol.pages, 'refresh');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(refresh).toHaveBeenCalledTimes(1);
    p.protocol.dispose();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('removes the page layer when the pane is disposed', () => {
    const p = pane();
    p.protocol.dispose();
    expect(document.querySelector('.canvas-pages')).toBeNull();
  });

  it('keeps the page layer out of the pane container, so splitting the pane never moves (and reloads) its pages', () => {
    const p = pane();
    const layer = document.querySelector<HTMLElement>('.canvas-pages')!;
    expect(p.container.contains(layer)).toBe(false);
    expect(layer.parentElement).toBe(document.body);
    // As split-view does: the leaf's container moves into a new split container.
    const split = document.createElement('div');
    document.body.replaceChild(split, p.container);
    split.appendChild(p.container);
    expect(layer.isConnected).toBe(true);
    expect(layer.parentElement).toBe(document.body);
    // Fixed and invisible, but on screen, so the webview keeps animating the pages.
    expect(layer.style.position).toBe('fixed');
    expect(layer.style.opacity).toBe('0');
    expect(layer.style.pointerEvents).toBe('none');
  });
});
