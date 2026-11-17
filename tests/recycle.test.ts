// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { busyBecause, QUIET_MS } from '../src/recycle';

const idle = { focused: false, msSinceKey: QUIET_MS + 1, fullScreen: 0, livePages: 0 };

describe('a window recycled only when idle', () => {
  it('goes when nothing is under way', () => {
    expect(busyBecause(idle)).toBeNull();
  });

  it('waits while focused, typed in, running a full-screen program or showing a live page', () => {
    expect(busyBecause({ ...idle, focused: true })).toBe('focused');
    expect(busyBecause({ ...idle, msSinceKey: 5000 })).toBe('typed in the last minute');
    expect(busyBecause({ ...idle, fullScreen: 1 })).toBe('a full-screen program is running');
    expect(busyBecause({ ...idle, livePages: 2 })).toBe('a protocol page is live');
  });
});
