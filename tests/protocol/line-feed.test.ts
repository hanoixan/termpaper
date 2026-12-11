import { beforeEach, describe, expect, it, vi } from 'vitest';

// The presses here are made by the test, standing in for the user's own (src/trusted.ts).
vi.mock('../../src/trusted', () => ({ trustedInput: () => true }));
import { log } from '../../src/log';
import { FRAME_ALLOW } from '../../src/audio/policy';
import { LINE_FEED_POLICY, LineFeedHandler, LineFeedOptions, type SavedContent } from '../../src/protocol/handlers/line-feed';
import { DecodedMessage, HandlerContext } from '../../src/protocol/pane-protocol';
import { Scope } from '../../src/protocol/scopes';
import { FNV_BASIS } from '../../src/protocol/fnv';
import { parseBody } from '../../src/protocol/wire';
import { forgetSendWarnings } from '../../src/protocol/channel';
import { AUDIO_RUNTIME, RENDER_RUNTIME } from '../../src/protocol/page-runtime';
import { SegmentManager } from '../../src/segment-manager';
import { DEFAULT_BLEND, placementOfRows } from '../../src/protocol/placement';
import { allowWarnings, LOADED_NOT_SENT } from '../fixtures/console';
import { createMockTerminal, createRoot } from './mock-terminal';
import { BlobCache } from '../../src/canvas/blob-cache';
import { FrozenBudget } from '../../src/canvas/frozen-budget';

const live: Scope = { key: 'AAAAAA', short: '1', handshake: true, hash: FNV_BASIS, deadline: 1e9, foreground: null };
const outputOnly: Scope = { key: 'BBBBBB', short: null, handshake: false, hash: FNV_BASIS, deadline: Infinity, foreground: null };

function message(body: string, data?: string): DecodedMessage {
  return { ...parseBody(body)!, data: data === undefined ? null : new TextEncoder().encode(data) };
}

const still = () => ({ bitmap: { close: vi.fn() } as unknown as ImageBitmap, width: 4, height: 2 });

function setup(options: LineFeedOptions = {}) {
  const term = createMockTerminal();
  const root = createRoot();
  const segments = new SegmentManager(root);
  segments.init(term);
  const sent: { cmd: string; keys: [string, unknown][]; payload: string | null }[] = [];
  const ctx: HandlerContext = {
    send: vi.fn((cmd: string, keys: ReadonlyArray<readonly [string, unknown]>, payload: string | null, route: unknown) => {
      if (route !== 'reply' && route !== live) return false;
      sent.push({ cmd, keys: keys as [string, unknown][], payload });
      return true;
    }),
    isLive: (s) => s === live,
    blobs: new BlobCache(),
  };
  const freeze = vi.fn(async (..._args: Parameters<NonNullable<LineFeedOptions['freeze']>>) => still());
  const picture = vi.fn(async (s: unknown) => {
    const img = document.createElement('img');
    img.dataset.still = s ? 'yes' : 'empty';
    img.src = 'data:image/png;base64,QQ==';
    return img;
  });
  const collapse = { mark: vi.fn() };
  const handler = new LineFeedHandler(segments, ctx, undefined, { freeze, picture, collapse, ...options });
  const frames = () => [...root.querySelectorAll('iframe')] as HTMLIFrameElement[];
  return { term, root, segments, handler, sent, frames, freeze, picture, collapse, ctx };
}

const load = (frame: HTMLIFrameElement) => frame.dispatchEvent(new Event('load'));

describe('LineFeedHandler', () => {
  it('keeps content silent until the user unlocks it, and lets it play data: and blob: media (spec 4.4)', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=2', '<video></video>'), live);
    const [frame] = t.frames();
    expect(frame.getAttribute('allow')).toBe(FRAME_ALLOW);
    expect(LINE_FEED_POLICY).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data: blob:; connect-src 'none'");
  });

  beforeEach(() => { document.body.innerHTML = ''; });

  it('never relays reserved names from a program to its content (RFC 7.2)', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
    const [frame] = t.frames();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    t.handler.handle(message('x;k=1;i=0', JSON.stringify({ name: '_audio_arm', data: { fill: true } })), live);
    t.handler.handle(message('x;k=1;i=0', JSON.stringify({ name: 'hi', data: 2 })), live);
    expect(post.mock.calls.map((c) => c[0])).toEqual([{ name: 'hi', data: 2 }]);
  });

  it('shows content in a sandboxed frame with the content policy', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=2', '<b>hi</b>'), live);
    const [frame] = t.frames();
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.srcdoc).toContain(`content="${LINE_FEED_POLICY}"`);
    // Enforced on every document the frame loads, so navigating away cannot shed it (RFC 11).
    expect(frame.getAttribute('csp')).toBe(LINE_FEED_POLICY);
    // The program's input declaration first (RFC 7.4: first focus, all kinds by default), then its body.
    expect(frame.srcdoc).toContain('<body><script>window.termpaper._configureInput({"focusMode":"first","accepts":{"key":true,"move":true,"button":true,"wheel":true}})</script><b>hi</b></body>');
    expect(frame.srcdoc).toContain(AUDIO_RUNTIME); // its sound is watched too (spec 4.4)
    expect(frame.srcdoc).toContain(RENDER_RUNTIME); // it can render its own still (spec 2.3)
  });

  it('ignores content without a valid cb or i, and an old h (RFC 8, 3.1)', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=3', 'x'), live); // h is an unknown key now: no cb, malformed
    t.handler.handle(message('c;k=1;cb=1', 'x'), live);
    t.handler.handle(message('c;k=1;i=70000;cb=1', 'x'), live);
    for (const keys of ['cb=+1', 'cb=1.5', 'cb=-', 'cb=--1', 'cb=100000', 'cb=5;ct=6', 'cb=-3;ct=-0', 'cb=5;ct=-2', 'cb=2;cl=5;cr=3',
      'cb=2;cl=-0;cr=-3', 'cb=2;cl=-1;cr=4', 'cb=2;m=x', 'cb=2;a=big', 'cb=2;j=zz', 'cb=2;ed=q', 'cb=2;nr=1', 'cb=2;ov=y']) {
      t.handler.handle(message(`c;k=1;i=0;${keys}`, 'x'), live);
    }
    expect(t.frames()).toHaveLength(0);
    // An empty value is allowed on the four edges only (RFC 3.1).
    expect(parseBody('c;k=1;i=0;cb=2;l=')).toBeNull();
    expect(parseBody('c;k=1;i=0;cb=;ct=;cl=;cr=')).not.toBeNull();
  });

  it('takes an old h with a cb as unknown, and shows the content by cb (RFC 8, R2)', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=7;cb=2', 'x'), live);
    expect(t.frames()).toHaveLength(1);
    expect(t.root.querySelector<HTMLElement>('.termpaper-content-item')!.style.height).toBe(`${3 * 17}px`);
  });

  it('places content by its rectangle: cb=9 is the old h=10, ct=-2;cb=-0;nr;ov a footer following the output (RFC 8.2)', () => {
    const t = setup();
    t.term.buffer.active.cursorY = 2;
    t.handler.handle(message('c;k=1;i=0;cb=9', 'a'), live);
    const item = () => [...t.root.querySelectorAll<HTMLElement>('.termpaper-content-item')];
    expect([item()[0].style.top, item()[0].style.height, item()[0].style.width]).toEqual([`${2 * 17}px`, `${10 * 17}px`, `${80 * 8}px`]);
    t.term.buffer.active.cursorY = 12;
    t.handler.handle(message('c;k=1;i=1;ct=-2;cb=-0;nr;ov', 'b'), live);
    const footer = item()[1];
    // Just placed: its span is one row, the anchor row, and a row from the end is clamped to it.
    expect([footer.style.top, footer.style.height, footer.style.zIndex]).toEqual([`${12 * 17}px`, '17px', '10']);
    // The program prints 5 lines: the end row follows the cursor, and the footer is its last 3 rows.
    for (let i = 0; i < 5; i++) {
      t.term.buffer.active.cursorY++;
      t.term.lineFeedCallbacks.forEach((cb: () => void) => cb());
    }
    t.term.scrollCallbacks.forEach((cb: (y: number) => void) => cb(0));
    expect([footer.style.top, footer.style.height]).toEqual([`${15 * 17}px`, `${3 * 17}px`]);
    // Cursor up does not shrink it.
    t.term.buffer.active.cursorY = 13;
    t.term.lineFeedCallbacks.forEach((cb: () => void) => cb());
    t.term.scrollCallbacks.forEach((cb: (y: number) => void) => cb(0));
    expect([footer.style.top, footer.style.height]).toEqual([`${15 * 17}px`, `${3 * 17}px`]);
  });

  it('stops the end row at a prompt mark until the scope is heard from again (RFC 8.2, R7)', () => {
    const t = setup();
    const scope = live;
    const deadline = live.deadline;
    t.handler.handle(message('c;k=1;i=0;cb=-0;nr', 'a'), scope);
    const item = t.root.querySelector<HTMLElement>('.termpaper-content-item')!;
    const print = (n: number) => {
      for (let i = 0; i < n; i++) {
        t.term.buffer.active.cursorY++;
        t.term.lineFeedCallbacks.forEach((cb: () => void) => cb());
      }
      t.term.scrollCallbacks.forEach((cb: (y: number) => void) => cb(0));
    };
    print(2);
    expect(item.style.height).toBe(`${3 * 17}px`);
    t.handler.promptMark();
    print(2); // the shell's prompt and what the user types
    expect(item.style.height).toBe(`${3 * 17}px`);
    scope.deadline += 1000; // a heartbeat
    try {
      print(1);
      expect(item.style.height).toBe(`${6 * 17}px`);
    } finally {
      live.deadline = deadline;
    }
  });

  it('sends @placed to a live handshake scope: the last change in a frame only, and on a resize (RFC 7.2.1, R6)', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      t.handler.handle(message('c;k=1;i=0;cb=-0;nr', 'a'), live);
      for (let i = 0; i < 100; i++) {
        t.term.buffer.active.cursorY = Math.min(23, i + 1);
        t.term.lineFeedCallbacks.forEach((cb: () => void) => cb());
        t.term.scrollCallbacks.forEach((cb: (y: number) => void) => cb(0));
      }
      await vi.advanceTimersByTimeAsync(20);
      const placed = () => t.sent.filter((m) => m.cmd === 'x').map((m) => JSON.parse(atob(m.payload!))).filter((m) => m.name === '@placed');
      expect(placed()).toHaveLength(1);
      expect(placed()[0].data).toEqual({
        rect: { row: 0, col: 0, rows: 24, cols: 80, width: 640, height: 24 * 17 },
        screen: { rows: 24, cols: 80, width: 640, height: 24 * 17 },
      });
      t.term.cols = 40;
      t.term.scrollCallbacks.forEach((cb: (y: number) => void) => cb(0));
      await vi.advanceTimersByTimeAsync(20);
      expect(placed()).toHaveLength(2);
      expect(placed()[1].data.screen).toEqual({ rows: 24, cols: 40, width: 320, height: 24 * 17 });
      // An output-only scope hears nothing (its frame's load is not sent either).
      allowWarnings(LOADED_NOT_SENT);
      t.handler.handle(message('c;k=2;i=0;cb=3', 'b'), outputOnly);
      await vi.advanceTimersByTimeAsync(20);
      expect(placed()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells a page its rect and which sides are free, so its runtime measures them (RFC 8.2)', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      t.handler.handle(message('c;k=1;i=0;cb=;cl=;cr=-0;nr;ov', 'badge'), live);
      const [frame] = t.frames();
      const post = vi.spyOn(frame.contentWindow!, 'postMessage');
      await vi.advanceTimersByTimeAsync(20);
      const rects = () => post.mock.calls.filter((c) => (c[0] as { name?: string }).name === '_rect');
      expect(rects().length).toBeGreaterThanOrEqual(1);
      expect((rects()[0]![0] as { data: { free: unknown } }).data.free).toEqual({ width: true, height: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a tn item by snapshots of its page, taken as it changes, drawn as a tinted texture (RFC 8.4)', async () => {
    const bitmap = () => ({ close: vi.fn() } as unknown as ImageBitmap);
    const shots: ImageBitmap[] = [];
    const renderTint = vi.fn(async () => {
      const b = bitmap();
      shots.push(b);
      return { bitmap: b, width: 40, height: 20 };
    });
    const t = setup({ renderTint });
    t.handler.handle(message('c;k=1;i=0;cb=1;cl=2;cr=5;tn', 'icon'), live);
    t.handler.handle(message('c;k=1;i=1;cb=1', 'plain'), live);
    const [frame, other] = t.frames();
    const post = vi.spyOn(frame!.contentWindow!, 'postMessage');
    // Hidden before its first snapshot too: its own colors never show, even for a frame.
    expect(frame!.style.opacity).toBe('0');
    expect(other!.style.opacity).toBe('');
    load(frame!);
    expect(post).toHaveBeenCalledWith({ name: '_tint_watch' }, '*');
    const dirty = (f: HTMLIFrameElement) => window.dispatchEvent(new MessageEvent('message', { source: f.contentWindow, data: { type: 'termpaper', name: '_dirty' } }));
    dirty(other!); // not tinted: nothing
    dirty(frame!);
    await vi.waitFor(() => expect(renderTint).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(frame!.style.opacity).toBe('0')); // shown only as its tint, still laid out
    const cover = t.segments.contentLayers().cover()!;
    const k = 3 * 3; // anchor row 0 (the mock's cursor), column 3: offsets 0, 1
    const handle = cover.tint[k]!;
    expect(handle).toBeLessThan(0);
    expect([cover.tint[k + 1], cover.tint[k + 2]]).toEqual([0, 1]);
    expect(cover.textures.get(handle)).toMatchObject({ rows: 2, cols: 4, w: 40, h: 20, tint: true, noFg: true, scale: 'stretch' });
    expect(cover.noFg[3]).toBe(1); // tn implies nf
    // A new snapshot replaces the old, whose bitmap is closed.
    dirty(frame!);
    await vi.waitFor(() => expect(renderTint).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(shots[0]!.close).toHaveBeenCalled());
  });

  it('gives a tn item that ends before its first snapshot one as it freezes, so its still shows as its tint (RFC 8.4)', async () => {
    const renderTint = vi.fn(async () => ({ bitmap: { close: vi.fn() } as unknown as ImageBitmap, width: 40, height: 20 }));
    const t = setup({ renderTint });
    t.handler.handle(message('c;k=1;i=0;cb=1;cl=2;cr=5;tn', 'icon'), live);
    load(t.frames()[0]!);
    // The program ends at once: the page never said it changed, so no snapshot was taken while it was live.
    t.handler.handle(message('e;k=1;i=0'), live);
    await vi.waitFor(() => expect(t.root.querySelector('img')).not.toBeNull());
    expect(renderTint).toHaveBeenCalledTimes(1);
    const cover = t.segments.contentLayers().cover()!;
    expect(cover.tint[3 * 3]).toBeLessThan(0); // its cells are drawn as its tint
    expect(t.root.querySelector<HTMLElement>('img')!.style.opacity).toBe('0'); // the still shows only as its tint
  });

  it('takes no extra snapshot as a tn item freezes when it has one already (RFC 8.4)', async () => {
    const renderTint = vi.fn(async () => ({ bitmap: { close: vi.fn() } as unknown as ImageBitmap, width: 40, height: 20 }));
    const t = setup({ renderTint });
    t.handler.handle(message('c;k=1;i=0;cb=1;cl=2;cr=5;tn', 'icon'), live);
    const [frame] = t.frames();
    load(frame!);
    window.dispatchEvent(new MessageEvent('message', { source: frame!.contentWindow, data: { type: 'termpaper', name: '_dirty' } }));
    await vi.waitFor(() => expect(t.segments.hasTint('0')).toBe(true));
    t.handler.handle(message('e;k=1;i=0'), live);
    await vi.waitFor(() => expect(t.root.querySelector('img')).not.toBeNull());
    expect(renderTint).toHaveBeenCalledTimes(1);
  });

  it('freezes a tall end-tied item to the part on the screen (RFC 8.5)', async () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=-0;nr', 'tall'), live);
    for (let i = 0; i < 40; i++) {
      if (t.term.buffer.active.cursorY < 23) t.term.buffer.active.cursorY++;
      else t.term.buffer.active.baseY++;
      t.term.lineFeedCallbacks.forEach((cb: () => void) => cb());
    }
    // The span: lines 0 to 40; the screen: lines 17 to 40.
    load(t.frames()[0]!);
    t.handler.handle(message('e;k=1;i=0'), live);
    await vi.waitFor(() => expect(t.freeze).toHaveBeenCalled());
    expect(t.freeze.mock.calls[0]![1]).toEqual({ width: 640, height: 24 * 17, top: 17 * 17 });
    await vi.waitFor(() => expect(t.root.querySelector('img')).not.toBeNull());
    expect(t.segments.linesOf('0')).toEqual([17, 40]);
  });

  it('takes a page\'s natural size from its own frame only, for a free side (RFC 8.2)', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=;cl=;cr=-0;nr;ov', 'badge'), live);
    t.handler.handle(message('c;k=1;i=1;cb=2', 'other'), live);
    const [badge, other] = t.frames();
    const post = (frame: HTMLIFrameElement, data: unknown) => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'termpaper', name: '_size', data } }));
    const item = (i: number) => t.root.querySelectorAll<HTMLElement>('.termpaper-content-item')[i];
    post(badge, { width: 100, height: 34, statedWidth: false, statedHeight: false });
    expect([item(0).style.left, item(0).style.width, item(0).style.height]).toEqual([`${640 - 100}px`, '100px', '34px']);
    // A page as tall as its viewport stops at the cap (8192 CSS px, or the pane's extent if more).
    post(badge, { width: 100, height: 50000 });
    expect(item(0).style.height).toBe('8192px');
    post(other, { width: 10, height: 10 }); // ignored for constrained sides
    expect([item(1).style.width, item(1).style.height]).toEqual(['640px', `${3 * 17}px`]);
  });

  it('ends the old content when content with the same i replaces it, and talks only to the new one (spec 1.2)', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=2', 'one'), live);
    t.handler.handle(message('c;k=1;i=0;cb=2', 'two'), live);
    const [one, two] = t.frames();
    expect([one.srcdoc.includes('one'), two.srcdoc.includes('two')]).toEqual([true, true]);
    const posts = [vi.spyOn(one.contentWindow!, 'postMessage'), vi.spyOn(two.contentWindow!, 'postMessage')];
    t.handler.handle(message('x;k=1;i=0', '{"name":"hi","data":1}'), live);
    expect(posts.map((p) => p.mock.calls.length)).toEqual([0, 1]);
    expect(t.term.write).not.toHaveBeenCalledWith(expect.stringContaining('\x1b[J'));
  });

  it('anchors to the cursor buffer line while the view is scrolled back', () => {
    const t = setup();
    t.term.buffer.active.baseY = 100;
    t.term.buffer.active.viewportY = 40;
    t.term.buffer.active.cursorY = 20;
    t.handler.handle(message('c;k=1;i=0;cb=2', 'x'), live);
    expect(t.term.markers.map((m: { line: number }) => m.line)).toEqual([120]);
    const wrapper = t.frames()[0].parentElement!;
    expect(wrapper.style.display).toBe('none'); // line 120 is below a view at 40..63
  });

  it('relays page messages to the program as x, only for a live scope', () => {
    forgetSendWarnings();
    const warn = allowWarnings(LOADED_NOT_SENT);
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=1', 'a'), live);
    t.handler.handle(message('c;k=BBBBBB;i=1;cb=1', 'b'), outputOnly);
    const [a, b] = t.frames();
    for (const frame of [a, b]) {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: 'click', data: 1 }, source: frame.contentWindow }));
    }
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_nav_key' }, source: a.contentWindow }));
    expect(t.sent).toEqual([{ cmd: 'x', keys: [['k', '1'], ['i', '0']], payload: btoa('{"name":"click","data":1}') }]);
    expect(warn).toHaveBeenCalledWith('1533', 'a page message was not sent: the program is no longer listening');
  });

  it('tells the page, and logs, when its message cannot be sent (too large, RFC 3.5, 7.2)', () => {
    forgetSendWarnings(); // each reason is logged once per module
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=1', 'a'), live);
    const [frame] = t.frames();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    vi.mocked(t.ctx.send).mockReturnValueOnce(false);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: 'drop', data: {} }, source: frame.contentWindow }));
    expect(post).toHaveBeenCalledWith({ name: '_send_error', data: expect.objectContaining({ name: 'drop' }) }, '*');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('never takes the keyboard when content loads; a click or a key moving to it does (RFC 11)', () => {
    const t = setup();
    const focused = vi.fn();
    t.segments.onIframeFocused = focused;
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    outside.focus();
    t.handler.handle(message('c;k=1;i=0;cb=1', '<input>'), live);
    const [frame] = t.frames();
    const windowFocus = vi.spyOn(frame.contentWindow!, 'focus');
    const frameFocus = vi.spyOn(frame, 'focus');
    load(frame);
    expect(windowFocus).not.toHaveBeenCalled();
    expect(frameFocus).not.toHaveBeenCalled();
    expect(focused).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(outside);
    expect(t.sent.map((s) => s.cmd)).toEqual(['x']); // loaded, all the same
    // A press on the content (on its shield, in the terminal's document) gives it the keyboard: the pane hears of it.
    frameFocus.mockImplementation(() => frame.dispatchEvent(new FocusEvent('focus')));
    const shield = frame.parentElement!.querySelector('[data-termpaper-shield]')!;
    shield.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    expect(focused).toHaveBeenCalledWith(expect.any(String));
    // A key that moves to the content (Alt+Up) focuses it.
    const id = focused.mock.calls[0][0] as string;
    windowFocus.mockClear();
    expect(t.segments.focusIframe(id)).toBe(true);
    expect(windowFocus).toHaveBeenCalledTimes(1);
  });

  it('posts program x to the page', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=1', 'a'), live);
    const post = vi.spyOn(t.frames()[0].contentWindow!, 'postMessage');
    t.handler.handle(message('x;k=1;i=0', '{"name":"update","data":[1]}'), live);
    t.handler.handle(message('x;k=1;i=0', 'not json'), live);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ name: 'update', data: [1] }, '*');
  });

  it('sends e when the user closes the content, instead of Ctrl+C', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=1', 'a'), live);
    (t.root.querySelector('.termpaper-kill-toggle') as HTMLButtonElement).click();
    expect(t.frames()).toHaveLength(0);
    expect(t.sent).toEqual([{ cmd: 'e', keys: [['k', '1'], ['i', '0']], payload: null }]);
  });

  it('sends e when the content is erased, trimmed from the scrollback, or its buffer is left', () => {
    const t = setup();
    t.term.switchBuffer('alternate');
    t.handler.handle(message('c;k=1;i=2;cb=1', 'alt'), live);
    t.term.switchBuffer('normal');
    t.handler.handle(message('c;k=1;i=0;cb=1', 'a'), live);   // buffer line 0
    t.term.buffer.active.cursorY = 5;
    t.handler.handle(message('c;k=1;i=1;cb=1', 'b'), live);   // buffer line 5
    t.term.buffer.active.cursorY = 0;
    t.term.csi.get('J')!([1]);                                // erases lines 0..0: content 0
    t.term.markers[2].dispose();                              // line 5 leaves the scrollback: content 1
    expect(t.sent.map((s) => s.keys[1][1])).toEqual(['2', '0', '1']);
    expect(t.frames()).toHaveLength(0);
  });

  it('freezes ended l=f content to a still at its rows, relaying nothing meanwhile (spec 2.2, review focus 2)', async () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=1;lt=con', '<p>'), live); // lt is ignored: l=f
    const [frame] = t.frames();
    t.handler.scopeEnded(live, 'ended');
    expect(t.frames()).toEqual([frame]); // stays until its still is ready
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: 'click' }, source: frame.contentWindow }));
    load(frame);
    await vi.waitFor(() => expect(t.root.querySelector('img[data-still="yes"]')).not.toBeNull());
    expect(t.frames()).toEqual([]);
    expect(t.freeze).toHaveBeenCalledWith(frame, expect.objectContaining({ height: 2 * 17 }));
    expect(t.sent).toEqual([]); // no click, no loaded
  });

  it('becomes an empty box when neither method can freeze it, or freezing throws (logged by its kind)', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    for (const freeze of [vi.fn(async () => null), vi.fn(async () => { throw new Error('x'); })]) {
      const t = setup({ freeze });
      t.handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
      t.handler.handle(message('e;k=1;i=0'), live);
      load(t.frames()[0]);
      await vi.waitFor(() => expect(t.root.querySelector('img[data-still="empty"]')).not.toBeNull());
      expect(t.frames()).toEqual([]);
    }
    expect(warn).toHaveBeenCalledExactlyOnceWith('1533', 'a frame could not be frozen:', 'Error');
  });

  it('logs frames that cannot be frozen once a minute, however many a program sends', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const t = setup({ freeze: vi.fn(async () => { throw new Error('x'); }) });
    for (let i = 0; i < 5; i++) {
      t.handler.handle(message(`c;k=1;i=${i};cb=1`, '<p>'), live);
      t.handler.handle(message(`e;k=1;i=${i}`), live);
    }
    for (const frame of t.frames()) load(frame);
    await vi.waitFor(() => expect(t.root.querySelectorAll('img[data-still="empty"]').length).toBe(5));
    expect(warn).toHaveBeenCalledExactlyOnceWith('1533', 'a frame could not be frozen:', 'Error');
  });

  it('freezes content that has not loaded after 2 s', async () => {
    vi.useFakeTimers();
    // jsdom loads the frame itself: keep this one from loading.
    const listen = HTMLIFrameElement.prototype.addEventListener;
    const noLoad = vi.spyOn(HTMLIFrameElement.prototype, 'addEventListener').mockImplementation(function (this: HTMLIFrameElement, type: string, ...rest: [EventListenerOrEventListenerObject, (boolean | AddEventListenerOptions)?]) {
      if (type !== 'load') listen.call(this, type, ...rest);
    });
    try {
      const t = setup();
      t.handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
      t.handler.scopeEnded(live, 'ended');
      await vi.advanceTimersByTimeAsync(1999);
      expect(t.freeze).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(t.freeze).toHaveBeenCalled());
    } finally {
      noLoad.mockRestore();
      vi.useRealTimers();
    }
  });

  it('removes ended l=r content at once, erasing its rows and marking them for collapse (spec 2.2, 3.1)', () => {
    const t = setup();
    t.term.buffer.active.cursorY = 3;
    t.handler.handle(message('c;k=1;i=0;cb=1;l=r', '<p>'), live);
    t.handler.scopeEnded(live, 'lapsed');
    expect(t.frames()).toEqual([]);
    expect(t.term.eraseLines).toHaveBeenCalledWith(3, 2);
    expect(t.collapse.mark).toHaveBeenCalledWith([3, 4]);
    expect(t.freeze).not.toHaveBeenCalled();
  });

  it('drops a still made for content the user closed meanwhile, closing its bitmap (review focus 2)', async () => {
    let finish!: (s: ReturnType<typeof still>) => void;
    const t = setup({ freeze: vi.fn(() => new Promise<ReturnType<typeof still>>((r) => { finish = r; })) });
    t.handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
    t.handler.scopeEnded(live, 'ended');
    load(t.frames()[0]);
    await vi.waitFor(() => expect(finish).toBeDefined());
    (t.root.querySelector('.termpaper-kill-toggle') as HTMLButtonElement).click();
    const late = still();
    finish(late);
    await vi.waitFor(() => expect(late.bitmap.close).toHaveBeenCalled());
    expect(t.picture).not.toHaveBeenCalled();
    expect(t.root.querySelector('img')).toBeNull();
    expect(t.sent).toEqual([]); // ended: the program is not told again
  });

  it('carries live content as its page and stills as data: URLs to another window, where they arrive ended', async () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;cb=1', 'frozen'), live);
    t.handler.handle(message('c;k=1;i=1;cb=2', 'live'), live);
    t.handler.handle(message('c;k=1;i=2;cb=0;l=r', 'gone'), live);
    t.handler.handle(message('e;k=1;i=0'), live);
    load(t.frames()[0]);
    await vi.waitFor(() => expect(t.root.querySelector('img')).not.toBeNull());
    const state = t.handler.exportState();
    expect(state).toEqual([
      { rows: 2, still: 'data:image/png;base64,QQ==', over: false, mask: { kind: 'any' }, noFg: false },
      { rows: 3, srcdoc: expect.stringContaining('live'), lifetime: 'f', placement: placementOfRows(3), blend: DEFAULT_BLEND },
    ]);
    const u = setup();
    u.handler.restoreState(state);
    expect(u.root.querySelectorAll('img.termpaper-still')).toHaveLength(1);
    const [frame] = u.frames();
    load(frame);
    await vi.waitFor(() => expect(u.freeze).toHaveBeenCalledWith(frame, expect.anything()));
  });

  it('restores an older build\'s carried content, with rows, as cb = rows - 1 (RFC 8.9: tear-off)', async () => {
    const u = setup();
    u.handler.restoreState([
      { rows: 3, srcdoc: '<!DOCTYPE html><p>old</p>', lifetime: 'f' },
      { rows: 2, still: 'data:image/png;base64,QQ==' },
    ] as SavedContent[]);
    const items = [...u.root.querySelectorAll<HTMLElement>('.termpaper-content-item')];
    expect(items.map((i) => i.style.height)).toEqual([`${3 * 17}px`, `${2 * 17}px`]);
    load(u.frames()[0]);
    await vi.waitFor(() => expect(u.freeze).toHaveBeenCalled());
  });

  it('freezes replaced l=f content and vacates replaced l=r content (spec 1.2)', async () => {
    const t = setup();
    t.term.buffer.active.cursorY = 3;
    t.handler.handle(message('c;k=1;i=0;cb=1', 'one'), live);
    const [one] = t.frames();
    t.handler.handle(message('c;k=1;i=0;cb=1', 'two'), live);
    load(one);
    await vi.waitFor(() => expect(t.freeze).toHaveBeenCalledWith(one, expect.anything()));
    t.handler.handle(message('c;k=1;i=1;cb=1;l=r', 'gone'), live);
    const [gone] = t.frames().filter((f) => f.srcdoc.includes('gone'));
    t.handler.handle(message('c;k=1;i=1;cb=1;l=r', 'new'), live);
    expect(t.frames()).not.toContain(gone);
    expect(t.term.eraseLines).toHaveBeenCalledWith(3, 2);
    expect(t.collapse.mark).toHaveBeenCalledWith([3, 4]);
    expect(t.freeze).toHaveBeenCalledTimes(1);
  });

  it('removes content that ends before its place in the stream, never placing it', async () => {
    vi.useFakeTimers();
    try {
      for (const l of ['f', 'r']) {
        const t = setup();
        t.term.queueWrites = true;
        t.handler.handle(message(`c;k=1;i=0;cb=1;l=${l}`, '<p>'), live);
        t.handler.scopeEnded(live, 'ended');
        await vi.advanceTimersByTimeAsync(2000);
        t.term.flush();
        await vi.advanceTimersByTimeAsync(0);
        expect([t.frames(), t.root.querySelector('img'), t.root.querySelector('.xterm-screen div')]).toEqual([[], null, null]);
        expect(t.freeze).not.toHaveBeenCalled();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops waiting for the load once the frame has loaded', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      t.handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
      await vi.advanceTimersByTimeAsync(0);
      t.handler.scopeEnded(live, 'ended');
      load(t.frames()[0]);
      await vi.advanceTimersByTimeAsync(0);
      expect(t.freeze).toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the audio pages no ended content: nothing is armed in a frame that is freezing', () => {
    let resolver: ((source: MessageEventSource) => any) | null = null;
    const audio = { addResolver: vi.fn((r: (source: MessageEventSource) => any) => { resolver = r; return { dispose: vi.fn() }; }) };
    const t = setup();
    const handler = new LineFeedHandler(t.segments, { send: () => true, isLive: () => true, blobs: new BlobCache() }, audio, { freeze: () => new Promise(() => {}) });
    handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
    const frame = t.frames().slice(-1)[0];
    expect(resolver!(frame.contentWindow!)).toBeDefined();
    handler.scopeEnded(live, 'ended');
    expect(t.frames()).toContain(frame); // still shown while it freezes
    expect(resolver!(frame.contentWindow!)).toBeUndefined();
    handler.dispose();
  });

  it('gives the window\'s audio pages its content frames, arming them in frame coordinates', () => {
    let resolver: ((source: MessageEventSource) => any) | null = null;
    const audio = { addResolver: vi.fn((r: (source: MessageEventSource) => any) => { resolver = r; return { dispose: vi.fn() }; }) };
    const t = setup();
    const handler = new LineFeedHandler(t.segments, { send: () => true, isLive: () => true, blobs: new BlobCache() }, audio);
    handler.handle(message('c;k=1;i=1;cb=1', '<p>'), live);
    const frame = t.frames().slice(-1)[0];
    const page = resolver!(frame.contentWindow!);
    expect(page).toBeDefined();
    expect(resolver!(window)).toBeUndefined();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    page.arm({ left: 30, top: 40, right: 54, bottom: 64 });
    expect(post).toHaveBeenCalledWith({ name: '_audio_arm', data: { left: 30, top: 40, width: 24, height: 24 } }, '*');
    // Clicks pass the content's shield at the icon only (RFC 11.3): hovering the page grants it nothing.
    const shield = frame.parentElement!.querySelector('[data-termpaper-shield]') as HTMLElement;
    expect(shield.style.clipPath).toContain('30px 40px');
    page.disarm();
    expect(post).toHaveBeenLastCalledWith({ name: '_audio_disarm' }, '*');
    expect(shield.style.clipPath).toBe('');
    handler.dispose();
  });
});

describe('LineFeedHandler: content stills in the frozen-image budgets (RFC 3.8)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('counts each still, and past the pane budget discards the oldest', async () => {
    const t = setup();
    const budget = new FrozenBudget(2 * 4 * 2 * 4); // two stills of 4 × 2
    const handler = new LineFeedHandler(t.segments, { ...t.ctx, frozen: budget }, undefined, {
      freeze: async () => still(), picture: t.picture, frozenWindow: null,
    });
    for (let i = 0; i < 3; i++) {
      handler.handle(message(`c;k=1;i=${i};cb=1`, '<p>'), live);
      const frame = t.frames()[t.frames().length - 1];
      load(frame);
      handler.handle(message(`e;k=1;i=${i}`), live);
      await vi.waitFor(() => expect(t.frames()).toHaveLength(0)); // frozen
    }
    expect(budget.bytes).toBe(64);
    expect(t.root.querySelectorAll('img[data-still="yes"]')).toHaveLength(2);
    expect(handler.frozenBytes()).toBe(64);
    expect(handler.exportState()).toHaveLength(2);
  });

  it('counts nothing for a still that failed (an empty box)', async () => {
    const t = setup();
    const budget = new FrozenBudget(1e9);
    const handler = new LineFeedHandler(t.segments, { ...t.ctx, frozen: budget }, undefined, {
      freeze: async () => null, picture: t.picture, frozenWindow: null,
    });
    handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
    load(t.frames()[0]);
    handler.handle(message('e;k=1;i=0'), live);
    await vi.waitFor(() => expect(t.root.querySelector('img[data-still="empty"]')).not.toBeNull());
    expect(handler.frozenBytes()).toBe(0);
  });

  it("a carried still that loads after the handler is disposed counts nowhere, and holds nothing in the window's budget", () => {
    const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
    try {
      const t = setup();
      const win = new FrozenBudget(1e9);
      const handler = new LineFeedHandler(t.segments, t.ctx, undefined, { frozenWindow: win });
      handler.restoreState([{ rows: 2, still: 'data:image/png;base64,QQ==' }]);
      const img = t.root.querySelector('img')!;
      Object.defineProperty(img, 'naturalWidth', { value: 4 });
      Object.defineProperty(img, 'naturalHeight', { value: 2 });
      handler.dispose();
      img.dispatchEvent(new Event('load'));
      expect(win.has(handler)).toBe(false);
      expect(win.bytes).toBe(0);
    } finally {
      complete.mockRestore();
    }
  });
});

describe('LineFeedHandler: input to content (RFC 7.4)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  const clock = { now: () => 0, setTimer: () => 0, clearTimer: () => {} };
  const post = (frame: HTMLIFrameElement, name: string, data: unknown) =>
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name, data }, source: frame.contentWindow }));

  it('joins the pane\'s input, hears its page\'s handlers and answers, and never relays them', async () => {
    const { PageInput } = await import('../../src/protocol/page-input');
    const typed: string[] = [];
    const input = new PageInput({ send: () => true, writePty: (d) => typed.push(d) }, clock);
    const t = setup({ input });
    t.handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
    const [frame] = t.frames();
    const offers = vi.spyOn(frame!.contentWindow!, 'postMessage');
    const key = { key: 'a', code: 'KeyA', alt: false, ctrl: false, shift: false, meta: false, repeat: false };
    input.typed('a', key);
    expect(typed).toEqual(['a']); // no key handler yet: typed at once
    post(frame!, '_handlers', { key: true });
    input.typed('b', { ...key, key: 'b' });
    expect(offers.mock.calls.map((c) => (c[0] as any).name)).toEqual(['_offer']);
    post(frame!, '_answer', { n: 1, claimed: true });
    input.typed('c', { ...key, key: 'c' });
    post(frame!, '_answer', { n: 2, claimed: false });
    expect(typed).toEqual(['a', 'c']);
    expect(t.sent.filter((m) => m.cmd === 'x')).toEqual([]);
  });

  it('leaves the pane\'s input when it ends, typing what it was offered', async () => {
    const { PageInput } = await import('../../src/protocol/page-input');
    const typed: string[] = [];
    const input = new PageInput({ send: () => true, writePty: (d) => typed.push(d) }, clock);
    const t = setup({ input });
    t.handler.handle(message('c;k=1;i=0;cb=1', '<p>'), live);
    const [frame] = t.frames();
    post(frame!, '_handlers', { key: true });
    input.typed('a', { key: 'a', code: 'KeyA', alt: false, ctrl: false, shift: false, meta: false, repeat: false });
    t.handler.handle(message('e;k=1;i=0'), live);
    expect(typed).toEqual(['a']);
    expect(input.keyPage()).toBeNull();
  });

  it('gives content of an output-only scope modal focus: nothing joins the key page', async () => {
    const { PageInput } = await import('../../src/protocol/page-input');
    const input = new PageInput({ send: () => true, writePty: () => {} }, clock);
    const t = setup({ input });
    t.handler.handle(message('c;k=BBBBBB;i=0;cb=1', '<p>'), outputOnly);
    const [frame] = t.frames();
    expect(frame!.srcdoc).toContain('"focusMode":"modal"');
    post(frame!, '_handlers', { key: true });
    expect(input.keyPage()).toBeNull();
  });
});

describe('LineFeedHandler: error replies (RFC 6.8)', () => {
  it('reports an x or e for content the scope does not hold as ENOENT, with its i', () => {
    const t = setup();
    const error = vi.fn();
    t.ctx.error = error;
    t.handler.handle(message('x;k=1;i=9', '{"name":"n"}'), live);
    t.handler.handle(message('e;k=1;i=9'), live);
    expect(error.mock.calls).toEqual([[live, 'x', 'ENOENT', [['i', '9']]], [live, 'e', 'ENOENT', [['i', '9']]]]);
  });
});
