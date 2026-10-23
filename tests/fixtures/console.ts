import { format } from 'node:util';
import { expect, onTestFinished, vi } from 'vitest';

/**
 * Quiets console.warn for the rest of the test, and once it ends checks that every warning was one
 * of `expected`. For warnings the code under test may give or not, depending on what ran before it
 * in the file: channel.ts warns about each page message name once per module, so only the first
 * test to send "loaded" to an output-only scope hears it (tests/setup.ts fails any other output).
 */
export function allowWarnings(...expected: RegExp[]) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => {
    for (const call of warn.mock.calls) {
      const text = format(...call);
      expect(expected.some((e) => e.test(text)), `unexpected warning: ${text}`).toBe(true);
    }
  });
  return warn;
}

/** channel.ts's warning when the terminal tells an output-only program's content it has loaded. */
export const LOADED_NOT_SENT = /^\[1338\] page message "loaded" not sent: the program is no longer listening$/;
