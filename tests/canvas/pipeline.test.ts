import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachCanvasMode } from '../../src/canvas/attach';
import { PaneProtocol } from '../../src/protocol/pane-protocol';
import { encodeBase64Utf8 } from '../../src/protocol/wire';
import { createMockTerminal } from '../protocol/mock-terminal';
import { fakeFactory, fromPage } from './fakes';

const osc = (body: string) => `\x1b]1338;${body}\x07`;

function pane(placeholder = false) {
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
  });
  const { factory, pages } = fakeFactory(placeholder);
  const mode = attachCanvasMode(term, protocol, container, factory);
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
    expect(p.container.querySelector('.canvas-pages')).not.toBeNull();
    expect(p.mode.provider.texture(handle)).toBeUndefined();   // no frame yet: cells keep their text
    fromPage(p.pages[0], '_frame');
    expect(frames).toHaveBeenCalled();
    expect(p.mode.provider.texture(handle)).toMatchObject({ rows: 1, cols: 1, canvas: { frame: 1 } });
    p.term.flush();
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

  it('removes the page layer when the pane is disposed', () => {
    const p = pane();
    p.protocol.dispose();
    expect(p.container.querySelector('.canvas-pages')).toBeNull();
  });
});
