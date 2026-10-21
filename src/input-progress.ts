/**
 * A pane's input. What the pane sends goes to Rust one write at a time (so
 * it stays in order), in chunks of at most SEND_CHUNK bytes cut where they
 * split no character and no escape sequence, and no further ahead of the
 * child than RUST_BACKLOG: a big paste waits here, not in Rust. Rust queues
 * each write and its own thread writes it to the shell, so nothing holds up
 * the window or other panes.
 *
 * While a paste (PASTE_BYTES or more, or bracketed) is draining:
 * - Esc drops the rest of it, and goes no further;
 * - a lone Ctrl+C drops the rest, then goes;
 * - after PROGRESS_AFTER_MS, a strip over the pane's bottom shows how far it
 *   has got (and says so if a write failed).
 * A dropped bracketed paste is ended (ESC[201~), so the shell leaves paste
 * mode. What cannot be recalled still reaches the shell: the 16 KiB piece
 * Rust is writing, and what the console host (ConPTY's pipe and input
 * buffer) has already taken.
 */
import { invoke } from '@tauri-apps/api/core';

/** How long a paste may take to drain before the pane shows its progress. */
export const PROGRESS_AFTER_MS = 1000;
/** How often the progress is read while it shows. */
export const PROGRESS_POLL_MS = 200;
/** The most one write sends. */
export const SEND_CHUNK = 1 << 20;
/** The most input waiting in Rust before the pane holds the rest back. */
export const RUST_BACKLOG = 4 << 20;
/** How often the pane looks again while holding input back. */
export const BACKLOG_POLL_MS = 50;
/** Input this big (or a bracketed paste) is a paste: Esc and Ctrl+C can drop its rest. */
export const PASTE_BYTES = 1024;
/** How long a write's failure shows in the strip. */
export const ERROR_SHOWS_MS = 5000;

const PASTE_START = '\x1b[200~';
export const PASTE_END = '\x1b[201~';
const ESC = 0x1b;

/** How far a session's input has got, in bytes since it started (Rust `input::Progress`). */
export interface Progress {
  accepted: number;
  done: number;
}

/** Queue `data` for a session's child: the raw bytes, the session in a header. */
export function sendInput(sessionId: string, data: Uint8Array): Promise<Progress> {
  return invoke<Progress>('write_to_pty', data, { headers: { 'session-id': sessionId } });
}

export interface InputBackend {
  write(data: Uint8Array): Promise<Progress>;
  progress(): Promise<Progress>;
  /** Drop what is not yet written; how many bytes were. */
  cancel(): Promise<number>;
}

/** The Rust side of a session's input. */
export function sessionInput(sessionId: string): InputBackend {
  return {
    write: (data) => sendInput(sessionId, data),
    progress: () => invoke<Progress>('pty_input_progress', { sessionId }),
    cancel: () => invoke<number>('cancel_pty_input', { sessionId }),
  };
}

/** `n` bytes, for the strip. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** UTF-8 length of `s`, without encoding it. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/**
 * Whether the escape sequence starting at `from` (an ESC) has ended before
 * `to`: CSI at its final byte, OSC, DCS, APC and PM at BEL or ST, any other
 * at its second byte.
 */
export function escapeEnded(at: (i: number) => number, from: number, to: number): boolean {
  if (from + 1 >= to) return false;
  const kind = at(from + 1);
  if (kind === 0x5b) {
    // CSI: parameters and intermediates, then a final byte.
    for (let i = from + 2; i < to; i++) {
      const c = at(i);
      if (c >= 0x40 && c <= 0x7e) return true;
      if (c < 0x20 || c > 0x3f) return true; // not a CSI after all
    }
    return false;
  }
  if (kind === 0x5d || kind === 0x50 || kind === 0x5f || kind === 0x5e) {
    for (let i = from + 2; i < to; i++) {
      const c = at(i);
      if (c === 0x07) return true;
      if (c === ESC && i + 1 < to && at(i + 1) === 0x5c) return true;
    }
    return false;
  }
  return true;
}

/** How far back from a cut an escape sequence is looked for. */
const ESCAPE_LOOKBACK = 64;

/**
 * A cut of `len` items, at most `max`, moved back so it splits no escape
 * sequence (one started in the last ESCAPE_LOOKBACK items and not ended) and
 * no character (`inside(i)`: item i continues the one before). Never 0 unless `len` is.
 */
export function safeCut(at: (i: number) => number, len: number, max: number, inside: (i: number) => boolean): number {
  if (len <= max) return len;
  let cut = max;
  while (cut > 1 && inside(cut)) cut--;
  for (let i = cut - 1; i >= Math.max(0, cut - ESCAPE_LOOKBACK); i--) {
    if (at(i) === ESC) {
      if (!escapeEnded(at, i, cut) && i > 0) cut = i;
      break;
    }
  }
  return cut;
}

const encoder = new TextEncoder();

/** A paste, by its place in the pane's input (bytes since the pane began). */
interface Paste {
  start: number;
  end: number;
  bracketed: boolean;
}

/** The input of one pane. */
export class PaneInput {
  /** Waiting to go to Rust; strings are encoded as they go. */
  private queue: (string | Uint8Array)[] = [];
  /** Bytes given to `send`, all told. */
  private enqueued = 0;
  /** Of those, sent to Rust or dropped here. */
  private sent = 0;
  /** Rust's count of accepted bytes less ours of sent ones (they differ for a session adopted mid-way, and by what was dropped here). */
  private base: number | null = null;
  private progress: Progress = { accepted: 0, done: 0 };
  private pumping = false;
  /** A cancel under way: nothing is sent until it has settled. */
  private gate: Promise<void> | null = null;
  /** Pastes not known to be done. */
  private pastes: Paste[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private strip: HTMLElement | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(private container: HTMLElement, private backend: InputBackend) {}

  /** The strip shows. */
  get visible(): boolean {
    return this.strip !== null;
  }

  /** What Rust has written (or dropped), in our count. */
  private done(): number {
    return this.base === null ? 0 : this.progress.done - this.base;
  }

  /** A paste may still be draining (not yet known to be done). */
  pasteDraining(): boolean {
    const done = this.done();
    this.pastes = this.pastes.filter((p) => p.end > done);
    return this.pastes.length > 0;
  }

  /** Send `data` to the shell, after everything sent before. */
  send(data: string | Uint8Array): void {
    if (this.disposed) return;
    if (data === '\x03' && this.pasteDraining()) {
      this.dropRest('\x03');
      return;
    }
    const length = typeof data === 'string' ? utf8Length(data) : data.length;
    const bracketed = typeof data === 'string' && data.startsWith(PASTE_START);
    if (length >= PASTE_BYTES || bracketed) {
      this.pastes.push({ start: this.enqueued, end: this.enqueued + length, bracketed });
      if (this.timer === null && !this.visible) this.timer = setTimeout(() => void this.check(), PROGRESS_AFTER_MS);
    }
    this.queue.push(data);
    this.enqueued += length;
    void this.pump();
  }

  /** Up to SEND_CHUNK bytes off the queue, cut where it splits nothing. */
  private take(): Uint8Array {
    const parts: Uint8Array[] = [];
    let size = 0;
    while (this.queue.length > 0) {
      const item = this.queue[0];
      const room = SEND_CHUNK - size;
      // Too little room left for a whole character: the rest goes next time.
      if (size > 0 && room < 4) break;
      let part: Uint8Array;
      if (typeof item === 'string') {
        // At most 3 bytes a UTF-16 unit: `room / 3` units fit.
        const units = Math.max(1, Math.floor(room / 3));
        if (item.length <= units) {
          part = encoder.encode(item);
          this.queue.shift();
        } else {
          const cut = safeCut((i) => item.charCodeAt(i), item.length, units, (i) => {
            const c = item.charCodeAt(i);
            return c >= 0xdc00 && c <= 0xdfff;
          });
          parts.push(encoder.encode(item.slice(0, cut)));
          this.queue[0] = item.slice(cut);
          break; // full: the rest goes next time, from where it was cut
        }
      } else if (item.length <= room) {
        part = item;
        this.queue.shift();
      } else {
        const cut = safeCut((i) => item[i], item.length, room, (i) => (item[i] & 0xc0) === 0x80);
        parts.push(item.subarray(0, cut));
        this.queue[0] = item.subarray(cut);
        break; // full: the rest goes next time, from where it was cut
      }
      parts.push(part);
      size += part.length;
    }
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.disposed && (this.queue.length > 0 || this.gate)) {
        if (this.gate) {
          await this.gate;
          continue;
        }
        if (this.base !== null && this.progress.accepted - this.progress.done > RUST_BACKLOG) {
          await new Promise((r) => setTimeout(r, BACKLOG_POLL_MS));
          await this.refresh();
          continue;
        }
        const chunk = this.take();
        this.sent += chunk.length;
        const sentThrough = this.sent;
        try {
          const p = await this.backend.write(chunk);
          this.progress = p;
          this.base = p.accepted - sentThrough;
        } catch (e) {
          this.failed(e);
          this.queue = [];
          this.sent = this.enqueued;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async refresh(): Promise<boolean> {
    try {
      this.progress = await this.backend.progress();
      return true;
    } catch {
      return false; // the session has gone
    }
  }

  /**
   * Drops what is not yet written (here and in Rust), ends a bracketed paste
   * that was cut, then sends `then` (the Ctrl+C that asked for it). Input sent
   * meanwhile goes after.
   */
  private dropRest(then?: string): void {
    const sentBefore = this.sent;
    this.queue = [];
    this.sent = this.enqueued;
    const pastes = this.pastes;
    this.pastes = [];
    this.finish();
    if (then !== undefined) {
      this.queue.push(then);
      this.enqueued += utf8Length(then);
    }
    const gate = (async () => {
      let dropped = 0;
      try {
        dropped = await this.backend.cancel();
      } catch (e) {
        console.warn('[INPUT] cancel failed:', e);
      }
      const written = sentBefore - dropped;
      if (pastes.some((p) => p.bracketed && p.start < written && p.end > written)) {
        // Ahead of what was sent meanwhile (the Ctrl+C, keys typed since).
        this.queue.unshift(PASTE_END);
        this.enqueued += PASTE_END.length;
      }
    })();
    this.gate = gate;
    void gate.finally(() => {
      if (this.gate === gate) this.gate = null;
    });
    void this.pump();
  }

  /** Esc while the strip shows: drop the rest of the paste. */
  cancel(): void {
    this.dropRest();
  }

  /**
   * For the pane's keydown, in capture: true if it was Esc for a paste that
   * may be draining (then nothing else gets it). Once the paste turns out to
   * be done, the Esc goes to the shell as usual.
   */
  handleKey(e: KeyboardEvent): boolean {
    if (e.type !== 'keydown' || e.key !== 'Escape' || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return false;
    if (!this.pasteDraining()) return false;
    e.preventDefault();
    e.stopPropagation();
    if (this.visible || this.queue.length > 0) {
      this.dropRest();
      return true;
    }
    void this.refresh().then(() => {
      if (this.pasteDraining()) this.dropRest();
      else this.send('\x1b');
    });
    return true;
  }

  private async check(): Promise<void> {
    this.timer = null;
    if (!(await this.refresh())) {
      this.finish();
      return;
    }
    if (this.disposed) return;
    if (!this.pasteDraining()) {
      this.finish();
      return;
    }
    const start = this.pastes[0].start;
    const done = Math.max(0, this.done() - start);
    const total = Math.max(done, this.enqueued - start);
    this.show(`Sending input: ${formatBytes(done)} of ${formatBytes(total)}. Esc stops the rest.`, false);
    this.timer = setTimeout(() => void this.check(), PROGRESS_POLL_MS);
  }

  private show(text: string, error: boolean): void {
    if (!this.strip) {
      this.strip = document.createElement('div');
      this.strip.className = 'input-progress';
      this.container.appendChild(this.strip);
    }
    this.strip.classList.toggle('input-progress-error', error);
    this.strip.textContent = text;
  }

  /** A write failed: what was waiting is dropped, and the strip says why. */
  private failed(e: unknown): void {
    console.warn('[INPUT] write failed:', e);
    if (this.disposed) return;
    this.pastes = [];
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.show(`Input not sent: ${e instanceof Error ? e.message : String(e)}`, true);
    if (this.errorTimer !== null) clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => this.finish(), ERROR_SHOWS_MS);
  }

  private finish(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.errorTimer !== null) clearTimeout(this.errorTimer);
    this.timer = null;
    this.errorTimer = null;
    this.strip?.remove();
    this.strip = null;
  }

  dispose(): void {
    this.finish();
    this.queue = [];
    this.disposed = true;
  }
}
