import { decodePayload } from './osc-protocol';

interface PendingTransfer {
  params: Record<string, string>;
  chunks: Map<number, string>;
  finalIndex: number | null;
  timer: ReturnType<typeof setTimeout>;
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
