import { expect, onTestFinished, vi } from 'vitest';
import { describeError, log } from '../../src/log';

/** A log.warn call as one line, as a dev build's console shows it: `[source] message`. */
export function logLine(source: string, ...parts: unknown[]): string {
  return `[${source}] ${parts.map(describeError).join(' ')}`;
}

/**
 * Quiets log.warn for the rest of the test, and once it ends checks that every warning was one of
 * `expected` (matched against `logLine`). For warnings the code under test may give or not, depending
 * on what ran before it in the file: channel.ts logs each reason a page message was not sent once per
 * module, so only the first test to send "loaded" to an output-only scope hears it (tests/setup.ts fails
 * any other output).
 */
export function allowWarnings(...expected: RegExp[]) {
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
  onTestFinished(() => {
    for (const call of warn.mock.calls) {
      const text = logLine(...call);
      expect(expected.some((e) => e.test(text)), `unexpected warning: ${text}`).toBe(true);
    }
  });
  return warn;
}

/** channel.ts's warning when the terminal tells an output-only program's content it has loaded. */
export const LOADED_NOT_SENT = /^\[1533\] a page message was not sent: the program is no longer listening$/;
