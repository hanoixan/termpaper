/**
 * A pane's output. Each session sends it through a channel of the pane's
 * own, as raw bytes (no JSON), with its few other messages in order among
 * them. The pane acknowledges what its terminal has parsed; Rust stops reading
 * the session's pty while too much is unacknowledged (src-tauri flow.rs,
 * OUTPUT_HIGH_WATER), so a program writing faster than the pane draws is
 * slowed, nothing is dropped, and xterm's write buffer stays small.
 */
import { Channel } from '@tauri-apps/api/core';
import { invoke } from './invoke';
import { log } from './log';

/**
 * Rust's output watermarks (src-tauri/contract.json, which both sides are built from): the most a pane
 * can have received and not yet acknowledged is OUTPUT_HIGH_WATER and one READ_CHUNK past it.
 */
export { OUTPUT_HIGH_WATER, READ_CHUNK } from './generated/contract';

/** Parsed output is acknowledged once this much has built up... */
export const ACK_BATCH_BYTES = 64 * 1024;
/**
 * ...or this long after the first of it.
 * @internal Exported for its tests.
 */
export const ACK_DELAY_MS = 16;

/**
 * While the window is hidden, output is acknowledged as it arrives, up to
 * this much not yet parsed: a hidden page's timers (and so xterm's parsing)
 * may be throttled, which would stall the pane's programs. Far below
 * xterm's own 50 MB discard point.
 * @internal Exported for its tests.
 */
export const HIDDEN_ACK_LIMIT = 8 * 1024 * 1024;

/** What a session's channel carries (Rust `pty::channel_message`). */
type SessionMessage = ArrayBuffer | Uint8Array | { foreground: number; shell?: boolean } | { held: true } | { checkpoint: true } | { exit: number | null };

/** The window event a session's ask for a checkpoint is (`OutputSink.checkpoint`): window-session.ts checkpoints. */
export const CHECKPOINT_ASKED = 'termpaper-checkpoint-asked';

/** Where a pane's session messages go. */
export interface OutputSink {
  output(data: Uint8Array): void;
  /** Runs `fn` once the terminal has parsed all the output given so far. */
  whenParsed(fn: () => void): void;
  /** A new foreground process group (POSIX), and whether it is the pane's own process's (the shell's). */
  foreground(pgid: number, shell: boolean): void;
  /** The session was released to another window: no more output comes here. */
  held(): void;
  /**
   * The session keeps much output for this page should it crash (src-tauri/src/checkpoint.rs): the window
   * is to checkpoint soon.
   */
  checkpoint?(): void;
  /** The session's process exited, with its code (null if unknown); nothing follows. */
  exit(code: number | null): void;
  /** What holds the output back, for the stall log. */
  describe?(): string;
  /** The output waits on purpose (the consent bar waits for the user): no stall. */
  deliberateHold?(): boolean;
  /** Where the terminal has its cursor (row and column from 1): ConPTY asks as a session starts. */
  cursor?(): { row: number; col: number };
}

/**
 * Output received and not acknowledged, with no acknowledgment for this long, is a stall (logged once).
 * @internal Exported for its tests.
 */
export const STALL_LOG_MS = 5000;

/**
 * A stream's stall watch: what came through the channel and what was acknowledged, in bytes. `tick`
 * says, once a stall began, how long it has lasted; then nothing until acknowledgments go on.
 * @internal Exported for its tests.
 */
export class StallWatch {
  received = 0;
  acked = 0;
  /** The stall was said, and acknowledgments have not gone on since. */
  logged = false;
  private lastAcked = 0;
  private since: number;

  constructor(now: number) {
    this.since = now;
  }

  /** The output waits on purpose: no stall, and one is timed afresh from now. */
  held(now: number): void {
    this.lastAcked = this.acked;
    this.since = now;
    this.logged = false;
  }

  /** Output came with nothing owed: a stall is timed from now. */
  start(now: number): void {
    if (this.logged) return;
    this.lastAcked = this.acked;
    this.since = now;
  }

  /** The stall's length in ms when it is first seen, else null. */
  tick(now: number): number | null {
    if (this.acked !== this.lastAcked || this.acked === this.received) {
      this.lastAcked = this.acked;
      this.since = now;
      this.logged = false;
      return null;
    }
    if (this.logged || now - this.since < STALL_LOG_MS) return null;
    this.logged = true;
    return now - this.since;
  }
}

/**
 * xterm's write queue, for the stall log: chunks queued, the next one's place, bytes pending.
 * Its fields are private (common/input/WriteBuffer.ts); absent, it says so.
 */
export function describeWriteBuffer(terminal: unknown): string {
  const wb = (terminal as { _core?: { _writeBuffer?: { _writeBuffer?: unknown[]; _bufferOffset?: number; _pendingData?: number } } })._core?._writeBuffer;
  if (!wb) return 'write buffer unknown';
  return `write buffer ${wb._writeBuffer?.length ?? '?'} chunks from ${wb._bufferOffset ?? '?'}, ${wb._pendingData ?? '?'} pending`;
}

/**
 * `sink`, with `changed` run as its output is parsed (the pane's history,
 * as saved, changes only then: see TabManager.collectScrollback).
 */
export function markingParsed(sink: OutputSink, changed: () => void): OutputSink {
  return {
    ...sink,
    whenParsed: (fn) => sink.whenParsed(() => {
      changed();
      fn();
    }),
  };
}

/**
 * Acknowledgments of parsed output, gathered into few calls.
 * @internal Exported for its tests.
 */
export class OutputAcks {
  private pending = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  /** Acknowledged on arrival (window hidden) and not yet parsed. */
  unparsedAcked = 0;

  constructor(private send: (bytes: number) => void) {}

  /** Acknowledge `bytes` now, unparsed (the window is hidden). */
  early(bytes: number): void {
    if (this.disposed) return;
    this.unparsedAcked += bytes;
    this.pending += bytes;
    this.flush();
  }

  /** The terminal has parsed `bytes` more. */
  parsed(bytes: number): void {
    if (this.disposed) return;
    this.pending += bytes;
    if (this.pending >= ACK_BATCH_BYTES) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), ACK_DELAY_MS);
  }

  flush(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.pending === 0) return;
    const bytes = this.pending;
    this.pending = 0;
    this.send(bytes);
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending = 0;
    this.disposed = true;
  }
}

const pageHidden = () => typeof document !== 'undefined' && document.hidden;

/**
 * Handles one message from a session's channel. Output is acknowledged once
 * parsed, or, while `hidden()`, as it arrives (up to HIDDEN_ACK_LIMIT unparsed).
 * @internal Exported for its tests.
 */
export function receive(message: SessionMessage, sink: OutputSink, acks: OutputAcks, hidden: () => boolean = pageHidden): void {
  if (message instanceof ArrayBuffer || ArrayBuffer.isView(message)) {
    const data = message instanceof ArrayBuffer ? new Uint8Array(message) : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
    const n = data.length;
    sink.output(data);
    if (hidden() && acks.unparsedAcked + n <= HIDDEN_ACK_LIMIT) {
      acks.early(n);
      sink.whenParsed(() => {
        acks.unparsedAcked -= n;
      });
    } else {
      sink.whenParsed(() => acks.parsed(n));
    }
  } else if ('foreground' in message) {
    sink.foreground(message.foreground, message.shell === true);
  } else if ('held' in message) {
    acks.flush();
    sink.held();
  } else if ('checkpoint' in message) {
    sink.checkpoint?.();
  } else if ('exit' in message) {
    sink.exit(message.exit);
  }
}

/** A pane's hold on its session's output. */
interface OutputStream {
  /** The pane is gone: nothing more is delivered or acknowledged. */
  dispose(): void;
  /**
   * The pane takes its output through a new channel: this one still
   * delivers what was on its way (before the session's held mark), then stops.
   */
  retire(): void;
  /** Settles once nothing more comes through this channel: its held mark or exit came, or it was disposed. */
  readonly ended: Promise<void>;
  /** Its channel (Rust's epoch for it), and the bytes of output its terminal has parsed from it. */
  place(): OutputPlace;
}

/** Where a pane is in its session's output: its channel, and the bytes of it parsed (checkpoint.rs). */
export interface OutputPlace {
  epoch: number;
  parsed: number;
}

/**
 * A pane's output, started through a channel of its own, and again through a
 * new one for a session taken back after a tear-off that did not happen (the
 * one before still delivers what was on its way); disposed with the pane.
 */
export function paneOutput(sessionId: string, sink: OutputSink): { start(): void; dispose(): void; place(): OutputPlace | null } {
  let stream: OutputStream | null = null;
  /** Streams replaced by a newer one, still delivering what was on its way. */
  const retired = new Set<OutputStream>();
  return {
    start: () => {
      // Taken back before its held mark came: what was on its way still arrives.
      const previous = stream;
      if (previous) {
        previous.retire();
        retired.add(previous);
        const forget = () => retired.delete(previous);
        previous.ended.then(forget, forget);
      }
      stream = startOutput(sessionId, sink, previous?.ended);
    },
    dispose: () => {
      stream?.dispose();
      for (const s of retired) s.dispose();
    },
    // Not while a retired channel still delivers: what the pane has parsed then is from two channels.
    place: () => (stream && retired.size === 0 ? stream.place() : null),
  };
}

/**
 * Lets go of the page's callback for channel `id`, as a channel's own end does (Tauri's
 * `Channel.cleanupCallback`, which its types keep private): through the IPC script's own
 * `unregisterCallback`, where there is one.
 */
function releaseChannel(id: number): void {
  const internals = (globalThis as { __TAURI_INTERNALS__?: { unregisterCallback?: (id: number) => void } }).__TAURI_INTERNALS__;
  internals?.unregisterCallback?.(id);
}

/**
 * How long a new channel holds its output for a retired one to end (see `startOutput`).
 * @internal Exported for its tests.
 */
export const RETIRED_WAIT_MS = 2000;

/**
 * Start a session's output into `sink`, or, for a session already flowing
 * (adopted from another window, or taken back), take it over: it comes
 * through this pane's new channel from now on, starting with what was held.
 * `after`: the retired stream this one replaces has ended; until then (at
 * most RETIRED_WAIT_MS) this one holds what it gets, so output still on its
 * way through the old channel comes first.
 */
export function startOutput(sessionId: string, sink: OutputSink, after?: Promise<void>): OutputStream {
  const channel = new Channel<SessionMessage>();
  // Acks go many times a second: a failure is logged once for the stream.
  let ackFailed = false;
  const stall = new StallWatch(Date.now());
  const acks = new OutputAcks((bytes) => {
    stall.acked += bytes;
    invoke('ack_pty_output', { sessionId, epoch: channel.id, bytes }).catch((e) => {
      if (ackFailed) return;
      ackFailed = true;
      log.warn('output', 'ack_pty_output failed:', e);
    });
  });
  let disposed = false;
  let retired = false;
  /** Bytes of this channel's output the terminal has parsed. */
  let parsed = 0;
  /** A held mark or the exit came: nothing follows on this channel. */
  let ended = false;
  let markEnded: () => void = () => {};
  /** The stall watch's next look (`watch`), while output is owed. */
  let watching: ReturnType<typeof setTimeout> | null = null;
  const endedPromise = new Promise<void>((resolve) => { markEnded = resolve; });
  const stop = () => {
    if (disposed) return;
    disposed = true;
    acks.dispose();
    if (watching !== null) clearTimeout(watching);
    watching = null;
    markEnded();
    // The page's handle on the channel goes too: Tauri keeps a channel's callback (and with it this
    // stream, its sink and the pane's terminal) until Rust's end of it is dropped, which a session's
    // owner may outlive. Kept, every pane ever closed stayed in the page (the soak's 1-hour run of
    // 2026-11-12: about 0.8 MB a tab of three panes). Anything Rust sends after this is not wanted.
    releaseChannel(channel.id);
  };
  const deliver = (message: SessionMessage) => {
    if (disposed) return;
    const bytes = message instanceof ArrayBuffer || ArrayBuffer.isView(message);
    if (bytes) {
      stall.received += message.byteLength;
      if (watching === null) {
        stall.start(Date.now());
        watching = setTimeout(watch, 1000);
      }
    }
    receive(message, sink, acks);
    if (bytes) {
      const n = message.byteLength;
      sink.whenParsed(() => { parsed += n; });
    } else if ('held' in message || 'exit' in message) {
      ended = true;
      markEnded();
    }
    if (retired && ended) stop();
  };
  // The stall watch: output received and not acknowledged, and no acknowledgment for STALL_LOG_MS. It
  // looks each second while output is owed, and stops once all is acknowledged or the stall is said; the
  // next output starts it again.
  const watch = () => {
    watching = null;
    if (disposed || stall.acked === stall.received) return;
    if (sink.deliberateHold?.()) {
      // Rust hears from the pane each second, so it logs no stall either (stall.rs).
      stall.held(Date.now());
      invoke('ack_pty_output', { sessionId, epoch: channel.id, bytes: 0 }).catch(() => {});
      watching = setTimeout(watch, 1000);
      return;
    }
    const ms = stall.tick(Date.now());
    if (ms !== null) {
      log.warn('output', `output stalled: session ${sessionId}: nothing acknowledged for ${Math.round(ms / 1000)} s; ` +
        `${stall.received} bytes received, ${stall.acked} acknowledged; hidden ${pageHidden()}; ${sink.describe?.() ?? ''}`);
    }
    if (!stall.logged) watching = setTimeout(watch, 1000);
  };
  /** What came before the retired stream ended; null once it has (or never was one). */
  let waiting: SessionMessage[] | null = after ? [] : null;
  if (after) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = () => {
      clearTimeout(timer);
      const held = waiting;
      waiting = null;
      held?.forEach(deliver);
    };
    timer = setTimeout(go, RETIRED_WAIT_MS);
    void after.then(go, go);
  }
  channel.onmessage = (message) => {
    if (waiting) waiting.push(message);
    else deliver(message);
  };
  invoke('start_session_output', { sessionId, output: channel, cursor: sink.cursor?.() ?? null }).catch((e) => log.warn('output', 'start_session_output failed:', e));
  return {
    dispose: stop,
    retire: () => {
      retired = true;
      if (ended) stop();
    },
    ended: endedPromise,
    place: () => ({ epoch: channel.id, parsed }),
  };
}
