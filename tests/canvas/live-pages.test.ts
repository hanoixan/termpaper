import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasHandler } from '../../src/protocol/handlers/canvas';
import { LineFeedHandler } from '../../src/protocol/handlers/line-feed';
import { PaneLivePages, Viewport } from '../../src/protocol/live-pages';
import { SegmentManager } from '../../src/segment-manager';
import { createMockTerminal, createRoot } from '../protocol/mock-terminal';
import { allowWarnings, LOADED_NOT_SENT } from '../fixtures/console';
import { fakeContext, fakeFactory, fakeTerminal, fromPage, liveScope, message, outputScope } from './fakes';

/** One pane's canvases and line feed content on one ledger, `perScope` live pages each. */
function setup(perScope = 2) {
  let t = 0;
  const view: Viewport = { top: 0, rows: 24, length: 24, shown: true };
  const clock = { now: () => t, setTimer: () => 0, clearTimer: () => {} };
  const ledger = new PaneLivePages({ window: null, perScope, clock, viewport: () => view });
  const { ctx, sent } = fakeContext([liveScope]);
  const shared = { ...ctx, pages: ledger };
  const terminal = fakeTerminal();
  const { factory, pages } = fakeFactory();
  const canvas = new CanvasHandler(terminal, shared, factory, document.createElement('div'));
  const term = createMockTerminal();
  const root = createRoot();
  const segments = new SegmentManager(root);
  segments.init(term);
  const lineFeed = new LineFeedHandler(segments, shared, undefined, {
    freeze: async () => null,
    picture: async () => document.createElement('img'),
  });
  /** A canvas with one texture, drawn so that its lowest bound cell is on `line`. */
  const drawn = (v: number, line: number) => {
    void canvas.handle(message(`cv;k=1;v=${v};w=8;h=8`, '<p>'), liveScope);
    void canvas.handle(message(`td;k=1;t=${v};v=${v}`), liveScope);
    terminal.boundAt.set(canvas.registry.lookup(canvas.scopeId(liveScope), v)!.handle, line);
    return canvas.canvas(liveScope, v)!;
  };
  return { ledger, view, sent, root, pages, canvas, lineFeed, terminal, drawn, at: (ms: number) => { t = ms; } };
}

describe('live pages of a pane (RFC 3.8)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('line feed content and canvases share one limit: the content ends and its program hears e', () => {
    const t = setup(2);
    t.lineFeed.handle(message('c;k=1;i=0;cb=1', '<p>'), liveScope);
    void t.canvas.handle(message('cv;k=1;v=1;w=8;h=8', '<p>'), liveScope);
    expect(t.ledger.size).toBe(2);
    void t.canvas.handle(message('cv;k=1;v=2;w=8;h=8', '<p>'), liveScope);
    expect(t.ledger.size).toBe(2);
    expect(t.sent).toEqual([{ cmd: 'e', keys: [['k', '1'], ['i', '0']], payload: null }]);
  });

  it('a canvas off screen ends before one on screen, though it is no older', () => {
    const t = setup(2);
    Object.assign(t.view, { top: 76, length: 100 });
    t.terminal.bufferLength = 100;
    const far = t.drawn(1, 5);
    const shown = t.drawn(2, 90);
    t.ledger.refresh();
    t.at(1000);
    void t.canvas.handle(message('cv;k=1;v=3;w=8;h=8', '<p>'), liveScope);
    expect([far.state, shown.state]).toEqual(['frozen', 'live']);
    expect(t.sent).toEqual([{ cmd: 'e', keys: [['k', '1'], ['v', '1']], payload: null }]);
  });

  it('one program past its own limit never ends another program\'s content', () => {
    allowWarnings(LOADED_NOT_SENT);
    const t = setup(2);
    t.lineFeed.handle(message('c;k=BBBBBB;i=0;cb=1', '<p>'), outputScope);
    const first = t.drawn(1, 0);
    t.drawn(2, 0);
    t.drawn(3, 0);
    expect(first.state).toBe('frozen');
    expect(t.ledger.size).toBe(3);
    expect(t.root.querySelectorAll('iframe').length).toBe(1);
  });

  it('keeps ended content while its still is made, as ending, then forgets it; forgets removed content and frozen canvases', async () => {
    const t = setup(8);
    t.lineFeed.handle(message('c;k=1;i=0;cb=1', '<p>'), liveScope);
    t.lineFeed.handle(message('c;k=1;i=1;cb=1;l=r', '<p>'), liveScope);
    t.drawn(1, 0);
    fromPage(t.pages[0], '_frame'); // else it would wait for its first frame, still running
    expect(t.ledger.size).toBe(3);
    t.lineFeed.handle(message('e;k=1;i=1'), liveScope); // l=r: gone at once
    void t.canvas.handle(message('cx;k=1;v=1'), liveScope);
    expect(t.ledger.size).toBe(1);
    t.root.querySelector('iframe')!.dispatchEvent(new Event('load'));
    t.lineFeed.handle(message('e;k=1;i=0'), liveScope);
    expect(t.ledger.size).toBe(1); // its frame runs until the still is ready
    await vi.waitFor(() => expect(t.ledger.size).toBe(0));
  });

  it('a limit ends content that is waiting for its still first, and it goes without one', () => {
    const t = setup(2);
    t.lineFeed.handle(message('c;k=1;i=0;cb=1', '<p>'), liveScope);
    t.lineFeed.handle(message('e;k=1;i=0'), liveScope); // not loaded: it waits up to LOAD_WAIT_MS
    expect(t.root.querySelectorAll('iframe')).toHaveLength(1);
    t.drawn(1, 0);
    t.drawn(2, 0);
    expect(t.root.querySelectorAll('iframe')).toHaveLength(0);
    expect(t.ledger.size).toBe(2);
    expect(t.canvas.canvas(liveScope, 1)!.state).toBe('live');
  });
});

describe('where content is, for ranking (RFC 3.8)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('counts content rows back in its own buffer, the normal one even while the alternate one is shown', () => {
    const term = createMockTerminal();
    term.buffer.active.baseY = 100;
    const segments = new SegmentManager(createRoot());
    segments.init(term);
    segments.insertIframe('a', document.createElement('iframe'), 2);
    // Placed at the cursor's line, 100; the normal buffer is 124 lines long.
    expect(segments.rowsBack('a')).toBe(124 - 102);
    term.switchBuffer('alternate');
    expect(segments.linesOf('a')).toBeNull(); // not on screen
    expect(segments.rowsBack('a')).toBe(124 - 102);
  });
});

