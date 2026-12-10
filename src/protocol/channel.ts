import { LIMITS } from './multipart';
import { log } from '../log';
/**
 * The `x` channel's one rule both ways (RFC 7.2): names beginning with `_`
 * are the terminal's own. A program cannot send one to a page (it would act
 * as the terminal: `_audio_arm`, `_canvas`, `_blob`), and a page cannot send
 * one to its program (the runtime's own messages, `_render_result`,
 * `_focus_release`, never leave the terminal). Every relay goes through here.
 */

interface ChannelMessage {
  name: string;
  data: unknown;
}

export function isReserved(name: string): boolean {
  return name.startsWith('_') || name.startsWith('@');
}

/**
 * The terminal's own events to a program (RFC 7.2.1): `@`-named, relayed only from the terminal. `@drop` is
 * raised by the page runtime, in the page, so it comes through the page's channel: the one `@` name a page's
 * message may carry.
 */
export const TERMINAL_EVENTS = { loaded: '@loaded', placed: '@placed', drop: '@drop', frameError: '@frame-error' } as const;

/** A program's `x` payload as the message its page receives; null drops it (not a named JSON object, or reserved). */
export function fromProgram(payload: Uint8Array): ChannelMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return null;
  }
  return named(parsed);
}

/** A message a page posted, as the `x` its program receives; null drops it (not the runtime's, or reserved). */
export function fromPage(posted: unknown): ChannelMessage | null {
  if (!posted || typeof posted !== 'object' || (posted as { type?: unknown }).type !== 'termpaper') return null;
  return namedFromPage(posted);
}

function named(value: unknown): ChannelMessage | null {
  if (!value || typeof value !== 'object') return null;
  const { name, data } = value as { name?: unknown; data?: unknown };
  if (typeof name !== 'string' || isReserved(name)) return null;
  return { name, data };
}

/** As `named`, for a page's message: the runtime's `@drop` passes too (RFC 7.2.1). */
function namedFromPage(value: unknown): ChannelMessage | null {
  const { name, data } = value as { name?: unknown; data?: unknown };
  if (name === TERMINAL_EVENTS.drop) return { name, data };
  return named(value);
}

/**
 * What a page is told (`_send_error`, heard as termpaper.on('send-error')) when a message it sent could not
 * go to its program: too large for an x (RFC 3.5, 7.2), or its scope has ended. Logged too.
 */
export function sendError(name: string, payload: string): { name: '_send_error'; data: { name: string; error: string } } {
  const error = (payload.length * 3) / 4 > LIMITS.assembled
    ? 'too large: an x carries at most 10 MiB (RFC 3.5)'
    : 'the program is no longer listening';
  warnOnce(error);
  return { name: '_send_error', data: { name, error } };
}

/** Reasons already logged, once each, so a page that keeps sending does not fill the log. The message's
 * name is the page's, so it is not logged (src/log.ts). */
const warned = new Set<string>();

function warnOnce(error: string): void {
  if (warned.has(error)) return;
  warned.add(error);
  log.warn('1338', `a page message was not sent: ${error}`);
}

/** @internal Exported for its tests: logs each reason again. */
export function forgetSendWarnings(): void {
  warned.clear();
}
