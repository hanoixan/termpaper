/** Find in a pane (find-bar.ts): matches in memory and on disk, newest first; one beyond reach said so. */
import { afterEach, describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { FindBar, memoryMatches } from '../src/find-bar';
import { ScrollbackStore, type StoreFile, type StoreTerminal } from '../src/scrollback-store';

function fakeFile(): StoreFile {
  const files = new Map<string, string[]>();
  return {
    append: async (k, r) => { const rows = [...(files.get(k) ?? []), ...r]; files.set(k, rows); return rows.length; },
    read: async (k, s, c) => (files.get(k) ?? []).slice(s, s + c),
    len: async (k) => files.get(k)?.length ?? 0,
    delete: async (k) => { files.delete(k); },
    search: async (k, q, _c, before, limit) => {
      const rows = (files.get(k) ?? []).slice(0, before ?? undefined);
      const found: number[] = [];
      for (let i = rows.length - 1; i >= 0 && found.length < limit; i--) if ((JSON.parse(rows[i]!) as { t: string }).t.includes(q)) found.push(i);
      return found;
    },
  };
}
const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
function opened() {
  if (!window.matchMedia) Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const t = new Terminal({ cols: 20, rows: 5, scrollback: 10, allowProposedApi: true });
  t.open(host);
  return { t, host };
}
afterEach(() => document.body.replaceChildren());

describe('find in a pane', () => {
  it('finds in memory newest first, case as asked, across wrapped rows', async () => {
    const { t } = opened();
    await write(t, 'apple\r\nBanana\r\napple pie\r\n' + 'x'.repeat(18) + 'apple');
    const m = memoryMatches(t, 'apple', false);
    expect(m.map((x) => x.where === 'memory' && [x.line, x.col])).toEqual([[3, 18], [2, 0], [0, 0]]);
    expect(memoryMatches(t, 'banana', true)).toEqual([]);
    expect(memoryMatches(t, 'banana', false)).toHaveLength(1);
  });

  it('goes on to the rows on disk, putting them back and selecting the match', async () => {
    const { t, host } = opened();
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p', null, false, fakeFile());
    await write(t, 'needle here\r\n' + Array.from({ length: 30 }, (_, i) => `row ${i}`).join('\r\n'));
    await store.settled();
    const bar = new FindBar(host, t, () => store);
    bar.open();
    (bar.element.querySelector('input') as HTMLInputElement).value = 'needle';
    await bar.search();
    expect(t.getSelection()).toBe('needle');
    expect(bar.element.querySelector('.find-bar-status')!.textContent).toBe('1 of 1');
    expect(t.prependedScrollback).toBeGreaterThan(0);
    bar.close();
    expect(bar.isOpen).toBe(false);
  });

  it('says no matches, and Escape closes it', async () => {
    const { t, host } = opened();
    const bar = new FindBar(host, t, () => undefined);
    bar.open('zzz');
    await bar.search();
    expect(bar.element.querySelector('.find-bar-status')!.textContent).toBe('No matches');
    bar.element.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(bar.isOpen).toBe(false);
  });
});
