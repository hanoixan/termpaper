import { beforeEach, describe, expect, it } from 'vitest';
import { blobHash } from '../../src/canvas/blob-cache';
import { CanvasHandler } from '../../src/protocol/handlers/canvas';
import type { Scope } from '../../src/protocol/scopes';
import { loadVectors } from '../protocol/vectors';
import { fakeContext, fakeFactory, fakeTerminal, liveScope, message, outputScope } from './fakes';

interface Vectors { blobs: { hashes: { text: string; h: string }[]; be: { body: string; name: string; h: string } } }
const { blobs } = loadVectors<Vectors>('canvas');
const TOKEN = 'AAAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB';
const ABC = blobs.hashes.find((x) => x.text === 'abc')!.h;
const HELLO = blobs.hashes.find((x) => x.text === 'hello, blob')!.h;
const cached: Scope = { ...liveScope, cacheToken: TOKEN };

type Delivered = { name: string; blob: Blob; type: string };

function setup(scope: Scope = cached, live: Scope[] = [scope], budget?: number) {
  const terminal = fakeTerminal();
  const { ctx, sent, blobs: cache } = fakeContext(live, budget);
  const { factory, pages } = fakeFactory();
  const handler = new CanvasHandler(terminal, ctx, factory, document.createElement('div'));
  void handler.handle(message('cv;k=1;v=1;w=8;h=8', '<p>'), scope);
  const delivered = (page = 0): Delivered[] =>
    pages[page].posted.filter((m) => (m as { name: string }).name === '_blob').map((m) => (m as { data: Delivered }).data);
  const refused = () => sent.filter((s) => s.cmd === 'be').map((s) => `be;${s.keys.map(([k, v]) => `${k}=${v}`).join(';')}`);
  return { handler, sent, cache, pages, delivered, refused, scope };
}

describe('bl (spec 1.3, 1.4)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('delivers a blob whose data matches its h, typed t, and stores it under the scope\'s token, pinned', async () => {
    const t = setup();
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC};t=image/png`, 'abc'), t.scope);
    await t.handler.blobsIdle();
    const [d] = t.delivered();
    expect([d.name, d.type, d.blob.size, d.blob.type]).toEqual(['img', 'image/png', 3, 'image/png']);
    expect(t.cache.held(TOKEN)).toEqual([ABC]);
    expect(t.cache.isPinned(TOKEN, ABC)).toBe(true);
    expect(t.refused()).toEqual([]);
  });

  it('types a blob without t as application/octet-stream', async () => {
    const t = setup();
    void t.handler.handle(message(`bl;k=1;v=1;n=data;h=${HELLO}`, 'hello, blob'), t.scope);
    await t.handler.blobsIdle();
    expect(t.delivered()[0].type).toBe('application/octet-stream');
  });

  it('refuses data that does not match its h with be, and delivers and stores nothing', async () => {
    const t = setup();
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'not abc'), t.scope);
    await t.handler.blobsIdle();
    expect(t.refused()).toEqual([blobs.be.body]);
    expect(t.delivered()).toEqual([]);
    expect(t.cache.bytes).toBe(0);
  });

  it('delivers by reference what the token holds, retyped when t differs', async () => {
    const t = setup();
    t.cache.put(TOKEN, ABC, new Blob(['abc'], { type: 'image/png' }), 'image/png');
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`), t.scope);
    void t.handler.handle(message(`bl;k=1;v=1;n=copy;h=${ABC};t=image/webp`), t.scope);
    await t.handler.blobsIdle();
    const [same, retyped] = t.delivered();
    expect([same.name, same.type, same.blob.type]).toEqual(['img', 'image/png', 'image/png']);
    expect([retyped.name, retyped.type, retyped.blob.type, retyped.blob.size]).toEqual(['copy', 'image/webp', 'image/webp', 3]);
    expect(t.refused()).toEqual([]);
  });

  it('answers a reference the token does not hold with be, even if another token holds it', async () => {
    const t = setup();
    t.cache.put(OTHER, ABC, new Blob(['abc']), 'image/png');
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`), t.scope);
    await t.handler.blobsIdle();
    expect(t.refused()).toEqual([blobs.be.body]);
    expect(t.delivered()).toEqual([]);
  });

  it('delivers without storing when the scope has no token', async () => {
    const t = setup(liveScope);
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'abc'), liveScope);
    await t.handler.blobsIdle();
    expect(t.delivered()).toHaveLength(1);
    expect(t.cache.bytes).toBe(0);
  });

  it('refuses a blob larger than the cache can make room for with le (RFC 3.8); a reference to it then gets be', async () => {
    const t = setup(cached, [cached], 5);
    void t.handler.handle(message(`bl;k=1;v=1;n=data;h=${HELLO}`, 'hello, blob'), t.scope);
    await t.handler.blobsIdle();
    expect(t.delivered()).toEqual([]);
    expect(t.sent.map((s) => s.cmd)).toEqual(['le']);
    expect([t.cache.bytes, t.cache.held(TOKEN)]).toEqual([0, []]);
    void t.handler.handle(message(`bl;k=1;v=1;n=again;h=${HELLO}`), t.scope);
    await t.handler.blobsIdle();
    expect(t.refused()).toEqual([`be;k=1;n=again;h=${HELLO}`]);
  });

  it('lets a name\'s new blob take its old blob\'s room near the budget', async () => {
    const t = setup(cached, [cached], 15);
    const other = 'hello, blub';
    const otherHash = await blobHash(new TextEncoder().encode(other));
    // The stream waits for each (RFC 3.8): the second comes once the first is stored.
    await t.handler.handle(message(`bl;k=1;v=1;n=img;h=${HELLO}`, 'hello, blob'), t.scope);
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${otherHash}`, other), t.scope);
    await t.handler.blobsIdle();
    expect(t.cache.held(TOKEN)).toEqual([otherHash]); // the old one, pinned only by this name, made room
    expect(t.cache.isPinned(TOKEN, otherHash)).toBe(true);
  });

  it('refuses a name that is not printable ASCII, even if one reaches it past the parser', async () => {
    const t = setup();
    for (const name of ['caf\u00e9', 'a\u007fb', 'tab\there']) {
      const msg = message(`bl;k=1;v=1;n=x;h=${ABC}`, 'abc');
      (msg.keys as Map<string, string | true>).set('n', name);
      void t.handler.handle(msg, t.scope);
    }
    await t.handler.blobsIdle();
    expect([t.delivered(), t.refused()]).toEqual([[], []]);
  });

  it('ignores a name outside 0-9 A-Z a-z . _ -, so be never echoes other text (RFC 11)', async () => {
    const t = setup();
    for (const name of ['a b', ' img', '$(reboot)', '`id`', 'a&b', 'a/b', 'a\\b', '"q"', 'a,b', 'a~b']) {
      void t.handler.handle(message(`bl;k=1;v=1;n=${name};h=${ABC}`, 'not abc'), t.scope);
      void t.handler.handle(message(`bl;k=1;v=1;n=${name};h=${HELLO}`), t.scope);
    }
    await t.handler.blobsIdle();
    expect([t.delivered(), t.refused()]).toEqual([[], []]);
    void t.handler.handle(message(`bl;k=1;v=1;n=My_clip-2.webm;h=${ABC}`, 'abc'), t.scope);
    await t.handler.blobsIdle();
    expect(t.delivered().map((d) => d.name)).toEqual(['My_clip-2.webm']);
  });

  it('needs a handshake scope, a live canvas, a name of 1 to 64 characters and a well-formed h', async () => {
    const t = setup();
    const o = setup(outputScope);
    void o.handler.handle(message(`bl;k=BBBBBB;v=1;n=img;h=${ABC}`, 'abc'), outputScope);
    void t.handler.handle(message(`bl;k=1;v=9;n=img;h=${ABC}`, 'abc'), t.scope);
    void t.handler.handle(message(`bl;k=1;v=1;n=${'x'.repeat(65)};h=${ABC}`, 'abc'), t.scope);
    void t.handler.handle(message('bl;k=1;v=1;n=img;h=short', 'abc'), t.scope);
    void t.handler.handle(message(`bl;k=1;v=1;h=${ABC}`, 'abc'), t.scope);
    await Promise.all([t.handler.blobsIdle(), o.handler.blobsIdle()]);
    expect([o.delivered(), t.delivered(), t.refused(), o.refused()]).toEqual([[], [], [], []]);
  });

  it('sends be only while the scope is live', async () => {
    const t = setup(cached, []);
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'wrong'), t.scope);
    await t.handler.blobsIdle();
    expect(t.sent).toEqual([]);
  });

  it('delivers blobs in the order they were sent, though hashing is asynchronous (review focus 4)', async () => {
    const t = setup();
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${HELLO}`, 'hello, blob'), t.scope);
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'abc'), t.scope);
    await t.handler.blobsIdle();
    expect(t.delivered().map((d) => d.blob.size)).toEqual([11, 3]);
    expect(t.cache.isPinned(TOKEN, HELLO)).toBe(false);
    expect(t.cache.isPinned(TOKEN, ABC)).toBe(true);
  });

  it('releases a canvas\'s pins when it is released', async () => {
    const t = setup();
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'abc'), t.scope);
    await t.handler.blobsIdle();
    void t.handler.handle(message('cx;k=1;v=1'), t.scope);
    expect(t.cache.isPinned(TOKEN, ABC)).toBe(false);
    expect(t.cache.held(TOKEN)).toEqual([ABC]);
  });

  it('releases a canvas\'s pins when it freezes (spec 1.5)', async () => {
    const t = setup();
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'abc'), t.scope);
    await t.handler.blobsIdle();
    void t.handler.handle(message('e;k=1;v=1'), t.scope);
    expect(t.cache.isPinned(TOKEN, ABC)).toBe(false);
    expect(t.cache.held(TOKEN)).toEqual([ABC]);
  });

  it('gives a replacement page the canvas\'s current blobs (review focus 5)', async () => {
    const t = setup();
    void t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'abc'), t.scope);
    await t.handler.blobsIdle();
    void t.handler.handle(message('cv;k=1;v=1', '<p>new</p>'), t.scope);
    expect(t.pages).toHaveLength(2);
    expect(t.delivered(1).map((d) => d.name)).toEqual(['img']);
    void t.handler.handle(message(`bl;k=1;v=1;n=two;h=${HELLO}`, 'hello, blob'), t.scope);
    await t.handler.blobsIdle();
    expect(t.delivered(1).map((d) => d.name)).toEqual(['img', 'two']);
  });
});

describe('reserved names (RFC 7.2; review focus 1)', () => {
  it('are never relayed from a program to its canvas page', () => {
    const t = setup();
    for (const name of ['_blob', '_input', '_frozen', '_audio_arm', '_canvas']) {
      void t.handler.handle(message('x;k=1;v=1', JSON.stringify({ name, data: {} })), t.scope);
    }
    void t.handler.handle(message('x;k=1;v=1', JSON.stringify({ name: 'hello', data: 1 })), t.scope);
    expect(t.pages[0].posted).toEqual([{ name: 'hello', data: 1 }]);
  });

  it('holds the stream while a blob is checked, its bytes kept room for until it is stored (RFC 3.8)', async () => {
    const t = setup();
    const held = t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'abc'), t.scope);
    expect(held).toBeInstanceOf(Promise);
    expect(t.cache.reservedBytes).toBe(3);
    await held;
    expect(t.cache.reservedBytes).toBe(0);
    expect(t.cache.bytes).toBe(3);
    // A mismatch is dropped, and its room goes with it.
    await t.handler.handle(message(`bl;k=1;v=1;n=img;h=${HELLO}`, 'abc'), t.scope);
    expect(t.cache.reservedBytes).toBe(0);
  });

  it('refuses a blob with le when its decoded bytes find no room, and checks nothing (RFC 3.8)', async () => {
    const t = setup(cached, [cached], 2);
    expect(t.handler.handle(message(`bl;k=1;v=1;n=img;h=${ABC}`, 'abc'), t.scope)).toBeUndefined();
    await t.handler.blobsIdle();
    expect(t.delivered()).toEqual([]);
    expect(t.sent).toEqual([{ cmd: 'le', keys: [['k', '1'], ['c', 'bl'], ['v', '1'], ['n', 'img'], ['h', ABC]], payload: null }]);
  });
});
