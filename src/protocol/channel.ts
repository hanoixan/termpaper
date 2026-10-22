/**
 * The `x` channel's one rule both ways (RFC 7.2): names beginning with `_`
 * are the terminal's own. A program cannot send one to a page (it would act
 * as the terminal: `_audio_arm`, `_canvas`, `_blob`), and a page cannot send
 * one to its program (the runtime's own messages, `_render_result`,
 * `_focus_release`, never leave the terminal). Every relay goes through here.
 */

export interface ChannelMessage {
  name: string;
  data: unknown;
}

export function isReserved(name: string): boolean {
  return name.startsWith('_');
}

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
  return named(posted);
}

function named(value: unknown): ChannelMessage | null {
  if (!value || typeof value !== 'object') return null;
  const { name, data } = value as { name?: unknown; data?: unknown };
  if (typeof name !== 'string' || isReserved(name)) return null;
  return { name, data };
}

/**
 * What a page is told (`_send_error`, heard as termpaper.on('send-error')) when a message it sent could not
 * go to its program: too large for an x (RFC 3.5, 7.2), or its scope has ended. Logged too.
 */
export function sendError(name: string, live: boolean): { name: '_send_error'; data: { name: string; error: string } } {
  const error = live ? 'too large: an x carries at most 10 MiB (RFC 3.5)' : 'the program is no longer listening';
  console.warn(`[1338] page message ${JSON.stringify(name)} not sent: ${error}`);
  return { name: '_send_error', data: { name, error } };
}
