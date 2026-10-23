// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { log } from '../src/log';

// tests/setup.ts: a test's spy on the log goes when it ends, so the next test's warnings are heard again.
describe('a spy on the log', () => {
  it('quiets the warnings of the test that made it', () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    vi.spyOn(log, 'error').mockImplementation(() => {});
    expect(vi.isMockFunction(log.warn)).toBe(true);
  });

  it('goes after that test', () => {
    expect(vi.isMockFunction(log.warn)).toBe(false);
    expect(vi.isMockFunction(log.error)).toBe(false);
  });
});
