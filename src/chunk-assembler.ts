import { decodePayload } from './osc-protocol';

interface PendingTransfer {
  params: Record<string, string>;
  chunks: Map<number, string>;
  finalIndex: number | null;
  timer: ReturnType<typeof setTimeout>;
}

// ---------------------------------------------------------------------------
// 1338 multipart assembler
// ---------------------------------------------------------------------------

interface PendingMultipart1338 {
  cmd: string;
  kvs: Record<string, string | true>;
  parts: string[];
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Assembler for 1338 multipart messages.
 *
 * Messages with the `p` (valueless) flag are non-final parts.
 * The final message (no `p` flag) triggers assembly.
 * Parts arrive in-order keyed by `cmd:channelId`.
 * The first part's kvs apply to the assembled message.
 */
export class MultipartAssembler1338 {
  private pending = new Map<string, PendingMultipart1338>();

  private readonly TIMEOUT_MS = 10_000;
  private readonly MAX_SIZE = 10 * 1024 * 1024; // 10 MB
  private readonly MAX_CONCURRENT = 16;

  constructor(
    private onComplete: (
      cmd: string,
      kvs: Record<string, string | true>,
      payload: string,
    ) => void,
    private onError: (key: string, message: string) => void,
  ) {}

  /**
   * Add a message part.  Returns true if this was a multipart message
   * (had `p` flag or was the final part of an in-progress assembly).
   */
  addPart(
    cmd: string,
    kvs: Record<string, string | true>,
    rawBase64: string,
  ): boolean {
    const channelId = typeof kvs.i === 'string' ? kvs.i : '_';
    const key = `${cmd}:${channelId}`;
    const isPartial = kvs.p === true;

    let transfer = this.pending.get(key);

    if (!transfer && !isPartial) {
      // Single complete message, not multipart
      return false;
    }

    if (!transfer) {
      if (this.pending.size >= this.MAX_CONCURRENT) {
        this.onError(key, 'Too many concurrent multipart transfers');
        return true;
      }

      // Clone kvs without the `p` flag
      const cleanKvs = { ...kvs };
      delete cleanKvs.p;

      transfer = {
        cmd,
        kvs: cleanKvs,
        parts: [],
        timer: setTimeout(() => this.timeout(key), this.TIMEOUT_MS),
      };
      this.pending.set(key, transfer);
    }

    transfer.parts.push(rawBase64);

    if (!isPartial) {
      // Final part — assemble
      this.finalize(key, transfer);
    }

    return true;
  }

  private finalize(key: string, transfer: PendingMultipart1338): void {
    clearTimeout(transfer.timer);
    this.pending.delete(key);

    const fullBase64 = transfer.parts.join('');

    if (fullBase64.length * 0.75 > this.MAX_SIZE) {
      this.onError(key, 'Message exceeds maximum size');
      return;
    }

    const compressed = transfer.kvs.z === true;
    if (compressed) {
      decodePayload(fullBase64, true)
        .then((payload) => {
          this.onComplete(transfer.cmd, transfer.kvs, payload);
        })
        .catch((err) => {
          this.onError(key, `Decompression failed: ${err.message}`);
        });
    } else {
      const bytes = Uint8Array.from(atob(fullBase64), (c) => c.charCodeAt(0));
      const payload = new TextDecoder().decode(bytes);
      this.onComplete(transfer.cmd, transfer.kvs, payload);
    }
  }

  private timeout(key: string): void {
    this.pending.delete(key);
    this.onError(key, 'Multipart transfer timed out');
  }

  dispose(): void {
    for (const [, transfer] of this.pending) {
      clearTimeout(transfer.timer);
    }
    this.pending.clear();
  }
}

export class ChunkAssembler {
  private pending = new Map<string, PendingTransfer>();

  private readonly TIMEOUT_MS = 10_000;
  private readonly MAX_SIZE = 10 * 1024 * 1024; // 10 MB
  private readonly MAX_CONCURRENT = 16;

  constructor(
    private onComplete: (
      params: Record<string, string>,
      payload: string,
    ) => void,
    private onError: (tid: string, message: string) => void,
  ) {}

  addChunk(params: Record<string, string>, base64Payload: string): boolean {
    const tid = params.tid;
    if (tid === undefined) return false;

    const ci = parseInt(params.ci ?? '0', 10);
    const more = params.m !== '0';

    let transfer = this.pending.get(tid);

    if (!transfer) {
      if (this.pending.size >= this.MAX_CONCURRENT) {
        this.onError(tid, 'Too many concurrent transfers');
        return true;
      }

      transfer = {
        params: ci === 0 ? { ...params } : {},
        chunks: new Map(),
        finalIndex: null,
        timer: setTimeout(() => this.timeout(tid), this.TIMEOUT_MS),
      };
      this.pending.set(tid, transfer);
    }

    if (ci === 0 && Object.keys(transfer.params).length === 0) {
      transfer.params = { ...params };
    }

    // Ignore duplicate ci values
    if (transfer.chunks.has(ci)) {
      return true;
    }

    transfer.chunks.set(ci, base64Payload);

    if (!more) {
      transfer.finalIndex = ci;
    }

    if (transfer.finalIndex !== null) {
      let complete = true;
      for (let i = 0; i <= transfer.finalIndex; i++) {
        if (!transfer.chunks.has(i)) {
          complete = false;
          break;
        }
      }

      if (complete) {
        this.finalize(tid, transfer);
      }
    }

    return true;
  }

  private finalize(tid: string, transfer: PendingTransfer): void {
    clearTimeout(transfer.timer);
    this.pending.delete(tid);

    const parts: string[] = [];
    for (let i = 0; i <= transfer.finalIndex!; i++) {
      parts.push(transfer.chunks.get(i)!);
    }
    const fullBase64 = parts.join('');

    if (fullBase64.length * 0.75 > this.MAX_SIZE) {
      this.onError(tid, 'Message exceeds maximum size');
      return;
    }

    const compressed = transfer.params.z === '1';
    if (compressed) {
      decodePayload(fullBase64, true)
        .then((payload) => {
          this.onComplete(transfer.params, payload);
        })
        .catch((err) => {
          this.onError(tid, `Decompression failed: ${err.message}`);
        });
    } else {
      const bytes = Uint8Array.from(atob(fullBase64), (c) => c.charCodeAt(0));
      const payload = new TextDecoder().decode(bytes);
      this.onComplete(transfer.params, payload);
    }
  }

  private timeout(tid: string): void {
    this.pending.delete(tid);
    this.onError(tid, 'Transfer timed out');
  }

  dispose(): void {
    for (const [, transfer] of this.pending) {
      clearTimeout(transfer.timer);
    }
    this.pending.clear();
  }
}
