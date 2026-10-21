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

const COMMAND = /^[a-z]{1,2}$/;
const TOKEN = /^[\x20-\x7e]+$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const DECIMAL = /^(0|[1-9][0-9]{0,15})$/;

export function parseBody(body: string): Message | null {
  const colon = body.indexOf(':');
  const head = colon < 0 ? body : body.slice(0, colon);
  const payload = colon < 0 ? null : body.slice(colon + 1);
  if (payload !== null && !BASE64.test(payload)) return null;
  const fields = head.split(';');
  if (!COMMAND.test(fields[0])) return null;
  const keys = new Map<string, KeyValue>();
  for (const field of fields.slice(1)) {
    const eq = field.indexOf('=');
    const key = eq < 0 ? field : field.slice(0, eq);
    const value: KeyValue = eq < 0 ? true : field.slice(eq + 1);
    if (!TOKEN.test(key)) return null;
    if (value !== true && (!TOKEN.test(value) || value.includes('='))) return null;
    keys.set(key, value);
  }
  return { cmd: fields[0], keys, payload, body };
}

/** A decimal value in [min, max], or undefined. */
export function decimal(v: KeyValue | undefined, min: number, max: number): number | undefined {
  if (typeof v !== 'string' || !DECIMAL.test(v)) return undefined;
  const n = Number(v);
  return n >= min && n <= max ? n : undefined;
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

export function encodeBase64Utf8(textValue: string): string {
  const bytes = new TextEncoder().encode(textValue);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Gunzip `bytes`, streaming, and reject once the output passes `limit` bytes: the limits of RFC 3.5
 * are on decompressed bytes, so a small gzip bomb must never be inflated whole (RFC 11). */
export async function gunzip(bytes: Uint8Array, limit: number): Promise<Uint8Array> {
  const reader = new Response(bytes as BodyInit).body!.pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      reader.cancel().catch(() => {});
      throw new Error(`decompressed payload too large (over ${limit} bytes)`);
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
