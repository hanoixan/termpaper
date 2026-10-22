import { beforeEach, describe, expect, it } from 'vitest';
import { CanvasHandler } from '../../src/protocol/handlers/canvas';
import { LineFeedHandler } from '../../src/protocol/handlers/line-feed';
import { PaneLivePages, Viewport } from '../../src/protocol/live-pages';
import { SegmentManager } from '../../src/segment-manager';
import { createMockTerminal, createRoot } from '../protocol/mock-terminal';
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
    canvas.handle(message(`cv;k=1;v=${v};w=8;h=8`, '<p>'), liveScope);
    canvas.handle(message(`td;k=1;t=${v};v=${v}`), liveScope);
    terminal.boundAt.set(canvas.registry.lookup(canvas.scopeId(liveScope), v)!.handle, line);
    return canvas.canvas(liveScope, v)!;
  };
  return { ledger, view, sent, root, pages, canvas, lineFeed, terminal, drawn, at: (ms: number) => { t = ms; } };
}

describe('live pages of a pane (RFC 3.8)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('line feed content and canvases share one limit: the content ends and its program hears e', () => {
    const t = setup(2);
    t.lineFeed.handle(message('c;k=1;i=0;h=2', '<p>'), liveScope);
    t.canvas.handle(message('cv;k=1;v=1;w=8;h=8', '<p>'), liveScope);
    expect(t.ledger.size).toBe(2);
    t.canvas.handle(message('cv;k=1;v=2;w=8;h=8', '<p>'), liveScope);
    expect(t.ledger.size).toBe(2);
    expect(t.sent).toEqual([{ cmd: 'e', keys: [['k', '1'], ['i', '0']], payload: null }]);
  });

  it('a canvas off screen ends before one on screen, though it is no older', () => {
    const t = setup(2);
    Object.assign(t.view, { top: 76, length: 100 });
    const far = t.drawn(1, 5);
    const shown = t.drawn(2, 90);
    t.ledger.refresh();
    t.at(1000);
    t.canvas.handle(message('cv;k=1;v=3;w=8;h=8', '<p>'), liveScope);
    expect([far.state, shown.state]).toEqual(['frozen', 'live']);
    expect(t.sent).toEqual([{ cmd: 'e', keys: [['k', '1'], ['v', '1']], payload: null }]);
  });

  it('one program past its own limit never ends another program\'s content', () => {
    const t = setup(2);
    t.lineFeed.handle(message('c;k=BBBBBB;i=0;h=2', '<p>'), outputScope);
    const first = t.drawn(1, 0);
    t.drawn(2, 0);
    t.drawn(3, 0);
    expect(first.state).toBe('frozen');
    expect(t.ledger.size).toBe(3);
    expect(t.root.querySelectorAll('iframe').length).toBe(1);
  });

  it('forgets content that ended or was removed, and canvases that froze', () => {
    const t = setup(8);
    t.lineFeed.handle(message('c;k=1;i=0;h=2', '<p>'), liveScope);
    t.lineFeed.handle(message('c;k=1;i=1;h=2', '<p>'), liveScope);
    t.drawn(1, 0);
    fromPage(t.pages[0], '_frame'); // else it would wait for its first frame, still running
    expect(t.ledger.size).toBe(3);
    t.lineFeed.handle(message('e;k=1;i=0'), liveScope);
    t.canvas.handle(message('cx;k=1;v=1'), liveScope);
    expect(t.ledger.size).toBe(1);
    t.lineFeed.scopeEnded(liveScope, 'ended');
    expect(t.ledger.size).toBe(0);
  });
});
