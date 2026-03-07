/**
 * Termpaper OSC protocol encoder/decoder.
 *
 * Two wire formats are supported:
 *
 * Legacy (7770 + TCP):
 *   ESC ] 7770 ; T <params> ; <base64> BEL
 *
 * New (1338, no TCP):
 *   Output: ESC ] 1338 ; <cmd> <;k=v>* [:<base64>] BEL
 *   Input:  SOH 1338 ; <cmd> <;k=v>* [:<base64>] BEL
 */

// OSC 7770 delimiters (output direction: child → terminal)
const OSC_START = '\x1b]7770;T';
const OSC_END = '\x07'; // BEL

// OSC 1338 delimiters
export const OSC_1338_START = '\x1b]1338;';
export const SOH_1338_START = '\x011338;';
const BEL = '\x07';

export function parseOscParams(raw: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const pair of raw.split(',')) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx !== -1) {
      params[pair.slice(0, eqIdx)] = pair.slice(eqIdx + 1);
    }
  }
  return params;
}

/**
 * Parse a complete OSC message into params and decoded payload.
 *
 * **Limitation:** Throws on compressed payloads (`z=1`). Callers must detect
 * `params.z === '1'` beforehand and use the async `decodePayload()` path instead.
 */
export function parseOsc(oscContent: string): {
  params: Record<string, string>;
  payload: string | null;
} {
  const body = oscContent.startsWith('T') ? oscContent.slice(1) : oscContent;

  const semiIdx = body.indexOf(';');
  if (semiIdx === -1) {
    return { params: parseOscParams(body), payload: null };
  }

  const params = parseOscParams(body.slice(0, semiIdx));
  const base64Payload = body.slice(semiIdx + 1);

  if (params.z === '1') {
    throw new Error('Compressed payloads require async decodePayload()');
  }

  return {
    params,
    payload: decodePayloadSync(base64Payload),
  };
}

/** Synchronously decode an uncompressed base64 payload to a string. */
export function decodePayloadSync(base64: string): string {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export async function decodePayload(
  base64: string,
  compressed: boolean,
): Promise<string> {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  if (!compressed) {
    return new TextDecoder().decode(bytes);
  }

  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  writer.write(bytes);
  writer.close();

  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }

  const totalLength = chunks.reduce((sum, c) => sum + c.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }

  return new TextDecoder().decode(result);
}

export function encodePayload(data: string): string {
  return btoa(data);
}

export function encodeOsc(
  params: Record<string, string>,
  payload?: string,
): string {
  const paramStr = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  if (payload) {
    return `${OSC_START}${paramStr};${encodePayload(payload)}${OSC_END}`;
  }
  return `${OSC_START}${paramStr}${OSC_END}`;
}

/**
 * Encode a message for the input direction (terminal → child process).
 * Sent over TCP side-channel, newline-delimited.
 * Wire format: T <params> ; <base64> LF
 */
export function encodeInputMessage(
  params: Record<string, string>,
  payload?: string,
): Uint8Array {
  const paramStr = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  let line: string;
  if (payload) {
    line = `T${paramStr};${encodePayload(payload)}\n`;
  } else {
    line = `T${paramStr}\n`;
  }
  return new TextEncoder().encode(line);
}

// ---------------------------------------------------------------------------
// OSC 1338 protocol functions
// ---------------------------------------------------------------------------

/**
 * Parse a 1338 message body (the content between the header and ST).
 *
 * Format: <cmd>[;k=v | ;flag]* [:base64payload]
 *
 * Returns the command letter(s), key-value pairs (valueless flags map to `true`),
 * and the decoded payload (or null).
 */
export function parse1338Body(body: string): {
  cmd: string;
  kvs: Record<string, string | true>;
  payload: string | null;
} {
  // Split payload first (colon separator)
  const colonIdx = body.indexOf(':');
  const headerPart = colonIdx !== -1 ? body.slice(0, colonIdx) : body;
  const rawPayload = colonIdx !== -1 ? body.slice(colonIdx + 1) : null;

  // First token is the command, rest are ;key=value or ;flag
  const parts = headerPart.split(';');
  const cmd = parts[0];
  const kvs: Record<string, string | true> = {};

  for (let j = 1; j < parts.length; j++) {
    const part = parts[j];
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    if (eqIdx !== -1) {
      kvs[part.slice(0, eqIdx)] = part.slice(eqIdx + 1);
    } else {
      kvs[part] = true; // valueless flag
    }
  }

  let payload: string | null = null;
  if (rawPayload !== null) {
    payload = decodePayloadSync(rawPayload);
  }

  return { cmd, kvs, payload };
}

/**
 * Parse a 1338 body but return the raw base64 payload without decoding.
 * Useful for multipart assembly where we need to concatenate base64 chunks.
 */
export function parse1338BodyRaw(body: string): {
  cmd: string;
  kvs: Record<string, string | true>;
  rawPayload: string | null;
} {
  const colonIdx = body.indexOf(':');
  const headerPart = colonIdx !== -1 ? body.slice(0, colonIdx) : body;
  const rawPayload = colonIdx !== -1 ? body.slice(colonIdx + 1) : null;

  const parts = headerPart.split(';');
  const cmd = parts[0];
  const kvs: Record<string, string | true> = {};

  for (let j = 1; j < parts.length; j++) {
    const part = parts[j];
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    if (eqIdx !== -1) {
      kvs[part.slice(0, eqIdx)] = part.slice(eqIdx + 1);
    } else {
      kvs[part] = true;
    }
  }

  return { cmd, kvs, rawPayload };
}

/**
 * Encode a 1338 message for the output direction (OSC-framed, stdout).
 */
export function encode1338Output(
  cmd: string,
  kvs: Record<string, string | true>,
  payload?: string,
): string {
  let msg = `${OSC_1338_START}${cmd}`;
  for (const [k, v] of Object.entries(kvs)) {
    msg += v === true ? `;${k}` : `;${k}=${v}`;
  }
  if (payload !== undefined) {
    msg += `:${encodePayload(payload)}`;
  }
  return msg + BEL;
}

/**
 * Encode a 1338 message for the input direction (SOH-framed, PTY stdin).
 */
export function encode1338Input(
  cmd: string,
  kvs: Record<string, string | true>,
  payload?: string,
): Uint8Array {
  let msg = `${SOH_1338_START}${cmd}`;
  for (const [k, v] of Object.entries(kvs)) {
    msg += v === true ? `;${k}` : `;${k}=${v}`;
  }
  if (payload !== undefined) {
    msg += `:${encodePayload(payload)}`;
  }
  msg += BEL;
  return new TextEncoder().encode(msg);
}
