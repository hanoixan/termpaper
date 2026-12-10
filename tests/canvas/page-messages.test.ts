import { beforeEach, describe, expect, it, vi } from 'vitest';
import { log } from '../../src/log';
import { CanvasHandler } from '../../src/protocol/handlers/canvas';
import { forgetSendWarnings } from '../../src/protocol/channel';
import { fakeContext, fakeFactory, fakeTerminal, fromPage, liveScope, message } from './fakes';

function setup() {
  const { ctx, sent } = fakeContext();
  const { factory, pages } = fakeFactory();
  const notify = { frame: vi.fn(), changed: vi.fn(), frozen: vi.fn(), focusRelease: vi.fn() };
  const handler = new CanvasHandler(fakeTerminal(), ctx, factory, document.createElement('div'), notify);
  void handler.handle(message('cv;k=1;v=1;w=8;h=8', '<p>'), liveScope);
  const record = handler.canvas(liveScope, 1)!;
  const relayed = () => sent.filter((s) => s.cmd === 'x').map((s) => JSON.parse(atob(s.payload!)));
  return { handler, pages, notify, record, relayed };
}

describe('messages from canvas pages (spec 3.3, 4.3)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('relays a frame error to the program as frame-error, once per distinct error per canvas', () => {
    const t = setup();
    fromPage(t.pages[0], '_frame_error', { name: 'DataCloneError', message: 'tainted' });
    fromPage(t.pages[0], '_frame_error', { name: 'DataCloneError', message: 'tainted' });
    fromPage(t.pages[0], '_frame_error', { name: 'SecurityError', message: 'no' });
    expect(t.relayed()).toEqual([
      { name: '@frame-error', data: { name: 'DataCloneError', message: 'tainted' } },
      { name: '@frame-error', data: { name: 'SecurityError', message: 'no' } },
    ]);
  });

  it('relays at most 16 distinct frame errors per canvas', () => {
    const t = setup();
    for (let i = 0; i < 20; i++) fromPage(t.pages[0], '_frame_error', { name: 'Error', message: `boom ${i}` });
    expect(t.relayed()).toHaveLength(16);
  });

  it('relays a frame error from a replacement page that has not drawn yet', () => {
    const t = setup();
    void t.handler.handle(message('cv;k=1;v=1;w=8;h=8', '<q>'), liveScope);
    expect(t.pages).toHaveLength(2);
    fromPage(t.pages[1], '_frame_error', { name: 'SecurityError', message: 'tainted' });
    fromPage(t.pages[1], '_frame_error', { name: 'SecurityError', message: 'tainted' });
    expect(t.relayed()).toEqual([{ name: '@frame-error', data: { name: 'SecurityError', message: 'tainted' } }]);
  });

  it('tells the page its canvas froze, and the pane', () => {
    const t = setup();
    void t.handler.handle(message('cx;k=1;v=1'), liveScope);
    expect(t.pages[0].posted).toContainEqual({ name: '_frozen' });
    expect(t.notify.frozen).toHaveBeenCalledWith(t.record);
  });

  it('passes _focus_release from a live page to the pane', () => {
    const t = setup();
    fromPage(t.pages[0], '_focus_release');
    expect(t.notify.focusRelease).toHaveBeenCalledWith(t.record);
  });

  it('relays no other internal message to the program', () => {
    const t = setup();
    fromPage(t.pages[0], '_audio', { state: 'blocked' });
    fromPage(t.pages[0], '_nav_key', {});
    expect(t.relayed()).toEqual([]);
  });
});

describe('a page message that cannot be sent (RFC 7.2)', () => {
  it('is reported to the page as _send_error, and logged', () => {
    forgetSendWarnings(); // each reason is logged once per module
    const { ctx } = fakeContext([]); // the scope is gone: every send fails
    const { factory, pages } = fakeFactory();
    const notify = { frame: vi.fn(), changed: vi.fn(), frozen: vi.fn(), focusRelease: vi.fn() };
    const handler = new CanvasHandler(fakeTerminal(), ctx, factory, document.createElement('div'), notify);
    void handler.handle(message('cv;k=1;v=1;w=8;h=8', '<p>'), liveScope);
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    fromPage(pages[0], 'click', 1);
    expect(pages[0].posted).toContainEqual({ name: '_send_error', data: expect.objectContaining({ name: 'click' }) });
    // The page's name for its message is not logged.
    expect(warn).toHaveBeenCalledExactlyOnceWith('1338', 'a page message was not sent: the program is no longer listening');
    // The reason is the real one: a small message to a scope that is gone was not "too large".
    const sent = pages[0].posted.find((m: any) => m.name === '_send_error') as any;
    expect(sent.data.error).toBe('the program is no longer listening');
    // Logged once per reason, however often the page tries.
    warn.mockClear();
    fromPage(pages[0], 'click', 2);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('says nothing to the page about a frame-error it never sent', () => {
    const { ctx } = fakeContext([]);
    const { factory, pages } = fakeFactory();
    const notify = { frame: vi.fn(), changed: vi.fn(), frozen: vi.fn(), focusRelease: vi.fn() };
    const handler = new CanvasHandler(fakeTerminal(), ctx, factory, document.createElement('div'), notify);
    void handler.handle(message('cv;k=1;v=1;w=8;h=8', '<p>'), liveScope);
    fromPage(pages[0], '_frame_error', { name: 'SecurityError', message: 'tainted' });
    expect(pages[0].posted.filter((m: any) => m.name === '_send_error')).toEqual([]);
  });
});
