/**
 * The message grammar of RFC section 3: a body is everything between
 * "1338;" and the terminator, `cmd *(;key[=value]) [:base64]`.
 */
export type KeyValue = string | true;

export interface Message {
  cmd: string;
  keys: Map<string, KeyValue>;
  /** Base64 text, still encoded; null when there is no ":". */
  payload: string | null;
  /** The body exactly as received, for the chained hash. */
  body: string;
}

/** The longest message, framing included (RFC 3.5), and the framing around a body in each direction. */
export { MAX_MESSAGE } from './limits';
/** ESC ] 1338 ; ... BEL (ESC \ is a byte longer: the output parser drops a full body so ended). */
export const OUTPUT_FRAME_BYTES = '\x1b]1338;'.length + 1;
/**
 * SOH 1338; ... BEL.
 * @internal Exported for its tests.
 */
export const INPUT_FRAME_BYTES = '\x011338;'.length + 1;

const COMMAND = /^[a-z]{1,2}$/;
/** A key (RFC 3.1 `key`): one to three lowercase letters. */
const KEY = /^[a-z]{1,3}$/;
/** A value (RFC 3.1 `value`): printable ASCII but `;`, `:` and `=`. */
const VALUE = /^[\x20-\x39\x3c\x3e-\x7e]+$/;
/** A payload (RFC 3.1 `payload`): whole quads, padding only at its end; nothing atob would refuse. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const DECIMAL = /^(0|[1-9][0-9]{0,15})$/;
/** An edge of line feed content (RFC 8.2): 0–65535 with an optional sign, "-0" apart from "0". */
const EDGE = /^(-?)(0|[1-9][0-9]{0,4})$/;

/**
 * The keys whose definition allows an empty value (RFC 3.1), as `cmd;key`: the four edges of `c` (RFC 8.2), where
 * an empty value leaves the side free. An empty value on any other key makes the message malformed.
 */
const EMPTY_ALLOWED = new Set(['c;ct', 'c;cb', 'c;cl', 'c;cr']);

export function parseBody(body: string): Message | null {
  const colon = body.indexOf(':');
  const head = colon < 0 ? body : body.slice(0, colon);
  const payload = colon < 0 ? null : body.slice(colon + 1);
  if (payload !== null && !BASE64.test(payload)) return null;
  const [cmd = '', ...fields] = head.split(';');
  if (!COMMAND.test(cmd)) return null;
  const keys = new Map<string, KeyValue>();
  for (const field of fields) {
    const eq = field.indexOf('=');
    const key = eq < 0 ? field : field.slice(0, eq);
    const value: KeyValue = eq < 0 ? true : field.slice(eq + 1);
    if (!KEY.test(key)) return null;
    if (value === '') {
      if (!EMPTY_ALLOWED.has(`${cmd};${key}`)) return null;
    } else if (value !== true && !VALUE.test(value)) {
      return null;
    }
    // A key given twice takes its last value (RFC 3.1).
    keys.set(key, value);
  }
  return { cmd, keys, payload, body };
}

/** A decimal value in [min, max], or undefined. */
export function decimal(v: KeyValue | undefined, min: number, max: number): number | undefined {
  if (typeof v !== 'string' || !DECIMAL.test(v)) return undefined;
  const n = Number(v);
  return n >= min && n <= max ? n : undefined;
}

/** An edge of line feed content (RFC 8.2): counted from the start (0 the first) or the end (`-0` the last). */
export interface Edge {
  from: 'start' | 'end';
  n: number;
}

/** An edge's value: an Edge, null for an empty value (a free side), undefined when malformed. */
export function edge(v: KeyValue | undefined): Edge | null | undefined {
  if (v === '') return null;
  if (typeof v !== 'string') return undefined;
  const m = EDGE.exec(v);
  if (!m) return undefined;
  const n = Number(m[2]);
  if (n > 65535) return undefined;
  return { from: m[1] ? 'end' : 'start', n };
}

/** A key's value when it has one (not a flag). */
export function text(v: KeyValue | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function bodyOf(cmd: string, keys: ReadonlyArray<readonly [string, KeyValue]>, payload?: string | null): string {
  let body = cmd;
  for (const [key, value] of keys) body += value === true ? `;${key}` : `;${key}=${value}`;
  return payload == null ? body : `${body}:${payload}`;
}

/** An input-direction message, SOH 1338; … BEL. */
export function inputWire(cmd: string, keys: ReadonlyArray<readonly [string, KeyValue]>, payload?: string | null): string {
  return `\x011338;${bodyOf(cmd, keys, payload)}\x07`;
}

export function encodeInput(cmd: string, keys: ReadonlyArray<readonly [string, KeyValue]>, payload?: string | null): Uint8Array {
  return new TextEncoder().encode(inputWire(cmd, keys, payload));
}

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function encodeBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function encodeBase64Utf8(textValue: string): string {
  return encodeBase64(new TextEncoder().encode(textValue));
}

/** A payload past a limit of RFC 3.5. Logged by its name alone (src/log.ts errorKind), as any failure a program's data causes. */
class TooLargeError extends Error {
  override name = 'TooLargeError';
}

/** How much compressed input the inflater gets at a time: at most ~1032x this (deflate's best ratio)
 * comes out of one slice, so the cap is checked at least every ~16 MiB of output. */
const GUNZIP_SLICE = 16 * 1024;

/** Gunzip `bytes`, streaming, and reject once the output passes `limit` bytes: the limits of RFC 3.5
 * are on decompressed bytes, so a small gzip bomb must never be inflated whole (RFC 11). The input is
 * written in slices, one only when the inflater has room for it, because a transform may inflate a whole
 * input chunk before its reader sees anything; the output goes into one buffer, grown up to the cap.
 * Written and read by hand, not piped: WebKit kept every stream piped through a DecompressionStream and
 * read to its end, with its pipe's state and its source (reference/designs/webkit-iframe-leaks.md,
 * pattern 5: 8,897 pipes and 128 MB kept after 8,462 runs in a bare WKWebView; by hand, none). */
export async function gunzip(bytes: Uint8Array, limit: number, room?: (bytes: number) => void): Promise<Uint8Array> {
  const inflater = new DecompressionStream('gzip');
  const writer = inflater.writable.getWriter();
  const reader = inflater.readable.getReader();
  let stop = false;
  const feeding = (async () => {
    for (let at = 0; at < bytes.length && !stop; at += GUNZIP_SLICE) {
      await writer.ready;
      if (stop) return;
      // A failed write fails the reader too, which says why.
      writer.write(bytes.slice(at, at + GUNZIP_SLICE)).catch(() => {});
    }
    if (!stop) await writer.close();
  })().catch(() => {});
  try {
    return await inflate(reader, limit, bytes.length, room);
  } finally {
    stop = true;
    // Ended or failed: both sides let go (a failure to cancel or abort changes nothing).
    reader.cancel().catch(() => {});
    writer.abort().catch(() => {});
    await feeding;
  }
}

/** `room`: told of each output chunk's size before it is kept; it throws to abort the inflation. */
async function inflate(
  reader: ReadableStreamDefaultReader<Uint8Array>, limit: number, inputLength: number, room?: (bytes: number) => void,
): Promise<Uint8Array> {
  let out = new Uint8Array(Math.min(limit, Math.max(64 * 1024, inputLength * 4)));
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.length > limit) {
      throw new TooLargeError(`decompressed payload too large (over ${limit} bytes)`);
    }
    room?.(value.length);
    if (total + value.length > out.length) {
      const grown = new Uint8Array(Math.min(limit, Math.max(total + value.length, out.length * 2)));
      grown.set(out.subarray(0, total));
      out = grown;
    }
    out.set(value, total);
    total += value.length;
  }
  return out.subarray(0, total);
}
