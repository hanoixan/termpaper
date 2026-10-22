import { inputWire, KeyValue, Message } from './wire';

/** Fixed limits (RFC 3.5) and the multipart timeout (RFC 3.6). */
export const LIMITS = {
  part: 65536,
  assembled: 10 * 1024 * 1024,
  blob: 256 * 1024 * 1024,
  timeoutMs: 10_000,
} as const;

/** What frames a body (RFC 2.7, 3.5): header and terminator. Output: ESC ] 1338 ; ... BEL (a message
 * ended by ESC \ is one byte longer, and the output parser drops it at the limit). Input: SOH 1338; ... BEL. */
export const OUTPUT_FRAME_BYTES = '\x1b]1338;'.length + 1;
export const INPUT_FRAME_BYTES = '\x011338;'.length + 1;

const ROUTING: Record<string, readonly string[]> = {
  c: ['i'],
  cv: ['v'],
  x: ['i', 'v'],
  bl: ['v', 'n'],
};

interface Transfer {
  first: Message;
  chunks: string[];
  length: number;
  deadline: number | null;
}

export type AddResult =
  | { kind: 'complete'; message: Message }
  | { kind: 'pending' }
  | { kind: 'dropped'; reason: string };

export class MultipartAssembler {
  private transfers = new Map<string, Transfer>();

  /** `frameBytes`: the framing around each part's body in the direction assembled (the terminal: output). */
  constructor(private frameBytes = OUTPUT_FRAME_BYTES) {}

  /**
   * One part (RFC 3.6): `p` on every part but the last, `q` on every part but the first. A part
   * without `q` discards an incomplete message of the same command, `k` and routing keys; a part with
   * `q` and nothing to continue is ignored; every part but the last must be whole Base64 quads,
   * unpadded, or the message is dropped. The first part's keys are the message's.
   */
  add(msg: Message, now: number): AddResult {
    if (msg.body.length + this.frameBytes > LIMITS.part) return { kind: 'dropped', reason: 'message too large' };
    const routing = ROUTING[msg.cmd];
    if (!routing) return { kind: 'complete', message: msg };
    const id = transferId(msg, routing);
    const more = msg.keys.get('p') === true;
    const continued = msg.keys.get('q') === true;
    const chunk = msg.payload ?? '';
    const transfer = this.transfers.get(id);
    if (!continued) {
      // A first part, or a message in one part: whatever was incomplete is gone.
      if (transfer) this.transfers.delete(id);
      if (!more) return { kind: 'complete', message: msg };
      if (!wholeQuads(chunk)) return { kind: 'dropped', reason: 'a part before the last is not whole Base64 quads' };
      const keys = new Map(msg.keys);
      keys.delete('p');
      this.transfers.set(id, {
        first: { ...msg, keys },
        chunks: [chunk],
        length: chunk.length,
        deadline: msg.cmd === 'bl' ? null : now + LIMITS.timeoutMs,
      });
      return { kind: 'pending' };
    }
    if (!transfer) return { kind: 'dropped', reason: 'a continuation with no message to continue' };
    if (more && !wholeQuads(chunk)) {
      this.transfers.delete(id);
      return { kind: 'dropped', reason: 'a part before the last is not whole Base64 quads' };
    }
    transfer.chunks.push(chunk);
    transfer.length += chunk.length;
    const limit = transfer.first.cmd === 'bl' ? LIMITS.blob : LIMITS.assembled;
    if ((transfer.length * 3) / 4 > limit) {
      this.transfers.delete(id);
      return { kind: 'dropped', reason: 'assembled message too large' };
    }
    if (more) {
      if (transfer.deadline !== null) transfer.deadline = now + LIMITS.timeoutMs;
      return { kind: 'pending' };
    }
    this.transfers.delete(id);
    return { kind: 'complete', message: { ...transfer.first, payload: transfer.chunks.join('') } };
  }

  expire(now: number): void {
    for (const [id, t] of this.transfers) if (t.deadline !== null && t.deadline <= now) this.transfers.delete(id);
  }

  nextDeadline(): number | undefined {
    let next: number | undefined;
    for (const t of this.transfers.values()) if (t.deadline !== null && (next === undefined || t.deadline < next)) next = t.deadline;
    return next;
  }

  /** Forget every transfer of scope `k` (its blobs included). */
  dropScope(k: string): void {
    for (const [id, t] of this.transfers) if (t.first.keys.get('k') === k) this.transfers.delete(id);
  }

  clear(): void {
    this.transfers.clear();
  }
}

function transferId(msg: Message, routing: readonly string[]): string {
  const parts = [msg.cmd, String(msg.keys.get('k') ?? '')];
  for (const key of routing) parts.push(String(msg.keys.get(key) ?? ''));
  return parts.join('\u0000');
}

/** Base64 that splits nowhere inside a quad: a multiple of 4 characters, without padding. */
function wholeQuads(chunk: string): boolean {
  return chunk.length % 4 === 0 && !chunk.includes('=');
}

/**
 * An input-direction message as the parts of RFC 3.6, each a frame (SOH 1338; … BEL) of at most
 * LIMITS.part bytes: one part when it fits, else parts with `p` and `q`, later ones carrying only `k`
 * and the routing keys. Null when it cannot be sent: it has no routing keys or payload to split by, or
 * its payload decodes past the assembled limit.
 */
export function inputParts(
  cmd: string,
  keys: ReadonlyArray<readonly [string, KeyValue]>,
  payload: string | null,
): { keys: (readonly [string, KeyValue])[]; payload: string | null }[] | null {
  const whole = inputWire(cmd, keys, payload);
  if (whole.length <= LIMITS.part) return [{ keys: [...keys], payload }];
  const routing = ROUTING[cmd];
  if (!routing || payload === null || (payload.length * 3) / 4 > LIMITS.assembled) return null;
  const later = keys.filter(([key]) => key === 'k' || routing.includes(key));
  // Room for the longest head (the first part's keys or the later parts' with q), p, and the frame.
  const head = Math.max(inputWire(cmd, [...keys, ['p', true]], '').length, inputWire(cmd, [...later, ['q', true], ['p', true]], '').length);
  const budget = Math.floor((LIMITS.part - head) / 4) * 4;
  const parts: { keys: (readonly [string, KeyValue])[]; payload: string | null }[] = [];
  for (let at = 0; at < payload.length; at += budget) {
    const last = at + budget >= payload.length;
    const flags: [string, KeyValue][] = [...(at > 0 ? [['q', true] as [string, KeyValue]] : []), ...(last ? [] : [['p', true] as [string, KeyValue]])];
    parts.push({ keys: [...(at === 0 ? keys : later), ...flags], payload: payload.slice(at, at + budget) });
  }
  return parts;
}
