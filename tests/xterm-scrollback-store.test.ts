/**
 * The vendored xterm's patch 41: the scrollback store's hooks. Rows leaving the normal buffer's scrollback
 * are told as records before they go (onScrollbackTrim), clears are told (onScrollbackClear), and records
 * put back at the top (prependScrollback) keep the view, are not told again, and go with releaseScrollback.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

type Buf = { ydisp: number; ybase: number };
const core = (t: Terminal) => (t as unknown as { _core: { buffer: Buf } })._core;
const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
const text = (t: Terminal, y: number) => t.buffer.normal.getLine(y)?.translateToString(true) ?? '';
const lines = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `L${from + i}`).join('\r\n');
const texts = (records: string[]) => records.map((r) => (JSON.parse(r) as { t: string }).t);

function opened(scrollback: number) {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const t = new Terminal({ cols: 10, rows: 5, scrollback, allowProposedApi: true });
  t.open(host);
  return t;
}

/** A 5-row terminal keeping 10 scrollback rows, its trimmed rows collected. */
function store() {
  const t = opened(10);
  const trimmed: string[] = [];
  let clears = 0;
  t.onScrollbackTrim((r) => trimmed.push(...r));
  t.onScrollbackClear(() => clears++);
  return { t, trimmed, clears: () => clears };
}

afterEach(() => document.body.replaceChildren());

describe('patch 41, the scrollback store', () => {
  it('tells the rows leaving the scrollback, the oldest first, before they go', async () => {
    const { t, trimmed } = store();
    await write(t, lines(0, 15));  // 15 rows fit (10 + 5): none trimmed
    expect(trimmed).toEqual([]);
    await write(t, '\r\n' + lines(15, 20));
    expect(texts(trimmed)).toEqual(['L0', 'L1', 'L2', 'L3', 'L4']);
    expect(text(t, 0)).toBe('L5');
  });

  it('keeps colors and wide characters in a record, and gives the row back as it was', async () => {
    const { t, trimmed } = store();
    await write(t, '\x1b[31mre\x1b[0m漢\x1b[4:3mun\x1b[0m\r\n' + lines(1, 20));
    const record = trimmed[0]!;
    expect(texts([record])).toEqual(['re漢un']);
    const u = opened(10);
    await write(u, lines(0, 3));
    u.prependScrollback([record]);
    const row = u.buffer.normal.getLine(0)!;
    expect(row.translateToString(true)).toBe('re漢un');
    expect(row.getCell(0)!.getFgColor()).toBe(1);
    expect(row.getCell(2)!.getWidth()).toBe(2);
    expect(row.getCell(4)!.isUnderline()).toBe(1);
  });

  it('puts records back at the top, the view on the rows it showed', async () => {
    const { t, trimmed } = store();
    await write(t, lines(0, 20));
    t.scrollToTop();
    const before = core(t).buffer.ydisp;
    expect(text(t, before)).toBe('L5');
    expect(t.prependScrollback(trimmed.slice(2))).toBe(3);  // L2-L4
    expect(t.prependedScrollback).toBe(3);
    expect(text(t, 0)).toBe('L2');
    expect(text(t, core(t).buffer.ydisp)).toBe('L5');
    expect(core(t).buffer.ybase).toBe(13);  // 10 + the 3 put back
  });

  it('does not tell put-back rows again when they are trimmed, and releases them untold', async () => {
    const { t, trimmed } = store();
    await write(t, lines(0, 20));
    t.prependScrollback(trimmed.slice());  // L0-L4 back
    trimmed.length = 0;
    expect(t.releaseScrollback()).toBe(5);
    expect(trimmed).toEqual([]);
    expect(text(t, 0)).toBe('L5');
    t.prependScrollback(['{"t":"x","w":0,"n":0,"d":""}', '{"t":"y","w":0,"n":0,"d":""}']);
    // The buffer grew by the 2 put back; new output trims from the top, the put-back rows first, untold.
    await write(t, '\r\n' + lines(20, 22));
    expect(texts(trimmed)).toEqual([]);
    expect(t.prependedScrollback).toBe(0);
    await write(t, '\r\nL22');
    expect(texts(trimmed)).toEqual(['L5']);
  });

  it('tells a clear on ED 3 and a reset, and trims nothing for them', async () => {
    const { t, trimmed, clears } = store();
    await write(t, lines(0, 20));
    trimmed.length = 0;
    await write(t, '\x1b[3J');
    expect(clears()).toBe(1);
    expect(trimmed).toEqual([]);
    expect(t.buffer.normal.length).toBe(5);
    t.reset();
    expect(clears()).toBe(2);
  });

  it('puts nothing back while the alternate buffer is active', async () => {
    const { t, trimmed } = store();
    await write(t, lines(0, 20) + '\x1b[?1049h');
    expect(t.prependScrollback(trimmed)).toBe(0);
  });

  it('releases the put-back rows on a resize', async () => {
    const { t, trimmed } = store();
    await write(t, lines(0, 20));
    t.prependScrollback(trimmed.slice());
    t.resize(12, 5);
    expect(t.prependedScrollback).toBe(0);
    expect(text(t, 0)).toBe('L5');
  });

  it('makes a record that cannot be read a blank row', async () => {
    const t = opened(10);
    await write(t, lines(0, 3));
    expect(t.prependScrollback(['not json'])).toBe(1);
    expect(text(t, 0)).toBe('');
  });
});
