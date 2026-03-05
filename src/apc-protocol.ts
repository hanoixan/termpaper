/**
 * Termpaper APC protocol encoder/decoder.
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

export function parseApcParams(raw: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const pair of raw.split(',')) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx !== -1) {
      params[pair.slice(0, eqIdx)] = pair.slice(eqIdx + 1);
    }
  }
  return params;
}

export function parseApc(apcContent: string): {
  params: Record<string, string>;
  payload: string | null;
} {
  const body = apcContent.startsWith('T') ? apcContent.slice(1) : apcContent;

  const semiIdx = body.indexOf(';');
  if (semiIdx === -1) {
    return { params: parseApcParams(body), payload: null };
  }

  const params = parseApcParams(body.slice(0, semiIdx));
  const base64Payload = body.slice(semiIdx + 1);
  const compressed = params.z === '1';

  return {
    params,
    payload: decodePayloadSync(base64Payload, compressed),
  };
}

function decodePayloadSync(base64: string, compressed: boolean): string {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  if (compressed) {
    // For compressed payloads, return the raw base64 — caller should use decodePayload()
    // This sync path only handles uncompressed (the common case)
    throw new Error('Compressed payloads require async decodePayload()');
  }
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

export function encodeApc(
  params: Record<string, string>,
  payload?: string,
): string {
  const paramStr = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  if (payload) {
    const base64 = btoa(payload);
    return `${OSC_START}${paramStr};${base64}${OSC_END}`;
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
    const base64 = btoa(payload);
    line = `T${paramStr};${base64}\n`;
  } else {
    line = `T${paramStr}\n`;
  }
  return new TextEncoder().encode(line);
}
