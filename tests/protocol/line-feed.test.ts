import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FRAME_ALLOW } from '../../src/audio/policy';
import { LINE_FEED_POLICY, LineFeedHandler } from '../../src/protocol/handlers/line-feed';
import { DecodedMessage, HandlerContext } from '../../src/protocol/pane-protocol';
import { Scope } from '../../src/protocol/scopes';
import { FNV_BASIS } from '../../src/protocol/fnv';
import { parseBody } from '../../src/protocol/wire';
import { AUDIO_RUNTIME, RENDER_RUNTIME } from '../../src/protocol/page-runtime';
import { SegmentManager } from '../../src/segment-manager';
import { createMockTerminal, createRoot } from './mock-terminal';
import { BlobCache } from '../../src/canvas/blob-cache';

const live: Scope = { key: 'AAAAAA', short: '1', handshake: true, hash: FNV_BASIS, deadline: 1e9, foreground: null };
const outputOnly: Scope = { key: 'BBBBBB', short: null, handshake: false, hash: FNV_BASIS, deadline: Infinity, foreground: null };

function message(body: string, data?: string): DecodedMessage {
  return { ...parseBody(body)!, data: data === undefined ? null : new TextEncoder().encode(data) };
}

function setup() {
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
  const handler = new LineFeedHandler(segments, ctx);
  const frames = () => [...root.querySelectorAll('iframe')] as HTMLIFrameElement[];
  return { term, root, segments, handler, sent, frames };
}

describe('LineFeedHandler', () => {
  it('keeps content silent until the user unlocks it, and lets it play data: and blob: media (spec 4.4)', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=3', '<video></video>'), live);
    const [frame] = t.frames();
    expect(frame.getAttribute('allow')).toBe(FRAME_ALLOW);
    expect(LINE_FEED_POLICY).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data: blob:; connect-src 'none'");
  });

  beforeEach(() => { document.body.innerHTML = ''; });

  it('never relays reserved names from a program to its content (RFC 7.2)', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=2', '<p>'), live);
    const [frame] = t.frames();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    t.handler.handle(message('x;k=1;i=0', JSON.stringify({ name: '_audio_arm', data: { fill: true } })), live);
    t.handler.handle(message('x;k=1;i=0', JSON.stringify({ name: 'hi', data: 2 })), live);
    expect(post.mock.calls.map((c) => c[0])).toEqual([{ name: 'hi', data: 2 }]);
  });

  it('shows content in a sandboxed frame with the content policy', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=3', '<b>hi</b>'), live);
    const [frame] = t.frames();
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.srcdoc).toContain(`content="${LINE_FEED_POLICY}"`);
    // Enforced on every document the frame loads, so navigating away cannot shed it (RFC 11).
    expect(frame.getAttribute('csp')).toBe(LINE_FEED_POLICY);
    expect(frame.srcdoc).toContain('<body><b>hi</b></body>');
    expect(frame.srcdoc).toContain(AUDIO_RUNTIME); // its sound is watched too (spec 4.4)
    expect(frame.srcdoc).toContain(RENDER_RUNTIME); // it can render its own still (spec 2.3)
  });

  it('ignores content without a valid h or i', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=0', 'x'), live);
    t.handler.handle(message('c;k=1;h=2', 'x'), live);
    t.handler.handle(message('c;k=1;i=70000;h=2', 'x'), live);
    expect(t.frames()).toHaveLength(0);
  });

  it('replaces content with the same i, keeping its rows', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=3', 'one'), live);
    t.handler.handle(message('c;k=1;i=0;h=3', 'two'), live);
    expect(t.frames().map((f) => f.srcdoc.includes('two'))).toEqual([true]);
    expect(t.term.write).not.toHaveBeenCalledWith(expect.stringContaining('\x1b[J'));
  });

  it('anchors to the cursor buffer line while the view is scrolled back', () => {
    const t = setup();
    t.term.buffer.active.baseY = 100;
    t.term.buffer.active.viewportY = 40;
    t.term.buffer.active.cursorY = 20;
    t.handler.handle(message('c;k=1;i=0;h=3', 'x'), live);
    expect(t.term.markers.map((m: { line: number }) => m.line)).toEqual([120]);
    const wrapper = t.frames()[0].parentElement!;
    expect(wrapper.style.display).toBe('none'); // line 120 is below a view at 40..63
  });

  it('relays page messages to the program as x, only for a live scope', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=2', 'a'), live);
    t.handler.handle(message('c;k=BBBBBB;i=1;h=2', 'b'), outputOnly);
    const [a, b] = t.frames();
    for (const frame of [a, b]) {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: 'click', data: 1 }, source: frame.contentWindow }));
    }
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_nav_key' }, source: a.contentWindow }));
    expect(t.sent).toEqual([{ cmd: 'x', keys: [['k', '1'], ['i', '0']], payload: btoa('{"name":"click","data":1}') }]);
  });

  it('posts program x to the page', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=2', 'a'), live);
    const post = vi.spyOn(t.frames()[0].contentWindow!, 'postMessage');
    t.handler.handle(message('x;k=1;i=0', '{"name":"update","data":[1]}'), live);
    t.handler.handle(message('x;k=1;i=0', 'not json'), live);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ name: 'update', data: [1] }, '*');
  });

  it('sends e when the user closes the content, instead of Ctrl+C', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=2', 'a'), live);
    (t.root.querySelector('.termpaper-kill-toggle') as HTMLButtonElement).click();
    expect(t.frames()).toHaveLength(0);
    expect(t.sent).toEqual([{ cmd: 'e', keys: [['k', '1'], ['i', '0']], payload: null }]);
  });

  it('sends e when the content is erased, trimmed from the scrollback, or its buffer is left', () => {
    const t = setup();
    t.term.switchBuffer('alternate');
    t.handler.handle(message('c;k=1;i=2;h=2', 'alt'), live);
    t.term.switchBuffer('normal');
    t.handler.handle(message('c;k=1;i=0;h=2', 'a'), live);   // buffer line 0
    t.term.buffer.active.cursorY = 5;
    t.handler.handle(message('c;k=1;i=1;h=2', 'b'), live);   // buffer line 5
    t.term.buffer.active.cursorY = 0;
    t.term.csi.get('J')!([1]);                                // erases lines 0..0: content 0
    t.term.markers[2].dispose();                              // line 5 leaves the scrollback: content 1
    expect(t.sent.map((s) => s.keys[1][1])).toEqual(['2', '0', '1']);
    expect(t.frames()).toHaveLength(0);
  });

  it('on scope end, removes l=r content and keeps l=f content without a channel; lt is ignored', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=2;l=r', 'gone'), live);
    t.handler.handle(message('c;k=1;i=1;h=2', 'kept'), live);
    t.handler.handle(message('c;k=1;i=2;h=2;lt=con', 'old key'), live);
    t.handler.scopeEnded(live, 'lapsed');
    expect(t.frames().map((f) => f.srcdoc.includes('kept') || f.srcdoc.includes('old key'))).toEqual([true, true]);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: 'click' }, source: t.frames()[0].contentWindow }));
    expect(t.sent).toEqual([]);
  });

  it('exports content and restores it without a scope', () => {
    const t = setup();
    t.handler.handle(message('c;k=1;i=0;h=4', 'saved'), live);
    const state = t.handler.exportState();
    expect(state).toEqual([{ srcdoc: expect.stringContaining('saved'), rows: 4 }]);
    const u = setup();
    u.handler.restoreState(state);
    expect(u.frames()).toHaveLength(1);
  });

  it('gives the window\'s audio pages its content frames, arming them in frame coordinates', () => {
    let resolver: ((source: MessageEventSource) => any) | null = null;
    const audio = { addResolver: vi.fn((r: (source: MessageEventSource) => any) => { resolver = r; return { dispose: vi.fn() }; }) };
    const t = setup();
    const handler = new LineFeedHandler(t.segments, { send: () => true, isLive: () => true, blobs: new BlobCache() }, audio);
    handler.handle(message('c;k=1;i=1;h=2', '<p>'), live);
    const frame = t.frames().slice(-1)[0];
    const page = resolver!(frame.contentWindow!);
    expect(page).toBeDefined();
    expect(resolver!(window)).toBeUndefined();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    page.arm({ left: 30, top: 40, right: 54, bottom: 64 });
    expect(post).toHaveBeenCalledWith({ name: '_audio_arm', data: { left: 30, top: 40, width: 24, height: 24 } }, '*');
    page.disarm();
    expect(post).toHaveBeenLastCalledWith({ name: '_audio_disarm' }, '*');
    handler.dispose();
  });
});
