import { Message } from './wire';

/** Fixed limits (RFC 3.5) and the multipart timeout (RFC 3.6). */
export const LIMITS = {
  part: 65536,
  assembled: 10 * 1024 * 1024,
  blob: 256 * 1024 * 1024,
  timeoutMs: 10_000,
} as const;

/** Header ("ESC ] 1338 ;", 7 bytes) and terminator (1 byte) around a body. */
const FRAME_BYTES = 8;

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

  add(msg: Message, now: number): AddResult {
    if (msg.body.length + FRAME_BYTES > LIMITS.part) return { kind: 'dropped', reason: 'message too large' };
    const routing = ROUTING[msg.cmd];
    if (!routing) return { kind: 'complete', message: msg };
    const id = transferId(msg, routing);
    const partial = msg.keys.get('p') === true;
    const chunk = msg.payload ?? '';
    const transfer = this.transfers.get(id);
    if (!transfer) {
      if (!partial) return { kind: 'complete', message: msg };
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
    transfer.chunks.push(chunk);
    transfer.length += chunk.length;
    const limit = transfer.first.cmd === 'bl' ? LIMITS.blob : LIMITS.assembled;
    if ((transfer.length * 3) / 4 > limit) {
      this.transfers.delete(id);
      return { kind: 'dropped', reason: 'assembled message too large' };
    }
    if (partial) {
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
