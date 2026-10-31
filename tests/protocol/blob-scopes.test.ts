// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { PaneIO, PaneProtocol } from '../../src/protocol/pane-protocol';
import { parseBody } from '../../src/protocol/wire';
import { loadVectors } from './vectors';

interface Vectors {
  blobs: { token: string; sc: string; sr: { body: string; held: string[] }; hashes: { text: string; h: string }[] };
}
const { blobs } = loadVectors<Vectors>('canvas');

function pane() {
  const written: string[] = [];
  const io: PaneIO = {
    writeTerminal: () => {},
    writePty: (d) => written.push(new TextDecoder().decode(d)),
    metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
    requestFrame: (fn) => fn(),
    promptConsent: vi.fn(),
  };
  const p = new PaneProtocol(io, undefined, 'y');
  const feed = (body: string) => p.feed(new TextEncoder().encode(`\x1b]1338;${body}\x07`));
  const replies = () => written.splice(0).map((w) => parseBody(w.replace(/^\x011338;/, '').replace(/\x07$/, ''))!);
  return { p, feed, replies };
}

describe('the blob cache token (spec 1.1, 1.2)', () => {
  it('records bc on a handshake scope and lists what the terminal holds under it in bh', () => {
    const t = pane();
    for (const h of blobs.sr.held) t.p.blobs.put(blobs.token, h, new Blob(['x']), 'image/png');
    t.p.blobs.put('BBBBBBBBBBBBBBBBBBBBBB', blobs.hashes[0].h, new Blob(['y']), 'text/plain');
    t.feed(blobs.sc);
    const [sr] = t.replies();
    const expected = parseBody(blobs.sr.body)!;
    expect(sr.cmd).toBe('sr');
    expect(sr.keys.get('s')).toMatch(/^[0-9A-Za-z]{5}$/); // random: the vector's own s is one such draw
    expect(sr.keys.get('k')).toBe(expected.keys.get('k'));
    expect(new Set(String(sr.keys.get('bh')).split(','))).toEqual(new Set(blobs.sr.held));
    expect(t.p.scopes.find(String(sr.keys.get('s')))?.cacheToken).toBe(blobs.token);
  });

  it('sends no bh when nothing is held under the token, or without bc', () => {
    const t = pane();
    t.feed(blobs.sc);
    t.feed('sc;k=ZyXwVu;h');
    const [first, second] = t.replies();
    expect(first.keys.has('bh')).toBe(false);
    expect(second.keys.has('bh')).toBe(false);
    expect(t.p.scopes.find(String(second.keys.get('s')))?.cacheToken).toBeUndefined();
  });

  it('ignores a malformed bc, and bc on an output-only scope', () => {
    const t = pane();
    t.p.blobs.put(blobs.token, blobs.hashes[1].h, new Blob(['x']), 'x/y');
    t.feed('sc;k=AbCdEf;h;bc=short');
    const [sr] = t.replies();
    expect(sr.keys.has('s')).toBe(true);
    expect(sr.keys.has('bh')).toBe(false);
    expect(t.p.scopes.find(String(sr.keys.get('s')))?.cacheToken).toBeUndefined();
    t.feed(`sc;k=ZyXwVu;bc=${blobs.token}`);
    expect(t.replies()).toEqual([]);
    expect(t.p.scopes.find('ZyXwVu')?.cacheToken).toBeUndefined();
  });

  it('forgets every blob when the pane closes', () => {
    const t = pane();
    t.p.blobs.put(blobs.token, blobs.hashes[1].h, new Blob(['abc']), 'x/y');
    t.p.dispose();
    expect(t.p.blobs.bytes).toBe(0);
  });
});
