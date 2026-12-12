// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { DeniedRuns, MARK_EXPIRY_MS, RowCollapse } from '../../src/collapse';
import type { Clock } from '../../src/protocol/pane-protocol';

const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
const lines = (t: Terminal) =>
  Array.from({ length: t.buffer.normal.length }, (_, y) => t.buffer.normal.getLine(y)!.translateToString(true));

class FakeClock implements Clock {
  t = 0;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  now() { return this.t; }
  setTimer(fn: () => void, ms: number) { const id = this.next++; this.timers.push({ at: this.t + ms, fn, id }); return id; }
  clearTimer(id: unknown) { this.timers = this.timers.filter((x) => x.id !== id); }
  advance(to: number) {
    this.t = to;
    for (const due of this.timers.filter((x) => x.at <= to)) { this.clearTimer(due.id); due.fn(); }
  }
}

async function setup(content: string, options: { allowed?: boolean; occupied?: (line: number) => boolean; cols?: number; rows?: number } = {}) {
  const t = new Terminal({ cols: options.cols ?? 10, rows: options.rows ?? 8, scrollback: 50, allowProposedApi: true });
  await write(t, content);
  const clock = new FakeClock();
  const allowed = vi.fn(() => options.allowed ?? true);
  const collapse = new RowCollapse(t, { allowed, occupied: options.occupied ?? (() => false) }, clock);
  return { t, clock, collapse, allowed };
}

describe('RowCollapse (spec 3)', () => {
  it('deletes marked blank rows above the cursor at the prompt mark, so the prompt moves up', async () => {
    const { t, collapse } = await setup('top\r\n\r\n\r\nend\r\n$ ');
    collapse.mark([1, 2]);
    expect(collapse.marked()).toEqual([1, 2]);
    collapse.promptMark();
    expect(lines(t).slice(0, 3)).toEqual(['top', 'end', '$ ']);
    expect(t.buffer.normal.cursorY).toBe(2);
    expect(collapse.marked()).toEqual([]);
  });

  it('keeps a row written to since it was marked, and drops its mark', async () => {
    const { t, collapse } = await setup('top\r\n\r\n\r\nend\r\n$ ');
    collapse.mark([1, 2]);
    await write(t, '\x1b7\x1b[3;1Hnew\x1b8');
    collapse.promptMark();
    expect(lines(t).slice(0, 4)).toEqual(['top', 'new', 'end', '$ ']);
    expect(collapse.marked()).toEqual([]);
  });

  it('keeps rows with attributes, wrapped continuations, and rows at or below the cursor (review focus 3)', async () => {
    const { t, collapse } = await setup('\x1b[41m \x1b[0m\r\n' + 'a'.repeat(10) + ' \r\n$ ');
    collapse.mark([0, 2, 3, 4]); // a red space; the wrapped space; the prompt; below it
    collapse.promptMark();
    expect(lines(t).slice(0, 4)).toEqual([' ', 'a'.repeat(10), ' ', '$ ']);
    expect(t.buffer.normal.getLine(2)!.isWrapped).toBe(true);
  });

  it('keeps rows that content covers', async () => {
    const { t, collapse } = await setup('top\r\n\r\n\r\nend\r\n$ ', { occupied: (line) => line === 2 });
    collapse.mark([1, 2]);
    collapse.promptMark();
    expect(lines(t).slice(0, 4)).toEqual(['top', '', 'end', '$ ']);
  });

  it('deletes nothing where collapse is not allowed, and still drops the marks', async () => {
    const { t, collapse } = await setup('top\r\n\r\nend\r\n$ ', { allowed: false });
    collapse.mark([1]);
    collapse.promptMark();
    expect(lines(t).slice(0, 3)).toEqual(['top', '', 'end']);
    expect(collapse.marked()).toEqual([]);
  });

  it('deletes nothing while a draw run is open, and still drops the marks (spec 3.3)', async () => {
    const { t, collapse } = await setup('top\r\n\r\nend\r\n$ ');
    collapse.mark([1]);
    t.setDrawPen({ handle: 7, mask: { kind: 'any' }, offset: [0, 0] });
    collapse.promptMark();
    expect(lines(t).slice(0, 3)).toEqual(['top', '', 'end']);
    expect(collapse.marked()).toEqual([]);
    t.setDrawPen(null);
    collapse.promptMark();
    expect(lines(t).slice(0, 3)).toEqual(['top', '', 'end']);
    expect(collapse.marked()).toEqual([]);
  });

  it('deletes nothing on the alternate screen, and does not mark there', async () => {
    const { t, collapse } = await setup('top\r\n\r\nend\r\n$ ');
    collapse.mark([1]);
    await write(t, '\x1b[?1049h');
    collapse.promptMark();
    collapse.mark([1]);
    expect(collapse.marked()).toEqual([]);
    await write(t, '\x1b[?1049l');
    expect(lines(t).slice(0, 3)).toEqual(['top', '', 'end']);
  });

  it('follows its rows through reflow', async () => {
    const { t, collapse } = await setup('a'.repeat(10) + '\r\n\r\nend\r\n$ ', { rows: 4 });
    collapse.mark([1]);
    t.resize(5, 4);
    expect(collapse.marked()).toEqual([2]);
    collapse.promptMark();
    expect(lines(t).filter((s) => s)).toEqual(['aaaaa', 'aaaaa', 'end', '$ ']);
  });

  it('lets marks expire after 60 s without a prompt mark', async () => {
    const { t, clock, collapse } = await setup('top\r\n\r\nend\r\n$ ');
    collapse.mark([1]);
    clock.advance(MARK_EXPIRY_MS - 1);
    expect(collapse.marked()).toEqual([1]);
    clock.advance(MARK_EXPIRY_MS);
    expect(collapse.marked()).toEqual([]);
    collapse.promptMark();
    expect(lines(t).slice(0, 3)).toEqual(['top', '', 'end']);
  });

  it('marks nothing and deletes nothing once disposed', async () => {
    const { t, collapse } = await setup('top\r\n\r\nend\r\n$ ');
    collapse.mark([1]);
    collapse.dispose();
    collapse.mark([1]);
    collapse.promptMark();
    expect(lines(t).slice(0, 3)).toEqual(['top', '', 'end']);
  });
});

describe('DeniedRuns: the rows of draw runs the user denied', () => {
  it('marks every row a run went over, and the blank ones go at the prompt mark', async () => {
    // A banner letter three rows tall, denied: its letter on the first row, colored spaces on the others.
    const { t, collapse } = await setup('$ banner\r\n');
    const runs = new DeniedRuns(t, collapse);
    await write(t, '\r\n\r\n\x1b[2A');
    runs.edge('start');
    await write(t, '\x1b[33mH \x1b[1B\x1b[2D\x1b[33m  \x1b[1B\x1b[2D\x1b[33m  ');
    runs.edge('end');
    await write(t, '\x1b[0m\r\n$ ');
    expect(collapse.marked()).toEqual([1, 2, 3]);
    collapse.promptMark();
    expect(lines(t).slice(0, 3)).toEqual(['$ banner', 'H ', '$ ']);
  });

  it('marks nothing for a run with no start, or on the alternate screen', async () => {
    const { t, collapse } = await setup('x\r\n');
    const runs = new DeniedRuns(t, collapse);
    runs.edge('end');
    await write(t, '\x1b[?1049h');
    runs.edge('start');
    runs.edge('end');
    expect(collapse.marked()).toEqual([]);
  });
});

