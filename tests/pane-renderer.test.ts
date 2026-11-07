import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AddonManager } from 'common/public/AddonManager';
import {
  ContextBudget,
  DOM_RETRY_MS,
  LOSS_WAIT_MS,
  loadOrDispose,
  MAX_FAILURES,
  PaneRenderer,
  RendererAddon,
  retryDelay,
  STABLE_MS,
} from '../src/pane-renderer';

/** A WebGL addon double: records what it was told, and can lose its context. */
class FakeAddon implements RendererAddon {
  transparent: boolean | null = null;
  provider: unknown = 'unset';
  disposed = false;
  private lossListeners = new Set<() => void>();
  onContextLoss(listener: () => void) {
    this.lossListeners.add(listener);
    return { dispose: () => this.lossListeners.delete(listener) };
  }
  setTransparentBackground(on: boolean) {
    this.transparent = on;
  }
  setTextureProvider(p: unknown) {
    this.provider = p;
  }
  dispose() {
    this.disposed = true;
    this.lossListeners.clear();
  }
  loseContext() {
    for (const l of [...this.lossListeners]) l();
  }
}

describe('a pane renderer', () => {
  let made: FakeAddon[];
  let failNext: number;
  let reuploads: number;
  let hidden: boolean;
  const renderers: PaneRenderer[] = [];
  const provider = { name: 'provider' };
  /** A renderer with its own unlimited budget unless given one; `log` collects its addons. */
  const make = (transparent = false, budget: ContextBudget = new ContextBudget(Infinity), log: FakeAddon[] = made) => {
    const r = new PaneRenderer(
      {
        create: () => {
          if (failNext > 0) {
            failNext--;
            throw new Error('WebGL2 not supported');
          }
          const a = new FakeAddon();
          log.push(a);
          return a;
        },
        reupload: () => reuploads++,
        budget,
      },
      { transparent },
    );
    renderers.push(r);
    return r;
  };
  const last = () => made[made.length - 1];
  const showDocument = () => {
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  /** Three failures in a row: addons that cannot be made. */
  const toDom = () => {
    failNext = MAX_FAILURES;
    const r = make();
    vi.advanceTimersByTime(retryDelay(1) + retryDelay(2));
    expect(r.mode).toBe('dom');
    return r;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    made = [];
    failNext = 0;
    reuploads = 0;
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  });
  afterEach(() => {
    for (const r of renderers.splice(0)) r.dispose();
    vi.useRealTimers();
  });

  it('starts on WebGL with the transparent background it was given', () => {
    const r = make(true);
    expect(r.mode).toBe('webgl');
    expect(made).toHaveLength(1);
    expect(last().transparent).toBe(true);
  });

  it('keeps the provider and background for the addon it has, and for the next', () => {
    const r = make();
    r.setTextureProvider(provider);
    r.setTransparentBackground(true);
    expect(last().provider).toBe(provider);
    expect(last().transparent).toBe(true);
  });

  it('after a context loss, disposes the addon and makes a new one with the same settings, and re-uploads textures', () => {
    const r = make();
    r.setTextureProvider(provider);
    r.setTransparentBackground(true);
    const first = last();
    reuploads = 0;
    first.loseContext();
    expect(first.disposed).toBe(true);
    vi.advanceTimersByTime(retryDelay(0));
    expect(made).toHaveLength(2);
    expect(last()).not.toBe(first);
    expect(last().provider).toBe(provider);
    expect(last().transparent).toBe(true);
    expect(reuploads).toBe(1);
    expect(r.mode).toBe('webgl');
  });

  it('counts a loss soon after a recreation as a failure, and goes to the DOM renderer after three', () => {
    const r = make();
    vi.advanceTimersByTime(STABLE_MS);
    for (let i = 0; i < MAX_FAILURES; i++) {
      last().loseContext();
      expect(r.mode).toBe('webgl');
      vi.advanceTimersByTime(retryDelay(r.failures));
      expect(made).toHaveLength(i + 2);
    }
    // The third recreation is lost again at once: three failures.
    last().loseContext();
    expect(r.mode).toBe('dom');
    expect(r.failures).toBe(MAX_FAILURES);
    // No new addon until the slow retry.
    vi.advanceTimersByTime(DOM_RETRY_MS - 1);
    expect(made).toHaveLength(MAX_FAILURES + 1);
    expect(last().disposed).toBe(true);
  });

  it('counts an addon that cannot be made as a failure, retrying later', () => {
    const r = make();
    failNext = 1;
    last().loseContext();
    vi.advanceTimersByTime(retryDelay(0));
    expect(r.failures).toBe(1);
    expect(made).toHaveLength(1);
    vi.advanceTimersByTime(retryDelay(1));
    expect(made).toHaveLength(2);
    expect(r.mode).toBe('webgl');
  });

  it('goes to the DOM renderer when an addon cannot be made three times', () => {
    toDom();
    expect(made).toHaveLength(0);
  });

  it('forgets failures once an addon has lasted', () => {
    const r = make();
    last().loseContext();
    vi.advanceTimersByTime(retryDelay(0));
    last().loseContext();
    expect(r.failures).toBe(1);
    vi.advanceTimersByTime(retryDelay(1) + STABLE_MS);
    expect(r.failures).toBe(0);
  });

  it('releases its context when hidden, and on show makes a new addon and re-uploads textures', () => {
    const r = make(true);
    r.setTextureProvider(provider);
    const first = last();
    r.release();
    expect(first.disposed).toBe(true);
    expect(r.mode).toBe('released');
    r.setTransparentBackground(false);
    reuploads = 0;
    r.restore();
    expect(r.mode).toBe('webgl');
    expect(made).toHaveLength(2);
    expect(last().provider).toBe(provider);
    expect(last().transparent).toBe(false);
    expect(reuploads).toBe(1);
  });

  it('does not recreate while released, and restoring twice makes one addon', () => {
    const r = make();
    last().loseContext();
    r.release();
    vi.advanceTimersByTime(60_000);
    expect(made).toHaveLength(1);
    r.restore();
    r.restore();
    expect(made).toHaveLength(2);
  });

  it('forgets a recovery in progress when hidden: a loss after showing again is not a failure', () => {
    const r = make();
    last().loseContext();
    vi.advanceTimersByTime(retryDelay(0));
    r.release();
    r.restore();
    last().loseContext();
    expect(r.failures).toBe(0);
  });

  it('disposes its addon and makes no more', () => {
    const r = make();
    const first = last();
    first.loseContext();
    r.dispose();
    vi.advanceTimersByTime(60_000);
    expect(first.disposed).toBe(true);
    expect(made).toHaveLength(1);
    r.restore();
    expect(made).toHaveLength(1);
  });

  describe('on the DOM renderer', () => {
    it('tries one addon again when its tab is shown, and keeps it once it lasts', () => {
      const r = toDom();
      r.release();
      expect(r.mode).toBe('released');
      r.restore();
      expect(r.mode).toBe('webgl');
      expect(made).toHaveLength(1);
      vi.advanceTimersByTime(STABLE_MS);
      expect(r.failures).toBe(0);
    });

    it('goes back to DOM at once when that one try fails', () => {
      const r = toDom();
      r.release();
      failNext = 1;
      r.restore();
      expect(r.mode).toBe('dom');
      expect(made).toHaveLength(0);
    });

    it('goes back to DOM when the tried addon is lost again soon', () => {
      const r = toDom();
      r.release();
      r.restore();
      last().loseContext();
      expect(r.mode).toBe('dom');
    });

    it('tries again when the document is shown', () => {
      const r = toDom();
      showDocument();
      expect(r.mode).toBe('webgl');
      expect(made).toHaveLength(1);
    });

    it('does not try while the document is hidden', () => {
      const r = toDom();
      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(DOM_RETRY_MS);
      expect(r.mode).toBe('dom');
      expect(made).toHaveLength(0);
    });

    it('tries again every DOM_RETRY_MS', () => {
      const r = toDom();
      failNext = 1;
      vi.advanceTimersByTime(DOM_RETRY_MS);
      expect(r.mode).toBe('dom');
      expect(made).toHaveLength(0);
      vi.advanceTimersByTime(DOM_RETRY_MS);
      expect(r.mode).toBe('webgl');
      expect(made).toHaveLength(1);
    });
  });

  describe('sharing the window\'s contexts', () => {
    it('keeps no more addons than the cap: the least recently used pane waits on DOM', () => {
      const budget = new ContextBudget(2);
      const a: FakeAddon[] = [];
      const r1 = make(false, budget, a);
      const r2 = make(false, budget, a);
      const r3 = make(false, budget, a);
      expect([r1.mode, r2.mode, r3.mode]).toEqual(['waiting', 'webgl', 'webgl']);
      expect(a[0].disposed).toBe(true);
      expect(budget.live).toBe(2);
    });

    it('gives a waiting pane a context when it is focused, taking the least recently used one', () => {
      const budget = new ContextBudget(2);
      const r1 = make(false, budget);
      const r2 = make(false, budget);
      const r3 = make(false, budget);
      r1.touch();
      expect([r1.mode, r2.mode, r3.mode]).toEqual(['webgl', 'waiting', 'webgl']);
      expect(budget.live).toBe(2);
    });

    it('gives a freed context to the most recently used waiting pane', () => {
      const budget = new ContextBudget(1);
      const r1 = make(false, budget);
      const r2 = make(false, budget);
      const r3 = make(false, budget);
      expect([r1.mode, r2.mode, r3.mode]).toEqual(['waiting', 'waiting', 'webgl']);
      r3.dispose();
      expect([r1.mode, r2.mode]).toEqual(['waiting', 'webgl']);
      r2.release();
      expect(r1.mode).toBe('webgl');
      expect(budget.live).toBe(1);
    });

    it('a pane gone to DOM frees its context', () => {
      const budget = new ContextBudget(1);
      const r1 = make(false, budget);
      const r2 = make(false, budget);
      expect(r1.mode).toBe('waiting');
      failNext = MAX_FAILURES;
      last().loseContext();
      vi.advanceTimersByTime(retryDelay(0) + retryDelay(1) + retryDelay(2));
      expect(r2.mode).toBe('dom');
      expect(r1.mode).toBe('webgl');
    });

    it('counts a loss as a failure when another pane made a context just before it was lost', () => {
      const budget = new ContextBudget(Infinity);
      const r1 = make(false, budget);
      const mine = last();
      vi.advanceTimersByTime(STABLE_MS);
      make(false, budget);
      // The addon tells of a loss LOSS_WAIT_MS after it happened.
      vi.advanceTimersByTime(LOSS_WAIT_MS);
      mine.loseContext();
      expect(r1.failures).toBe(1);
    });

    it('keeps no pane alive in its record of new contexts (a closed mini split\'s terminal goes)', () => {
      const budget = new ContextBudget(Infinity);
      const r1 = make(false, budget);
      r1.dispose();
      const record = (budget as unknown as { created: Record<string, unknown>[] }).created;
      expect(record).toHaveLength(1);
      // Numbers only: no renderer, nor anything else that could hold one.
      expect(record.every((c) => Object.values(c).every((v) => typeof v === 'number'))).toBe(true);
    });

    it('does not count a loss when no other pane made a context then', () => {
      const budget = new ContextBudget(Infinity);
      const r1 = make(false, budget);
      vi.advanceTimersByTime(STABLE_MS + LOSS_WAIT_MS);
      last().loseContext();
      expect(r1.failures).toBe(0);
    });
  });
});

describe('loading an addon that fails to activate', () => {
  it('disposes it and takes it out of the terminal\'s addons', () => {
    const manager = new AddonManager();
    const disposed = vi.fn();
    const addon = {
      activate: () => {
        throw new Error('WebGL2 not supported');
      },
      dispose: disposed,
    };
    expect(() => loadOrDispose((a) => manager.loadAddon({} as never, a), addon)).toThrow('WebGL2 not supported');
    expect(disposed).toHaveBeenCalledTimes(1);
    expect((manager as unknown as { _addons: unknown[] })._addons).toHaveLength(0);
  });
});
