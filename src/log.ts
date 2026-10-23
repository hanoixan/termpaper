/**
 * The frontend's warnings and errors, for the app log (termpaper.log, through the `log` command:
 * src-tauri/src/frontend_log.rs), which a release build has, unlike a console. A dev build also says
 * them on the console, as `[source] message`.
 *
 * Use it for every warning and error: `log.warn('tab', 'Could not restore a tab:', e)`. The source is a
 * short name of the part of the app (tab, startup, session, 1338...). Never pass terminal contents or
 * anything a program sent (its output, its page's messages, a blob): the log is for the app's own
 * failures, and a program could fill it. The Rust side bounds what reaches the file anyway (length and
 * rate), and only the app's own windows can write.
 *
 * Tests spy on `log.warn` / `log.error` (tests/setup.ts fails a test on unexpected console output).
 */
import { invoke } from './invoke';

/** A message longer than this (in UTF-16 units) is cut before it is sent. Rust cuts again, shorter.
 * @internal Exported for its tests. */
export const MAX_MESSAGE_CHARS = 4000;

type Level = 'warn' | 'error';

/** An error, or anything thrown or rejected with, as text: `Name: message` for an Error. */
export function describeError(value: unknown): string {
  if (value instanceof Error) return value.message ? `${value.name}: ${value.message}` : value.name;
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/**
 * What may be logged of a failure a program's data caused: its kind (an Error's name: SyntaxError,
 * InvalidCharacterError, TooLargeError), never its message, which can quote that data (JSON.parse's does).
 */
export function errorKind(value: unknown): string {
  if (value instanceof Error) return value.name;
  if (typeof value === 'object' && value !== null && typeof (value as { name?: unknown }).name === 'string') {
    return (value as { name: string }).name;
  }
  return value === null ? 'null' : typeof value;
}

function format(parts: unknown[]): string {
  const text = parts.map(describeError).join(' ');
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
}

function write(level: Level, source: string, parts: unknown[]): void {
  const message = format(parts);
  // eslint-disable-next-line no-console -- the one place the app's warnings reach the console
  if (import.meta.env.DEV) console[level](`[${source}] ${message}`);
  try {
    // Nowhere to say a failure to log: the console, in a dev build, has said it already.
    invoke('log', { level, source, message }).catch(() => {});
  } catch {
    // Outside the app (no Tauri): the same.
  }
}

export const log = {
  warn(source: string, ...parts: unknown[]): void {
    write('warn', source, parts);
  },
  error(source: string, ...parts: unknown[]): void {
    write('error', source, parts);
  },
};

/** A catch handler that logs the failure as a warning: `win.minimize().catch(warnWith('window', 'minimize failed:'))`. */
export function warnWith(source: string, message: string): (err: unknown) => void {
  return (err) => log.warn(source, message, err);
}
