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
 *
 * `holdUntil` holds what is sent until a promise settles: on Windows a pane
 * holds its input while a resize is on its way to ConPTY (see split-view).
 */
import { invoke } from './invoke';
import { setText } from './set-text';
import { nth } from './bounds';
import { log, warnWith } from './log';
import { isCtrlC } from './keys/pane-keys';

/**
 * How long a paste may take to drain before the pane shows its progress.
 * @internal Exported for its tests.
 */
export const PROGRESS_AFTER_MS = 1000;
/**
 * How often the progress is read while it shows.
 * @internal Exported for its tests.
 */
export const PROGRESS_POLL_MS = 200;
/**
 * The most one write sends.
 * @internal Exported for its tests.
 */
export const SEND_CHUNK = 1 << 20;
/**
 * The most input waiting in Rust before the pane holds the rest back.
 * @internal Exported for its tests.
 */
export const RUST_BACKLOG = 4 << 20;
/** How often the pane looks again while holding input back. */
const BACKLOG_POLL_MS = 50;
/**
 * Input this big (or a bracketed paste) is a paste: Esc and Ctrl+C can drop its rest.
 * @internal Exported for its tests.
 */
export const PASTE_BYTES = 1024;
/** How long a write's failure shows in the strip. */
const ERROR_SHOWS_MS = 5000;

const PASTE_START = '\x1b[200~';
/** @internal Exported for its tests. */
export const PASTE_END = '\x1b[201~';
const ESC = 0x1b;

/** How far a session's input has got, in bytes since it started (Rust `input::Progress`). */
export interface Progress {
  accepted: number;
  done: number;
}

/**
 * Queue `data` for a session's child: the raw bytes, the session in a header.
 * @internal Exported for its tests.
 */
export function sendInput(sessionId: string, data: Uint8Array): Promise<Progress> {
  return invoke<Progress>('write_to_pty', data, { headers: { 'session-id': sessionId } });
}

interface InputBackend {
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
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * UTF-8 length of `s`, without encoding it.
 * @internal Exported for its tests.
 */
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
function escapeEnded(at: (i: number) => number, from: number, to: number): boolean {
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
 * @internal Exported for its tests.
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

/** The strip over a pane's bottom: how far its paste has got, or why input was not sent. */
export class InputStrip {
  private el: HTMLElement | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private container: HTMLElement) {}

  get visible(): boolean {
    return this.el !== null;
  }

  /** How far a paste has got. */
  progress(done: number, total: number): void {
    this.show(`Sending input: ${formatBytes(done)} of ${formatBytes(total)}. Esc stops the rest.`, false);
  }

  /** Input was not sent: says why for ERROR_SHOWS_MS. */
  error(e: unknown): void {
    this.notice(`Input not sent: ${e instanceof Error ? e.message : String(e)}`);
  }

  /** `text` (something that did not happen, such as a paste), for ERROR_SHOWS_MS. */
  notice(text: string): void {
    this.show(text, true);
    this.errorTimer = setTimeout(() => this.hide(), ERROR_SHOWS_MS);
  }

  private show(text: string, error: boolean): void {
    if (this.errorTimer !== null) clearTimeout(this.errorTimer);
    this.errorTimer = null;
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.className = 'input-progress';
      this.container.appendChild(this.el);
    }
    this.el.classList.toggle('input-progress-error', error);
    setText(this.el, text);
  }

  hide(): void {
    if (this.errorTimer !== null) clearTimeout(this.errorTimer);
    this.errorTimer = null;
    this.el?.remove();
    this.el = null;
  }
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
  /** The write in flight, if any. */
  private inflight: Promise<unknown> | null = null;
  /** A cancel, or an Esc's check, under way: nothing is sent until it has settled. */
  private gate: Promise<void> | null = null;
  /** What `holdUntil` waits on: nothing is sent until it has settled (cancels still run meanwhile). */
  private hold: Promise<void> | null = null;
  /** When the holds under way end at the latest (Date.now() time). */
  private holdEnds = 0;
  /** Pastes not known to be done. */
  private pastes: Paste[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private strip: InputStrip;
  private disposed = false;
  /**
   * The bytes of an Esc this sends itself (after a paste that turned out done), as the pane's keyboard mode types
   * the key (keys/pane-keys.ts): under win32-input-mode a bare ESC starts ConPTY's next sequence and is lost.
   */
  escapeKey: () => string = () => '\x1b';

  /** `alive()`: the session's process still runs (input for an exited one goes nowhere). */
  constructor(container: HTMLElement, private backend: InputBackend, private alive: () => boolean = () => true) {
    this.strip = new InputStrip(container);
  }

  /** The strip shows. */
  get visible(): boolean {
    return this.strip.visible;
  }

  /** `text` in the strip for a while, as a write's failure is (a paste that could not be made). */
  notice(text: string): void {
    if (!this.disposed) this.strip.notice(text);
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
    if (this.disposed || !this.alive()) return;
    // Ctrl+C, as whichever keyboard mode the program asked for typed it (keys/pane-keys.ts).
    if (typeof data === 'string' && isCtrlC(data) && this.pasteDraining()) {
      this.dropRest();
      this.enqueue(data);
      return;
    }
    const length = typeof data === 'string' ? utf8Length(data) : data.length;
    const bracketed = typeof data === 'string' && data.startsWith(PASTE_START);
    if (length >= PASTE_BYTES || bracketed) {
      this.pastes.push({ start: this.enqueued, end: this.enqueued + length, bracketed });
      if (this.timer === null && !this.visible) this.timer = setTimeout(() => this.checkLater(), PROGRESS_AFTER_MS);
    }
    this.enqueue(data);
  }

  private enqueue(data: string | Uint8Array): void {
    this.queue.push(data);
    this.enqueued += typeof data === 'string' ? utf8Length(data) : data.length;
    this.pumpLater();
  }

  /** Puts `text` ahead of everything waiting (sent meanwhile, behind a gate). */
  private sendFirst(text: string): void {
    const n = utf8Length(text);
    for (const p of this.pastes) {
      if (p.start >= this.sent) {
        p.start += n;
        p.end += n;
      }
    }
    this.queue.unshift(text);
    this.enqueued += n;
  }

  /** Up to SEND_CHUNK bytes off the queue, cut where it splits nothing. */
  private take(): Uint8Array {
    const parts: Uint8Array[] = [];
    let size = 0;
    while (this.queue.length > 0) {
      const item = this.queue[0];
      if (item === undefined) break;
      const room = SEND_CHUNK - size;
      // Too little room left for a whole character: the rest goes next time.
      if (size > 0 && room < 4) break;
      if (typeof item === 'string') {
        // At most 3 bytes a UTF-16 unit: `room / 3` units fit.
        const units = Math.max(1, Math.floor(room / 3));
        if (item.length <= units) {
          const part = encoder.encode(item);
          parts.push(part);
          size += part.length;
          this.queue.shift();
          continue;
        }
        const cut = safeCut((i) => item.charCodeAt(i), item.length, units, (i) => {
          const c = item.charCodeAt(i);
          return c >= 0xdc00 && c <= 0xdfff;
        });
        parts.push(encoder.encode(item.slice(0, cut)));
        this.queue[0] = item.slice(cut);
        break; // full: the rest goes next time, from where it was cut
      }
      if (item.length <= room) {
        parts.push(item);
        size += item.length;
        this.queue.shift();
        continue;
      }
      const cut = safeCut((i) => nth(item, i), item.length, room, (i) => (nth(item, i) & 0xc0) === 0x80);
      parts.push(item.subarray(0, cut));
      this.queue[0] = item.subarray(cut);
      break; // full: the rest goes next time, from where it was cut
    }
    if (parts.length === 1) return nth(parts, 0);
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  /** Sends what is waiting, in the background: a failure the pump did not handle is logged. */
  private pumpLater(): void {
    this.pump().catch(warnWith('input', 'sending input failed:'));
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
        if (this.hold) {
          await this.hold;
          continue;
        }
        if (this.base !== null && this.progress.accepted - this.progress.done > RUST_BACKLOG) {
          await new Promise((r) => setTimeout(r, BACKLOG_POLL_MS));
          if (!(await this.refresh())) this.failed('the session has ended');
          continue;
        }
        const chunk = this.take();
        this.sent += chunk.length;
        const sentThrough = this.sent;
        const write = this.backend.write(chunk);
        this.inflight = write;
        try {
          const p = await write;
          this.progress = p;
          this.base = p.accepted - sentThrough;
        } catch (e) {
          this.failed(e);
        } finally {
          if (this.inflight === write) this.inflight = null;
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
   * Sends nothing more until `until` has settled (either way), and until every
   * earlier hold has; but for no more than `atMostMs` from the first of holds
   * that follow one another. Once that limit ends a hold, the next call starts
   * a new one: holds re-armed without pause (a pane resized all through a
   * long drag) let input through every `atMostMs`. What is sent meanwhile
   * waits, in order.
   */
  holdUntil(until: Promise<unknown>, atMostMs = Infinity): void {
    const now = Date.now();
    if (this.hold === null) this.holdEnds = now + atMostMs;
    const left = this.holdEnds - now;
    const limit = Number.isFinite(left) ? new Promise<void>((r) => setTimeout(r, Math.max(0, left))) : null;
    const settled = until.then(() => {}, () => {});
    const hold: Promise<void> = Promise.all([this.hold, limit ? Promise.race([settled, limit]) : settled]).then(() => {
      if (this.hold === hold) this.hold = null;
    });
    this.hold = hold;
  }

  /** Holds sending until `step` has run, after the write in flight. */
  private behindGate(step: () => Promise<void>): void {
    const inflight = this.inflight;
    const gate = (async () => {
      // A failed write is the pump's to report (failed()): the step only waits for it.
      await inflight?.catch(() => {});
      await step();
    })();
    this.gate = gate;
    // A step that fails is the pump's to report (it waits on the gate).
    const open = () => {
      if (this.gate === gate) this.gate = null;
    };
    gate.then(open, open);
    this.pumpLater();
  }

  /**
   * Cancels what Rust has not written; `sentBefore`: what had gone to Rust.
   * A bracketed paste among `pastes` that this cut is ended (ESC[201~),
   * ahead of what was sent meanwhile.
   */
  private async cancelInRust(sentBefore: number, pastes: Paste[]): Promise<void> {
    let dropped = 0;
    try {
      dropped = await this.backend.cancel();
    } catch (e) {
      log.warn('input', 'cancel failed:', e);
    }
    const written = sentBefore - dropped;
    if (pastes.some((p) => p.bracketed && p.start < written && p.end > written)) this.sendFirst(PASTE_END);
  }

  /**
   * Drops what is not yet written, here and (once the write in flight has
   * landed) in Rust. Input sent meanwhile goes after.
   */
  private dropRest(): void {
    const sentBefore = this.sent;
    this.queue = [];
    this.sent = this.enqueued;
    const pastes = this.pastes;
    this.pastes = [];
    this.finish();
    this.behindGate(() => this.cancelInRust(sentBefore, pastes));
  }

  /**
   * For the pane's keydown, in capture: true if it was Esc for a paste that
   * may be draining (then nothing else gets it). If the paste turns out to be
   * done, the Esc goes to the shell ahead of keys typed after it.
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
    // Keys typed while Rust is asked wait behind the gate, after the Esc's outcome.
    this.behindGate(async () => {
      await this.refresh();
      if (this.pasteDraining()) {
        const pastes = this.pastes;
        this.pastes = [];
        this.finish();
        await this.cancelInRust(this.sent, pastes);
      } else {
        this.sendFirst(this.escapeKey());
      }
    });
    return true;
  }

  private checkLater(): void {
    this.check().catch(warnWith('input', 'checking input progress failed:'));
  }

  private async check(): Promise<void> {
    this.timer = null;
    if (!(await this.refresh())) {
      this.finish();
      return;
    }
    if (this.disposed) return;
    const paste = this.pasteDraining() ? this.pastes[0] : undefined;
    if (!paste) {
      this.finish();
      return;
    }
    const start = paste.start;
    const done = Math.max(0, this.done() - start);
    this.strip.progress(done, Math.max(done, this.enqueued - start));
    this.timer = setTimeout(() => this.checkLater(), PROGRESS_POLL_MS);
  }

  /** A write failed (or the session went): what was waiting is dropped, and the strip says why. */
  private failed(e: unknown): void {
    log.warn('input', 'write failed:', e);
    this.queue = [];
    this.sent = this.enqueued;
    this.pastes = [];
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (!this.disposed) this.strip.error(e);
  }

  private finish(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.strip.hide();
  }

  dispose(): void {
    this.finish();
    this.queue = [];
    this.disposed = true;
  }
}
