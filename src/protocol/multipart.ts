import { ASSEMBLED_BYTES, BLOB_BYTES, BLOB_PART_TIMEOUT_MS, MAX_MESSAGE, PART_TIMEOUT_MS, TRANSFERS_PER_PANE, TRANSFERS_PER_SCOPE } from './limits';
import { inputWire, KeyValue, Message, OUTPUT_FRAME_BYTES } from './wire';

/** Fixed limits (RFC 3.5, 3.8) and the multipart timeout (RFC 3.6), from limits.ts. */
export const LIMITS = {
  part: MAX_MESSAGE,
  assembled: ASSEMBLED_BYTES,
  blob: BLOB_BYTES,
  timeoutMs: PART_TIMEOUT_MS,
} as const;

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
  deadline: number;
  /** When its last part came. */
  at: number;
  /** A blob's decoded bytes so far, kept room for in the blob budget. */
  reserved: number;
}

/** Room for blobs still arriving (RFC 3.8): the pane's blob cache. */
interface BlobRoom {
  reserve(bytes: number): boolean;
  unreserve(bytes: number): void;
}

/**
 * `refused`: a limit of RFC 3.8 turned it away (too many transfers at once, or
 * no room for a blob); `message` is its first part, whose keys say whom to tell.
 */
type AddResult =
  | { kind: 'complete'; message: Message }
  | { kind: 'pending' }
  | { kind: 'dropped'; reason: string }
  | { kind: 'refused'; message: Message };

export class MultipartAssembler {
  private readonly transfers = new Map<string, Transfer>();

  /**
   * `frameBytes`: the framing around each part's body in the direction assembled (the terminal: output).
   * `blobRoom`: where a blob's bytes are counted as they arrive; absent, they are not.
   */
  constructor(private readonly frameBytes = OUTPUT_FRAME_BYTES, private readonly blobRoom?: BlobRoom) {}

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
      if (transfer) this.forget(id);
      if (!more) return { kind: 'complete', message: msg };
      if (!wholeQuads(chunk)) return { kind: 'dropped', reason: 'a part before the last is not whole Base64 quads' };
      // Too many transfers at once, of the scope or of the pane: the new one is turned away (RFC 3.8).
      if (this.transfers.size >= TRANSFERS_PER_PANE || this.count(msg.keys.get('k')) >= TRANSFERS_PER_SCOPE) {
        return { kind: 'refused', message: msg };
      }
      const keys = new Map(msg.keys);
      keys.delete('p');
      const started: Transfer = { first: { ...msg, keys }, chunks: [chunk], length: chunk.length, deadline: now + timeout(msg.cmd), at: now, reserved: 0 };
      if (!this.reserve(started, chunk)) return { kind: 'refused', message: msg };
      this.transfers.set(id, started);
      return { kind: 'pending' };
    }
    if (!transfer) return { kind: 'dropped', reason: 'a continuation with no message to continue' };
    if (more && !wholeQuads(chunk)) {
      this.forget(id);
      return { kind: 'dropped', reason: 'a part before the last is not whole Base64 quads' };
    }
    transfer.chunks.push(chunk);
    transfer.length += chunk.length;
    const limit = transfer.first.cmd === 'bl' ? LIMITS.blob : LIMITS.assembled;
    if ((transfer.length * 3) / 4 > limit) {
      this.forget(id);
      return { kind: 'dropped', reason: 'assembled message too large' };
    }
    if (more) {
      // A blob's bytes take room in the blob budget as they arrive (RFC 3.8): none left, it is turned away.
      if (!this.reserve(transfer, chunk)) {
        this.forget(id);
        return { kind: 'refused', message: transfer.first };
      }
      transfer.deadline = now + timeout(transfer.first.cmd);
      transfer.at = now;
      return { kind: 'pending' };
    }
    this.forget(id);
    return { kind: 'complete', message: { ...transfer.first, payload: transfer.chunks.join('') } };
  }

  /**
   * The stream was held for `ms` from `since` (RFC 3.8): a transfer waiting for its next part since before
   * then gets that time back. One whose part came during the hold already has its deadline from then.
   */
  postpone(ms: number, since: number): void {
    for (const t of this.transfers.values()) if (t.at <= since) t.deadline += ms;
  }

  expire(now: number): void {
    for (const [id, t] of this.transfers) if (t.deadline <= now) this.forget(id);
  }

  nextDeadline(): number | undefined {
    let next: number | undefined;
    for (const t of this.transfers.values()) if (next === undefined || t.deadline < next) next = t.deadline;
    return next;
  }

  /** Forget every transfer of scope `k` (its blobs included). */
  dropScope(k: string): void {
    for (const [id, t] of this.transfers) if (t.first.keys.get('k') === k) this.forget(id);
  }

  clear(): void {
    for (const id of [...this.transfers.keys()]) this.forget(id);
  }

  private count(k: unknown): number {
    let n = 0;
    for (const t of this.transfers.values()) if (t.first.keys.get('k') === k) n++;
    return n;
  }

  /** A blob's part: room for its decoded bytes. Other commands need none. */
  private reserve(transfer: Transfer, chunk: string): boolean {
    if (transfer.first.cmd !== 'bl' || !this.blobRoom) return true;
    const bytes = Math.floor((chunk.length * 3) / 4);
    if (!this.blobRoom.reserve(bytes)) return false;
    transfer.reserved += bytes;
    return true;
  }

  private forget(id: string): void {
    const t = this.transfers.get(id);
    if (!t) return;
    this.transfers.delete(id);
    if (t.reserved) this.blobRoom?.unreserve(t.reserved);
  }
}

/** How long a transfer waits for its next part (RFC 3.6): a blob has no overall timeout, only a longer gap. */
function timeout(cmd: string): number {
  return cmd === 'bl' ? BLOB_PART_TIMEOUT_MS : LIMITS.timeoutMs;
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
  // Keys too long for one part, with no payload to split: it cannot be sent.
  if (!routing || !payload || (payload.length * 3) / 4 > LIMITS.assembled) return null;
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
