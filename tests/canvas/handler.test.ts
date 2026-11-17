import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasHandler, COLLECT_EVERY_MS } from '../../src/protocol/handlers/canvas';
import { PAGE_QUEUE_BYTES } from '../../src/protocol/limits';
import { fakeContext, fakeFactory, fakeTerminal, fromPage, liveScope, message, outputScope } from './fakes';

const html = '<script></script>';

function setup() {
  const terminal = fakeTerminal();
  const { ctx, sent } = fakeContext();
  const { factory, pages } = fakeFactory();
  const handler = new CanvasHandler(terminal, ctx, factory, document.createElement('div'));
  void handler.handle(message('cv;k=1;v=1;w=64;h=32', html), liveScope);
  void handler.handle(message('td;k=1;t=1;v=1;r=2;c=3'), liveScope);
  const def = () => handler.registry.lookup(handler.scopeId(liveScope), 1)!;
  return { terminal, ctx, sent, pages, handler, def };
}

describe('CanvasHandler', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('takes a canvas lifetime from its cv, and from a cv that replaces its page (spec 1.1)', () => {
    const t = setup();
    expect(t.handler.canvas(liveScope, 1)!.lifetime).toBe('f');
    void t.handler.handle(message('cv;k=1;v=2;w=8;h=8;l=r', html), liveScope);
    expect(t.handler.canvas(liveScope, 2)!.lifetime).toBe('r');
    void t.handler.handle(message('cv;k=1;v=1;l=r', '<p>new</p>'), liveScope);
    expect(t.handler.canvas(liveScope, 1)!.lifetime).toBe('r');
    void t.handler.handle(message('cv;k=1;v=1', '<p>newer</p>'), liveScope);
    expect(t.handler.canvas(liveScope, 1)!.lifetime).toBe('f');
  });

  it('defines canvas pages and textures on them, and ignores textures on undefined canvases', () => {
    const t = setup();
    expect(t.pages.map((p) => [p.width, p.height])).toEqual([[64, 32]]);
    expect(t.def()).toMatchObject({ rows: 2, cols: 3 });
    void t.handler.handle(message('td;k=1;t=2;v=9'), liveScope);
    expect(t.handler.registry.lookup(t.handler.scopeId(liveScope), 2)).toBeUndefined();
  });

  it('ignores a td for a new texture id that has no v', () => {
    const t = setup();
    void t.handler.handle(message('td;k=1;t=2;r=1;c=1'), liveScope);
    expect(t.handler.registry.lookup(t.handler.scopeId(liveScope), 2)).toBeUndefined();
  });

  it('needs w and h for a new canvas id, and swaps the page of an existing one', () => {
    const t = setup();
    void t.handler.handle(message('cv;k=1;v=2', html), liveScope);
    expect(t.pages).toHaveLength(1);
    const record = t.handler.canvas(liveScope, 1)!;
    void t.handler.handle(message('cv;k=1;v=1', '<p>new</p>'), liveScope);
    expect(t.pages).toHaveLength(2);
    expect(t.handler.canvas(liveScope, 1)).toBe(record);
  });

  it('sets and clears the pen in stream order', () => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    expect(t.terminal.pen).toBeNull();
    t.terminal.flush();
    expect(t.terminal.pen).toEqual({ handle: t.def().handle, mask: { kind: 'any' }, offset: [0, 0] });
    void t.handler.handle(message('d;k=1'), liveScope);
    t.terminal.flush();
    expect(t.terminal.pen).toBeNull();
  });

  it('builds offset and glyph pens', () => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1;o=1,-2'), liveScope);
    t.terminal.flush();
    expect(t.terminal.pen!.offset).toEqual([1, -2]);
    void t.handler.handle(message('d;k=1;t=1;u=65;n=2'), liveScope);
    t.terminal.flush();
    expect(t.terminal.pen!.glyph).toMatchObject({ base: 65, count: 2, handles: [t.def().handle] });
  });

  it('ends the run on an undefined texture', () => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    void t.handler.handle(message('d;k=1;t=9'), liveScope);
    t.terminal.flush();
    expect(t.terminal.pen).toBeNull();
  });

  it('lets only the pen\'s own scope end its run', () => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    void t.handler.handle(message('d;k=BBBBBB'), outputScope);
    t.terminal.flush();
    expect(t.terminal.pen).not.toBeNull();
  });

  it('draws a rectangle with the texture\'s pen, then ends the run; nothing for an undefined texture', () => {
    const t = setup();
    void t.handler.handle(message('dr;k=1;t=1'), liveScope);
    void t.handler.handle(message('dr;k=1;t=9'), liveScope);
    t.terminal.flush();
    expect(t.terminal.calls).toEqual([`pen:${t.def().handle}`, 'rect:2x3', 'pen:none']);
  });

  it('ignores a dr wider than the screen or taller than both the screen and 1000 rows', () => {
    const t = setup();
    void t.handler.handle(message('td;k=1;t=2;v=1;r=1001;c=3'), liveScope);
    void t.handler.handle(message('td;k=1;t=3;v=1;r=1;c=81'), liveScope);
    void t.handler.handle(message('td;k=1;t=4;v=1;r=1000;c=80'), liveScope);
    void t.handler.handle(message('dr;k=1;t=2'), liveScope);
    void t.handler.handle(message('dr;k=1;t=3'), liveScope);
    void t.handler.handle(message('dr;k=1;t=4'), liveScope);
    t.terminal.flush();
    const handle = t.handler.registry.lookup(t.handler.scopeId(liveScope), 4)!.handle;
    expect(t.terminal.calls).toEqual([`pen:${handle}`, 'rect:1000x80', 'pen:none']);
    t.terminal.rows = 1200;
    t.terminal.calls.length = 0;
    void t.handler.handle(message('dr;k=1;t=2'), liveScope);
    t.terminal.flush();
    expect(t.terminal.calls).toContain('rect:1001x3');
  });

  it('relays page messages as x on v, and program x to the page', () => {
    const t = setup();
    fromPage(t.pages[0], 'click', { at: 3 });
    expect(t.sent).toEqual([{ cmd: 'x', keys: [['k', '1'], ['v', '1']], payload: btoa('{"name":"click","data":{"at":3}}') }]);
    void t.handler.handle(message('x;k=1;v=1', '{"name":"update","data":[1]}'), liveScope);
    expect(t.pages[0].posted).toEqual([{ name: 'update', data: [1] }]);
  });

  it('drops reserved names in either direction (RFC 7.2)', () => {
    const t = setup();
    for (const name of ['_x', '_frame_error_', '_input', '_']) fromPage(t.pages[0], name, {});
    fromPage(t.pages[0], 'click', 1);
    expect(t.sent.map((s) => s.payload)).toEqual([btoa('{"name":"click","data":1}')]);
    for (const name of ['_canvas', '_blob', '_x']) void t.handler.handle(message('x;k=1;v=1', JSON.stringify({ name, data: 1 })), liveScope);
    expect(t.pages[0].posted).toEqual([]);
  });

  it('cx freezes and releases canvas ids; tx releases texture ids', () => {
    const t = setup();
    const record = t.handler.canvas(liveScope, 1)!;
    void t.handler.handle(message('cx;k=1;v=1'), liveScope);
    expect(record.state).toBe('frozen');
    expect(t.handler.canvas(liveScope, 1)).toBeUndefined();
    void t.handler.handle(message('tx;k=1;t=1'), liveScope);
    expect(t.handler.registry.size).toBe(0);
    expect(t.sent).toEqual([]);
  });

  it('tells a handshake program when the terminal freezes its canvas, not when the program did', () => {
    const t = setup();
    t.handler.host.freeze(t.handler.canvas(liveScope, 1)!, 'limit');
    expect(t.sent).toEqual([{ cmd: 'e', keys: [['k', '1'], ['v', '1']], payload: null }]);
  });

  it('on scope end, freezes its canvases, releases its textures and clears its pen', () => {
    const t = setup();
    const record = t.handler.canvas(liveScope, 1)!;
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    t.terminal.flush();
    t.handler.scopeEnded(liveScope, 'lapsed');
    t.terminal.flush();
    expect(record.state).toBe('frozen');
    expect(t.handler.registry.size).toBe(0);
    expect(t.terminal.pen).toBeNull();
  });

  it.each([[133, 'A'], [7, 'file://host/home'], [9, '9;C:\\']])('ends the run at a prompt mark: OSC %i;%s', (ident, data) => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    t.terminal.flush();
    t.terminal.osc(ident, data);
    expect(t.terminal.pen).toBeNull();
  });

  it('keeps the run through other OSC 133 and 9 sequences', () => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    t.terminal.flush();
    t.terminal.osc(133, 'C');
    t.terminal.osc(9, '4;1;50');
    expect(t.terminal.pen).not.toBeNull();
  });

  it('collects: discards frozen canvases whose textures no cell uses', async () => {
    const t = setup();
    const record = t.handler.canvas(liveScope, 1)!;
    void t.handler.handle(message('cx;k=1;v=1'), liveScope);
    void t.handler.handle(message('tx;k=1;t=1'), liveScope);
    await new Promise((r) => setTimeout(r, 0));
    t.handler.collect();
    expect(record.state).toBe('discarded');
  });

  it('drops a frozen still no cell shows a while after it freezes, without waiting for the budget', async () => {
    const t = setup();
    const record = t.handler.canvas(liveScope, 1)!;
    vi.useFakeTimers();
    try {
      void t.handler.handle(message('cx;k=1;v=1'), liveScope);
      void t.handler.handle(message('tx;k=1;t=1'), liveScope);
      await vi.advanceTimersByTimeAsync(0);
      expect(record.state).toBe('frozen');
      await vi.advanceTimersByTimeAsync(COLLECT_EVERY_MS);
      expect(record.state).toBe('discarded');
    } finally {
      vi.useRealTimers();
      t.handler.dispose();
    }
  });

  it('keeps a frozen still a cell shows, and looks again while it is held', async () => {
    const t = setup();
    void t.handler.handle(message('td;k=1;t=1;v=1;r=1;c=1'), liveScope);
    const handle = t.handler.registry.lookup(t.handler.scopeId(liveScope), 1)!.handle;
    const record = t.handler.canvas(liveScope, 1)!;
    t.terminal.bound.add(handle);
    vi.useFakeTimers();
    try {
      void t.handler.handle(message('tx;k=1;t=1'), liveScope);
      void t.handler.handle(message('cx;k=1;v=1'), liveScope);
      await vi.advanceTimersByTimeAsync(COLLECT_EVERY_MS);
      expect(record.state).toBe('frozen');
      // Its row gone from the buffer: the next look drops it.
      t.terminal.bound.delete(handle);
      await vi.advanceTimersByTimeAsync(COLLECT_EVERY_MS);
      expect(record.state).toBe('discarded');
    } finally {
      vi.useRealTimers();
      t.handler.dispose();
    }
  });

  it('collects: keeps an orphan a cell still uses, sweeps one no cell uses', () => {
    const t = setup();
    void t.handler.handle(message('td;k=1;t=2;v=1;r=1;c=1'), liveScope);
    const scope = t.handler.scopeId(liveScope);
    const keep = t.handler.registry.lookup(scope, 1)!.handle;
    const drop = t.handler.registry.lookup(scope, 2)!.handle;
    void t.handler.handle(message('tx;k=1;t=1'), liveScope);
    void t.handler.handle(message('tx;k=1;t=2'), liveScope);
    t.terminal.bound.add(keep);
    t.handler.collect();
    expect(t.handler.registry.get(keep)).toBeDefined();
    expect(t.handler.registry.get(drop)).toBeUndefined();
  });

  it('ignores a malformed d as a whole: the run goes on', () => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    t.terminal.flush();
    for (const body of ['d;k=1;t=99999', 'd;k=1;t=x', 'd;k=1;t=1;o=zz', 'd;k=1;t=1;u=x', 'd;k=1;t=1;u=65;n=0']) {
      void t.handler.handle(message(body), liveScope);
    }
    t.terminal.flush();
    expect(t.terminal.pen).not.toBeNull();
  });

  it('ends the run on a well-formed t that is not defined', () => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    void t.handler.handle(message('d;k=1;t=500'), liveScope);
    t.terminal.flush();
    expect(t.terminal.pen).toBeNull();
  });

  it('refuses a td past the texture limit with le, to a handshake program only (RFC 3.8)', () => {
    const terminal = fakeTerminal();
    const { ctx, sent } = fakeContext();
    const handler = new CanvasHandler(terminal, ctx, fakeFactory().factory, document.createElement('div'), undefined, { textures: 2 });
    void handler.handle(message('cv;k=1;v=1;w=8;h=8', html), liveScope);
    void handler.handle(message('td;k=1;t=1;v=1'), liveScope);
    void handler.handle(message('td;k=1;t=2;v=1'), liveScope);
    expect(sent).toEqual([]);
    void handler.handle(message('td;k=1;t=3;v=1'), liveScope);
    void handler.handle(message('td;k=1;t=10;v=1;g=2x1'), liveScope);
    expect(sent).toEqual([
      { cmd: 'le', keys: [['k', '1'], ['c', 'td'], ['t', '3']], payload: null },
      { cmd: 'le', keys: [['k', '1'], ['c', 'td'], ['t', '10']], payload: null },
    ]);
    void handler.handle(message('cv;k=BBBBBB;v=1;w=8;h=8', html), outputScope);
    void handler.handle(message('td;k=BBBBBB;t=1;v=1'), outputScope);
    expect(sent).toHaveLength(2);
  });

  it('holds an x for a page that holds too much until the page loads (RFC 3.8)', async () => {
    const terminal = fakeTerminal();
    const { ctx } = fakeContext();
    const { factory, pages } = fakeFactory(false, true);
    const handler = new CanvasHandler(terminal, ctx, factory, document.createElement('div'));
    void handler.handle(message('cv;k=1;v=1;w=8;h=8', html), liveScope);
    const big = JSON.stringify({ name: 'big', data: 'x'.repeat(100) });
    pages[0].backlog!.bytes = PAGE_QUEUE_BYTES;
    const held = handler.handle(message('x;k=1;v=1', big), liveScope);
    expect(held).toBeInstanceOf(Promise);
    expect(pages[0].posted).toEqual([]);
    pages[0].markLoaded();
    await held;
    expect(pages[0].posted).toEqual([{ name: 'big', data: 'x'.repeat(100) }]);
  });
});
