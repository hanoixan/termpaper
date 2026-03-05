/**
 * Termpaper OSC protocol encoder/decoder.
 *
 * Wire format uses OSC 7770 for transport (ConPTY-safe):
 *   ESC ] 7770 ; T <params> ; <base64> BEL
 *
 * The "T" prefix and params/payload format are unchanged from the original
 * APC-based protocol. Only the escape sequence delimiters differ.
 */

// OSC 7770 delimiters (output direction: child → terminal)
const OSC_START = '\x1b]7770;T';
const OSC_END = '\x07'; // BEL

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
