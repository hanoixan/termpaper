/**
 * The frontend's warnings and errors, and its info lines, for the app log (termpaper.log, through the
 * `log` command: src-tauri/src/frontend_log.rs), which a release build has, unlike a console. A dev build
 * also says warnings and errors on the console, as `[source] message`. Info lines reach the file by the
 * Rust side's rule (src-tauri/src/applog.rs): in dev and dev-harness builds, and in a release build with
 * TERMPAPER_LOG=info or Settings' "Detailed log (for bug reports)"; otherwise they are dropped there.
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

type Level = 'info' | 'warn' | 'error';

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

/** An error's name as errorKind logs it. */
const ERROR_NAME = /^[A-Za-z]{1,40}$/;

/**
 * What may be logged of a failure a program's data caused: its kind (an Error's name: SyntaxError,
 * InvalidCharacterError, TooLargeError), never its message, which can quote that data (JSON.parse's does).
 * Only a short plain word is taken as a name; anything else gives `Error` or the value's type.
 */
export function errorKind(value: unknown): string {
  const name = typeof value === 'object' && value !== null ? (value as { name?: unknown }).name : undefined;
  // A name is logged only if it is a short plain word: an object's name may be the program's own text.
  if (typeof name === 'string' && ERROR_NAME.test(name)) return name;
  if (value instanceof Error) return 'Error';
  return value === null ? 'null' : typeof value;
}

function format(parts: unknown[]): string {
  const text = parts.map(describeError).join(' ');
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
}

function write(level: Level, source: string, parts: unknown[]): void {
  const message = format(parts);
  // eslint-disable-next-line no-console -- the one place the app's warnings reach the console
  if (import.meta.env.DEV && level !== 'info') console[level](`[${source}] ${message}`);
  try {
    // Nowhere to say a failure to log: the console, in a dev build, has said it already.
    invoke('log', { level, source, message }).catch(() => {});
  } catch {
    // Outside the app (no Tauri): the same.
  }
}

export const log = {
  /** What a step did, for a later look (a restore's window geometry); not a problem. */
  info(source: string, ...parts: unknown[]): void {
    write('info', source, parts);
  },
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

/** Keys a throttle keeps apart; past them, the rest share one. */
const THROTTLE_KEYS = 32;

/**
 * For a warning that can repeat fast (one per bad message a program sends, one per failed periodic save):
 * logged once each `everyMs` for its key, the next one saying how many were held back meanwhile. Keeps
 * the log readable and the calls few; the Rust side's limits still apply.
 */
export class LogThrottle {
  private keys = new Map<string, { at: number; held: number }>();

  constructor(private readonly everyMs: number, private readonly now: () => number = () => Date.now()) {}

  warn(key: string, source: string, ...parts: unknown[]): void {
    const k = this.keys.has(key) || this.keys.size < THROTTLE_KEYS ? key : '\u0000other';
    const t = this.now();
    const entry = this.keys.get(k);
    if (entry && t - entry.at < this.everyMs) {
      entry.held++;
      return;
    }
    this.keys.set(k, { at: t, held: 0 });
    const held = entry?.held ?? 0;
    log.warn(source, ...parts, ...(held > 0 ? [`(and ${held} more like it since the last)`] : []));
  }
}
