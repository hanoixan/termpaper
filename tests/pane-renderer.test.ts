import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PaneRenderer, RendererAddon, STABLE_MS, MAX_FAILURES, retryDelay } from '../src/pane-renderer';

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
  const provider = { name: 'provider' };
  const make = (transparent = false) =>
    new PaneRenderer(
      {
        create: () => {
          if (failNext > 0) {
            failNext--;
            throw new Error('WebGL2 not supported');
          }
          const a = new FakeAddon();
          made.push(a);
          return a;
        },
        reupload: () => reuploads++,
      },
      { transparent },
    );
  const last = () => made[made.length - 1];

  beforeEach(() => {
    vi.useFakeTimers();
    made = [];
    failNext = 0;
    reuploads = 0;
  });
  afterEach(() => vi.useRealTimers());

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
    vi.advanceTimersByTime(60_000);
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
    failNext = MAX_FAILURES;
    const r = make();
    vi.advanceTimersByTime(60_000);
    expect(r.mode).toBe('dom');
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

  it('stays on the DOM renderer through hide and show', () => {
    failNext = MAX_FAILURES;
    const r = make();
    vi.advanceTimersByTime(60_000);
    r.release();
    r.restore();
    expect(r.mode).toBe('dom');
    expect(made).toHaveLength(0);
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
});
