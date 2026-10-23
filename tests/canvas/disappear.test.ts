import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasHandler } from '../../src/protocol/handlers/canvas';
import { fakeContext, fakeFactory, fakeTerminal, fromPage, liveScope, message, tick } from './fakes';

function setup(l = 'r', limits?: { live: number; frozenBytes: number }) {
  const terminal = fakeTerminal();
  terminal.erasedLines = [3, 4];
  const { ctx, sent } = fakeContext();
  const { factory, pages } = fakeFactory();
  const notify = { frame: vi.fn(), changed: vi.fn(), frozen: vi.fn(), vacated: vi.fn() };
  const handler = new CanvasHandler(terminal, ctx, factory, document.createElement('div'), notify, limits);
  void handler.handle(message(`cv;k=1;v=1;w=8;h=8;l=${l}`, '<p>'), liveScope);
  void handler.handle(message('td;k=1;t=1;v=1;r=2;c=2'), liveScope);
  const handle = handler.registry.lookup(handler.scopeId(liveScope), 1)!.handle;
  return { terminal, sent, pages, notify, handler, handle };
}

describe('l=r canvases (spec 2.1)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('on scope end: removed without a still, then, in stream order, its cells erased and their rows marked', () => {
    const t = setup();
    const record = t.handler.canvas(liveScope, 1)!;
    t.handler.scopeEnded(liveScope, 'ended');
    expect(record.state).toBe('discarded');
    expect(record.still).toBeNull();
    expect(t.pages[0].destroyed).toBe(true);
    expect(t.pages[0].snapshot).not.toHaveBeenCalled();
    expect(t.notify.frozen).toHaveBeenCalledWith(record); // input to it ends
    expect(t.terminal.erased).toEqual([]);
    t.terminal.flush();
    expect(t.terminal.erased).toEqual([[t.handle]]);
    expect(t.notify.vacated).toHaveBeenCalledWith([3, 4]);
  });

  it('on cx and on the channel ending, the same', () => {
    const a = setup();
    void a.handler.handle(message('cx;k=1;v=1'), liveScope);
    a.terminal.flush();
    expect(a.terminal.erased).toEqual([[a.handle]]);
    const b = setup();
    void b.handler.handle(message('e;k=1;v=1'), liveScope);
    b.terminal.flush();
    expect(b.terminal.erased).toEqual([[b.handle]]);
  });

  it('at the live-canvas limit, removed, and the program told with e', () => {
    const t = setup('r', { live: 1, frozenBytes: 1e9 });
    void t.handler.handle(message('cv;k=1;v=2;w=8;h=8', '<p>'), liveScope);
    t.terminal.flush();
    expect(t.pages[0].destroyed).toBe(true);
    expect(t.terminal.erased).toEqual([[t.handle]]);
    expect(t.sent).toContainEqual({ cmd: 'e', keys: [['k', '1'], ['v', '1']], payload: null });
  });

  it('marks nothing when no normal-buffer cell was bound', () => {
    const t = setup();
    t.terminal.erasedLines = [];
    t.handler.scopeEnded(liveScope, 'ended');
    t.terminal.flush();
    expect(t.notify.vacated).not.toHaveBeenCalled();
  });

  it('its page is destroyed at once, and relays nothing more', () => {
    const t = setup();
    const page = t.pages[0];
    void t.handler.handle(message('e;k=1;v=1'), liveScope);
    expect(page.destroyed).toBe(true);
    fromPage(page, 'click', 1);
    expect(t.sent.filter((s) => s.cmd === 'x')).toEqual([]);
  });

  it('erases nothing, and never handle 0, for a canvas no texture was cut from', () => {
    const t = setup();
    void t.handler.handle(message('cv;k=1;v=2;w=8;h=8;l=r', '<p>'), liveScope);
    void t.handler.handle(message('cx;k=1;v=2'), liveScope);
    t.terminal.flush();
    expect(t.terminal.erased).toEqual([]);
  });

  it('ends a draw run whose pen draws its texture, at the erase, so no cell is drawn into it after', () => {
    const t = setup();
    void t.handler.handle(message('d;k=1;t=1'), liveScope);
    t.terminal.flush();
    expect(t.terminal.pen?.handle).toBe(t.handle);
    void t.handler.handle(message('cx;k=1;v=1'), liveScope);
    t.terminal.flush();
    expect(t.terminal.pen).toBeNull();
    expect(t.terminal.calls.slice(-2)).toEqual([`erase:${t.handle}`, 'pen:none']);
  });

  it('leaves a draw run with another canvas\'s pen open', () => {
    const t = setup();
    void t.handler.handle(message('cv;k=1;v=2;w=8;h=8', '<p>'), liveScope);
    void t.handler.handle(message('td;k=1;t=2;v=2'), liveScope);
    void t.handler.handle(message('d;k=1;t=2'), liveScope);
    t.terminal.flush();
    const other = t.terminal.pen!.handle;
    void t.handler.handle(message('cx;k=1;v=1'), liveScope);
    t.terminal.flush();
    expect(t.terminal.erased).toEqual([[t.handle]]);
    expect(t.terminal.pen?.handle).toBe(other);
  });

  it('l=f canvases still freeze to their last frame, erasing nothing', async () => {
    const t = setup('f');
    fromPage(t.pages[0], '_frame', { placeholder: 'f1' });
    t.handler.scopeEnded(liveScope, 'ended');
    t.terminal.flush();
    await tick();
    expect(t.handler.host.liveRecords()).toEqual([]);
    expect(t.terminal.erased).toEqual([]);
    expect(t.pages[0].snapshot).toHaveBeenCalled();
  });
});
