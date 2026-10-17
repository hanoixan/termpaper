import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasHost, HostEvents } from '../../src/canvas/host';
import { fakeFactory, fromPage, tick } from './fakes';

function setup(limits = { live: 8, frozenBytes: 1 << 28 }) {
  const events: HostEvents = {
    message: vi.fn(), frozen: vi.fn(), frame: vi.fn(), resized: vi.fn(), changed: vi.fn(), overBudget: vi.fn(),
  };
  const { factory, pages } = fakeFactory();
  const host = new CanvasHost(factory, document.createElement('div'), events, limits);
  return { host, events, pages };
}

describe('CanvasHost', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('counts frames, relays named messages and never internal ones', () => {
    const { host, events, pages } = setup();
    const record = host.create('<p>', 64, 32);
    expect(record.source).toBeNull();
    fromPage(pages[0], '_frame');
    expect(record.frame).toBe(1);
    expect(record.source).toEqual({ placeholder: '<p>' });
    expect(events.frame).toHaveBeenCalledWith(record);
    fromPage(pages[0], 'click', { x: 1 });
    fromPage(pages[0], '_nav_key', {});
    expect(events.message).toHaveBeenCalledTimes(1);
    expect(events.message).toHaveBeenCalledWith(record, 'click', { x: 1 });
  });

  it('freezes the oldest live canvas past the live limit', () => {
    const { host, events } = setup({ live: 2, frozenBytes: 1 << 28 });
    const [a, b, c] = [host.create('a', 1, 1), host.create('b', 1, 1), host.create('c', 1, 1)];
    expect([a.state, b.state, c.state]).toEqual(['frozen', 'live', 'live']);
    expect(events.frozen).toHaveBeenCalledWith(a, 'limit');
  });

  it('freezing keeps the last frame as a still, destroys the page and ignores it afterwards', async () => {
    const { host, pages } = setup();
    const record = host.create('a', 4, 4);
    fromPage(pages[0], '_frame');
    host.freeze(record, 'released');
    expect(record.state).toBe('frozen');
    expect(record.source).toEqual({ placeholder: 'a' });
    await tick();
    expect(pages[0].destroyed).toBe(true);
    expect(record.source).toEqual({ still: 'a' });
    fromPage(pages[0], '_frame');
    expect(record.frame).toBe(1);
  });

  it('lets a replacement page take over at its first frame, keeping the old frame until then', () => {
    const { host, events, pages } = setup();
    const record = host.create('a', 10, 10);
    fromPage(pages[0], '_frame');
    host.replace(record, 'b', 20, undefined);
    expect(record.source).toEqual({ placeholder: 'a' });
    expect(record.width).toBe(10);
    fromPage(pages[1], '_frame');
    expect(pages[0].destroyed).toBe(true);
    expect(record.source).toEqual({ placeholder: 'b' });
    expect([record.width, record.height]).toEqual([20, 10]);
    expect(events.resized).toHaveBeenCalledWith(record);
  });

  it('posts to live pages only', async () => {
    const { host, pages } = setup();
    const record = host.create('a', 1, 1);
    host.post(record, { name: 'x' });
    host.freeze(record, 'released');
    host.post(record, { name: 'y' });
    expect(pages[0].posted).toEqual([{ name: 'x' }]);
  });

  it('past the frozen budget, discards what no texture uses, then the oldest', async () => {
    const { host, events } = setup({ live: 8, frozenBytes: 1000 });
    const records = [host.create('a', 10, 10), host.create('b', 10, 10), host.create('c', 10, 10)];
    for (const r of records) host.freeze(r, 'released');
    await tick();
    expect(host.frozenBytes()).toBe(1200);
    expect(events.overBudget).toHaveBeenCalled();
    host.enforceBudget(new Set(records));
    expect(records.map((r) => r.state)).toEqual(['discarded', 'frozen', 'frozen']);
    host.enforceBudget(new Set([records[2]]));
    expect(records.map((r) => r.state)).toEqual(['discarded', 'discarded', 'frozen']);
    expect(records[2].source).toEqual({ still: 'c' });
    expect(records[0].source).toBeNull();
  });
});
