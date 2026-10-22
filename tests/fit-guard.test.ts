import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { observeFit } from '../src/terminal';

/** A ResizeObserver double: `fire` runs the callback as a resize would. */
class FakeObserver {
  static last: FakeObserver | null = null;
  observed: Element[] = [];
  disconnected = false;
  constructor(private readonly cb: () => void) {
    FakeObserver.last = this;
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  disconnect() {
    this.disconnected = true;
  }
  fire() {
    this.cb();
  }
}

describe('fitting a pane to its container', () => {
  let size = { w: 800, h: 600 };
  let hidden = false;
  let container: HTMLElement;
  const fit = vi.fn();
  const made: { dispose(): void }[] = [];
  const observe = (el: HTMLElement, f: () => void) => {
    const o = observeFit(el, f);
    made.push(o);
    return o;
  };

  beforeEach(() => {
    size = { w: 800, h: 600 };
    hidden = false;
    fit.mockReset();
    container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { get: () => size.w });
    Object.defineProperty(container, 'clientHeight', { get: () => size.h });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    vi.stubGlobal('ResizeObserver', FakeObserver);
  });
  afterEach(() => {
    for (const o of made.splice(0)) o.dispose();
    vi.unstubAllGlobals();
  });

  it('fits when the container resizes', () => {
    observe(container, fit);
    expect(FakeObserver.last!.observed).toEqual([container]);
    FakeObserver.last!.fire();
    expect(fit).toHaveBeenCalledTimes(1);
  });

  it('does not fit a container of no size (a minimized window), which would make the pane 2x1', () => {
    observe(container, fit);
    size = { w: 0, h: 0 };
    FakeObserver.last!.fire();
    expect(fit).not.toHaveBeenCalled();
  });

  it('does not fit while the document is hidden, and fits once it is shown again', () => {
    observe(container, fit);
    hidden = true;
    FakeObserver.last!.fire();
    expect(fit).not.toHaveBeenCalled();
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fit).toHaveBeenCalledTimes(1);
  });

  it('guards fits asked for directly too', () => {
    const guarded = observe(container, fit);
    size = { w: 0, h: 0 };
    guarded.fit();
    expect(fit).not.toHaveBeenCalled();
    size = { w: 10, h: 10 };
    guarded.fit();
    expect(fit).toHaveBeenCalledTimes(1);
  });

  it('holds every fit while held (a carried buffer is parsed at its old size), then fits once released', async () => {
    const guarded = observe(container, fit);
    let release!: () => void;
    guarded.hold(new Promise<void>((r) => { release = r; }));
    FakeObserver.last!.fire();
    guarded.fit();
    expect(fit).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(fit).toHaveBeenCalledTimes(1));
  });

  it('fits once released by a promise that rejects, and leaves no rejection unhandled', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const guarded = observe(container, fit);
      guarded.hold(Promise.reject(new Error('the terminal went away')));
      await vi.waitFor(() => expect(fit).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('stops observing when disposed', () => {
    const guarded = observe(container, fit);
    guarded.dispose();
    expect(FakeObserver.last!.disconnected).toBe(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fit).not.toHaveBeenCalled();
  });
});
