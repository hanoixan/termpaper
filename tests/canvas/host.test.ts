import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasHost, FIRST_FRAME_MS, HostEvents } from '../../src/canvas/host';
import { FrozenBudget } from '../../src/canvas/frozen-budget';
import { PAGE_LOAD_MS, PAGE_QUEUE_BYTES, PAGE_QUEUE_MESSAGES } from '../../src/protocol/limits';
import { PaneLivePages } from '../../src/protocol/live-pages';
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

  // The renderer uploads when the frame count moves: counted before the page's copy, a render between the
  // two uploaded the old picture as the new frame, and the new one never showed.
  it('counts a frame, and tells the renderer, once the page has it in its source', () => {
    const { host, events, pages } = setup();
    const record = host.create('<p>', 64, 32);
    fromPage(pages[0], '_frame');
    pages[0]!.holdShown = [];
    fromPage(pages[0], '_frame');
    expect(record.frame).toBe(1);
    expect(events.frame).toHaveBeenCalledTimes(1);
    pages[0]!.holdShown.shift()!();
    expect(record.frame).toBe(2);
    expect(events.frame).toHaveBeenCalledTimes(2);
  });

  it("keeps each page's input handlers, a replacement's until it takes over, and relays answers (RFC 7.4)", () => {
    const { host, events, pages } = setup();
    events.inputHandlers = vi.fn();
    events.inputAnswer = vi.fn();
    const record = host.create('a', 4, 4);
    expect(host.handlersOf(record)).toEqual({ key: false, pointer: false, wheel: false });
    fromPage(pages[0], '_handlers', { key: true });
    expect(host.handlersOf(record)).toEqual({ key: true, pointer: false, wheel: false });
    expect(events.inputHandlers).toHaveBeenCalledWith(record);
    fromPage(pages[0], '_answer', { n: 1, claimed: true });
    expect(events.inputAnswer).toHaveBeenCalledWith(record, { n: 1, claimed: true });
    host.replace(record, 'b');
    fromPage(pages[1], '_handlers', { pointer: true });
    expect(host.handlersOf(record).key).toBe(true); // the old page's, until the new one draws
    fromPage(pages[1], '_frame');
    expect(host.handlersOf(record)).toEqual({ key: false, pointer: true, wheel: false });
    expect(events.message).not.toHaveBeenCalled();
    host.freeze(record, 'released');
    expect(host.handlersOf(record).pointer).toBe(false);
  });

  it('gives keyboard focus to live pages only, returning their frame', () => {
    const { host, pages } = setup();
    const record = host.create('a', 4, 4);
    expect(host.focus(record)).toBe(pages[0].iframe);
    expect(pages[0].focused).toBe(1);
    host.freeze(record, 'released');
    expect(host.focus(record)).toBeNull();
    expect(pages[0].focused).toBe(1);
  });

  it('freezes the oldest live canvas past the live limit', () => {
    const { host, events } = setup({ live: 2, frozenBytes: 1 << 28 });
    const [a, b, c] = [host.create('a', 1, 1), host.create('b', 1, 1), host.create('c', 1, 1)];
    expect([a.state, b.state, c.state]).toEqual(['frozen', 'live', 'live']);
    expect(events.frozen).toHaveBeenCalledWith(a, 'limit');
  });

  it("past a program's own limit, ends only that program's canvases (RFC 3.8)", () => {
    const pages = new PaneLivePages({ window: null, perScope: 2, perPane: 8 });
    const events: HostEvents = {
      message: vi.fn(), frozen: vi.fn(), frame: vi.fn(), resized: vi.fn(), changed: vi.fn(), overBudget: vi.fn(),
    };
    const host = new CanvasHost(fakeFactory().factory, document.createElement('div'), events, { frozenBytes: 1 << 28, pages });
    const [a, b] = [{}, {}];
    const b1 = host.create('b1', 1, 1, 'f', b);
    const [a1, a2, a3] = [host.create('a1', 1, 1, 'f', a), host.create('a2', 1, 1, 'f', a), host.create('a3', 1, 1, 'f', a)];
    expect([b1.state, a1.state, a2.state, a3.state]).toEqual(['live', 'frozen', 'live', 'live']);
    expect(events.frozen).toHaveBeenCalledWith(a1, 'limit');
    expect(pages.size).toBe(3);
    host.discard(a2);
    expect(pages.size).toBe(2);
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
    expect(pages[0].posted).toEqual([{ name: 'x' }, { name: '_frozen' }]);
  });

  it('past the frozen budget, discards what no texture uses, then the oldest', async () => {
    const { host, events, pages } = setup({ live: 8, frozenBytes: 1000 });
    const records = [host.create('a', 10, 10), host.create('b', 10, 10), host.create('c', 10, 10)];
    for (const page of pages) fromPage(page, '_frame');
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

  it("past the window's frozen budget, has each pane drop what no texture uses, then discards the oldest of any pane (RFC 3.8)", async () => {
    const win = new FrozenBudget(1000);
    const made = () => {
      const events: HostEvents = {
        message: vi.fn(), frozen: vi.fn(), frame: vi.fn(), resized: vi.fn(), changed: vi.fn(), overBudget: vi.fn(),
      };
      const { factory, pages } = fakeFactory();
      return { events, pages, host: new CanvasHost(factory, document.createElement('div'), events, { frozenBytes: 1 << 28, frozenWindow: win }) };
    };
    const a = made();
    const b = made();
    const still = async (t: ReturnType<typeof made>, name: string) => {
      const record = t.host.create(name, 10, 10);
      fromPage(t.pages[t.pages.length - 1], '_frame');
      t.host.freeze(record, 'released');
      await tick();
      return record;
    };
    const a1 = await still(a, 'a1');
    const b1 = await still(b, 'b1');
    const a2 = await still(a, 'a2');
    expect(a.events.overBudget).toHaveBeenCalled();
    expect(b.events.overBudget).toHaveBeenCalled();
    expect([a1.state, b1.state, a2.state]).toEqual(['discarded', 'frozen', 'frozen']);
    expect(win.bytes).toBe(800);
  });

  it('tells that a live canvas was discarded before its page is destroyed, so its focus ends first', () => {
    const { host, events, pages } = setup();
    const record = host.create('a', 4, 4);
    const destroyedWhenTold: boolean[] = [];
    events.discarded = vi.fn(() => { destroyedWhenTold.push(pages[0].destroyed); });
    host.discard(record);
    expect(destroyedWhenTold).toEqual([false]);
    expect(pages[0].destroyed).toBe(true);
  });

  it('frees a still canvas when the canvas is discarded', async () => {
    const { host, pages } = setup();
    const record = host.create('a', 4, 4);
    const still = document.createElement('canvas');
    still.width = 4;
    still.height = 4;
    pages[0].snapshot = vi.fn(() => Promise.resolve(still));
    fromPage(pages[0], '_frame');
    host.freeze(record, 'released');
    await tick();
    expect(record.still).toBe(still);
    host.discard(record);
    expect([still.width, still.height]).toEqual([0, 0]);
  });

  describe('frames the host does not use', () => {
    class BitmapStub { close = vi.fn(); }
    beforeEach(() => { vi.stubGlobal('ImageBitmap', BitmapStub); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('closes a frame that arrives while the still is being taken', async () => {
      const { host, pages } = setup();
      const record = host.create('a', 4, 4);
      fromPage(pages[0], '_frame');
      host.freeze(record, 'released');
      const late = new BitmapStub();
      fromPage(pages[0], '_frame', late);
      expect(late.close).toHaveBeenCalled();
      await tick();
      expect(record.frame).toBe(1);
    });

    it('closes frames after the first one a canvas frozen before its first frame waited for', async () => {
      const { host, pages } = setup();
      const record = host.create('a', 4, 4);
      host.freeze(record, 'scope');
      const first = new BitmapStub();
      const second = new BitmapStub();
      fromPage(pages[0], '_frame', first);
      fromPage(pages[0], '_frame', second);
      expect(first.close).not.toHaveBeenCalled(); // the page took it
      expect(second.close).toHaveBeenCalled();
      await tick();
      expect(record.still).toEqual({ still: 'a' });
    });
  });

  describe('freezing before the first frame (a program that draws once and exits)', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); });

    /** A page whose still is whatever it last drew. */
    function waiting() {
      const t = setup();
      const record = t.host.create('a', 4, 4);
      const page = t.pages[0];
      page.snapshot = vi.fn(() => Promise.resolve(page.source as TexImageSource));
      t.host.freeze(record, 'scope');
      return { ...t, record, page };
    }

    it('waits for the first frame, takes the still from it and destroys the page', async () => {
      const { record, page, events } = waiting();
      expect(record.state).toBe('frozen');
      await vi.advanceTimersByTimeAsync(0);
      expect(page.snapshot).not.toHaveBeenCalled();
      expect(page.destroyed).toBe(false);
      fromPage(page, 'click', { x: 1 });
      fromPage(page, '_frame');
      await vi.advanceTimersByTimeAsync(0);
      expect(events.message).not.toHaveBeenCalled();
      expect(record.still).toEqual({ placeholder: 'a' });
      expect(page.destroyed).toBe(true);
      expect(record.source).toEqual({ placeholder: 'a' });
      expect(vi.getTimerCount()).toBe(0);
    });

    it(`gives up after ${FIRST_FRAME_MS} ms: frozen with no still`, async () => {
      const { record, page } = waiting();
      await vi.advanceTimersByTimeAsync(FIRST_FRAME_MS - 1);
      expect(page.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(record.state).toBe('frozen');
      expect(record.still).toBeNull();
      expect(record.source).toBeNull();
      expect(page.destroyed).toBe(true);
      expect(page.snapshot).not.toHaveBeenCalled();
    });

    it('cleans up when disposed during the wait', async () => {
      const { host, record, page } = waiting();
      host.dispose();
      expect(page.destroyed).toBe(true);
      expect(record.state).toBe('discarded');
      expect(vi.getTimerCount()).toBe(0);
      fromPage(page, '_frame');
      await vi.advanceTimersByTimeAsync(FIRST_FRAME_MS);
      expect(record.still).toBeNull();
      expect(page.snapshot).not.toHaveBeenCalled();
    });

    const alive = (pages: { destroyed: boolean }[]) => pages.filter((p) => !p.destroyed).length;

    it('never waits for a canvas the terminal freezes itself: cv in a loop keeps at most LIVE pages', () => {
      const { host, pages } = setup();
      for (let i = 0; i < 20; i++) {
        host.create(`c${i}`, 4, 4);
        expect(alive(pages)).toBeLessThanOrEqual(8);
      }
    });

    it('destroys a never-drawn canvas the user closed at once', () => {
      const { host, pages } = setup();
      const record = host.create('a', 4, 4);
      host.freeze(record, 'closed');
      expect(pages[0].destroyed).toBe(true);
      expect(record.still).toBeNull();
    });

    it('keeps waiting pages within the live limit, ending the oldest wait first', () => {
      // A program that opens a scope, defines a canvas and ends the scope, in a loop.
      const { host, pages } = setup();
      const records = [];
      for (let i = 0; i < 20; i++) {
        const record = host.create(`c${i}`, 4, 4);
        records.push(record);
        host.freeze(record, 'scope');
        expect(alive(pages)).toBeLessThanOrEqual(8);
      }
      expect(records[0].state).toBe('frozen');
      expect(records[0].still).toBeNull();
      expect(pages[19].destroyed).toBe(false); // the newest is still waiting
    });
  });

  describe('pages that have not loaded yet (RFC 3.8)', () => {
    afterEach(() => { vi.useRealTimers(); });

    function unloaded() {
      const events: HostEvents = {
        message: vi.fn(), frozen: vi.fn(), frame: vi.fn(), resized: vi.fn(), changed: vi.fn(), overBudget: vi.fn(),
      };
      const { factory, pages } = fakeFactory(false, true);
      const host = new CanvasHost(factory, document.createElement('div'), events);
      return { host, events, pages };
    }

    it(`ends a canvas whose page has not loaded ${PAGE_LOAD_MS} ms after its cv, and lets go of what it held`, async () => {
      vi.useFakeTimers();
      const { host, events, pages } = unloaded();
      const record = host.create('a', 4, 4);
      const loads = host.create('b', 4, 4);
      pages[1].markLoaded();
      await vi.advanceTimersByTimeAsync(PAGE_LOAD_MS - 1);
      expect(record.state).toBe('live');
      await vi.advanceTimersByTimeAsync(1);
      expect(record.state).toBe('frozen');
      expect(events.frozen).toHaveBeenCalledWith(record, 'limit');
      expect(pages[0].destroyed).toBe(true);
      expect(loads.state).toBe('live');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('has room until the page holds too many messages or bytes; then waits for the load', async () => {
      const { host, pages } = unloaded();
      const record = host.create('a', 4, 4);
      for (let i = 0; i < PAGE_QUEUE_MESSAGES - 1; i++) host.post(record, { name: 'm' }, 1);
      expect(host.room(record)).toBeNull();
      host.post(record, { name: '_blob' }); // never counted
      expect(host.room(record)).toBeNull();
      host.post(record, { name: 'm' }, 1);
      const wait = host.room(record);
      expect(wait).toBeInstanceOf(Promise);
      let done = false;
      void wait!.then(() => { done = true; });
      await tick();
      expect(done).toBe(false);
      pages[0].markLoaded();
      await tick();
      expect(done).toBe(true);
      expect(host.room(record)).toBeNull();
      const big = host.create('b', 4, 4);
      host.post(big, { name: 'm' }, PAGE_QUEUE_BYTES);
      expect(host.room(big)).toBeInstanceOf(Promise);
    });

    it('stops waiting when the canvas ends', async () => {
      const { host } = unloaded();
      const record = host.create('a', 4, 4);
      host.post(record, { name: 'm' }, PAGE_QUEUE_BYTES);
      let done = false;
      void host.room(record)!.then(() => { done = true; });
      host.freeze(record, 'released');
      await tick();
      expect(done).toBe(true);
    });
  });
});
