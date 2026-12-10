// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => null);
/** The channels made, as the page would have them. */
const channels: { id: number; onmessage: (m: unknown) => void }[] = [];
/** The channel callbacks the page let go of (the IPC script's unregisterCallback). */
const released: number[] = [];
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = { unregisterCallback: (id: number) => released.push(id) };
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args),
  Channel: class {
    id = 100 + channels.length;
    onmessage: (m: unknown) => void = () => {};
    constructor() {
      channels.push(this);
    }
  },
}));

import { ACK_BATCH_BYTES, ACK_DELAY_MS, HIDDEN_ACK_LIMIT, OutputAcks, RETIRED_WAIT_MS, STALL_LOG_MS, StallWatch, describeWriteBuffer, receive, startOutput } from '../src/output-flow';
import type { OutputSink } from '../src/output-flow';
import { log } from '../src/log';
import { PaneProtocol } from '../src/protocol/pane-protocol';
import type { PaneIO } from '../src/protocol/pane-protocol';

/** A sink whose terminal parses only when the test says (as xterm's write callbacks come later). */
function sink() {
  const log: string[] = [];
  const parsing: (() => void)[] = [];
  const s: OutputSink = {
    output: (d) => log.push(`output ${d.length}`),
    whenParsed: (fn) => parsing.push(fn),
    foreground: (p, shell) => log.push(`foreground ${p}${shell ? ' shell' : ''}`),
    held: () => log.push('held'),
    checkpoint: () => log.push('checkpoint'),
    exit: (c) => log.push(`exit ${c}`),
  };
  return { s, log, parse: () => parsing.splice(0).forEach((fn) => fn()) };
}

describe('pane output', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockClear();
    channels.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('is acknowledged only once the terminal has parsed it', () => {
    const t = sink();
    const sent: number[] = [];
    const acks = new OutputAcks((n) => sent.push(n));
    receive(new Uint8Array(ACK_BATCH_BYTES).buffer, t.s, acks);
    expect(t.log).toEqual([`output ${ACK_BATCH_BYTES}`]);
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([]);
    t.parse();
    expect(sent).toEqual([ACK_BATCH_BYTES]);
  });

  it('acknowledges small output together, soon after it is parsed', () => {
    const t = sink();
    const sent: number[] = [];
    const acks = new OutputAcks((n) => sent.push(n));
    for (const n of [3, 5, 7]) receive(new Uint8Array(n).buffer, t.s, acks);
    t.parse();
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(ACK_DELAY_MS);
    expect(sent).toEqual([15]);
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([15]);
  });

  it('routes the other messages, in order among the output', () => {
    const t = sink();
    const acks = new OutputAcks(() => {});
    receive({ foreground: 42 }, t.s, acks);
    receive({ foreground: 7, shell: true }, t.s, acks);
    receive(new Uint8Array(2).buffer, t.s, acks);
    receive({ checkpoint: true }, t.s, acks);
    receive({ held: true }, t.s, acks);
    receive({ exit: null }, t.s, acks);
    receive({ exit: 3 }, t.s, acks);
    expect(t.log).toEqual(['foreground 42', 'foreground 7 shell', 'output 2', 'checkpoint', 'held', 'exit null', 'exit 3']);
  });

  it('knows its channel and how much of its output the terminal has parsed, not just received', () => {
    const t = sink();
    const stream = startOutput('s1', t.s);
    channels[0].onmessage(new Uint8Array(10).buffer);
    channels[0].onmessage(new Uint8Array(5).buffer);
    expect(stream.place()).toEqual({ epoch: channels[0].id, parsed: 0 });
    t.parse();
    expect(stream.place()).toEqual({ epoch: channels[0].id, parsed: 15 });
  });

  it('logs output left unacknowledged as a stall, once', () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const t = sink();
    startOutput('s1', t.s);
    channels[0].onmessage(new Uint8Array(10).buffer);
    vi.advanceTimersByTime(3 * STALL_LOG_MS);
    const stalls = warn.mock.calls.filter(([, m]) => String(m).startsWith('output stalled: session s1'));
    expect(stalls).toHaveLength(1);
    warn.mockRestore();
  });

  it('logs no stall while the output waits on purpose, and tells Rust each second', () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const t = sink();
    let holding = true;
    startOutput('s1', { ...t.s, deliberateHold: () => holding });
    channels[0].onmessage(new Uint8Array(10).buffer);
    vi.advanceTimersByTime(3 * STALL_LOG_MS);
    expect(warn).not.toHaveBeenCalled();
    const empty = invoke.mock.calls.filter(([cmd, args]) => cmd === 'ack_pty_output' && args!.bytes === 0);
    expect(empty.length).toBeGreaterThanOrEqual(3 * STALL_LOG_MS / 1000 - 1);
    // The hold over (the bar answered) and the output still not parsed: a stall again, timed from then.
    holding = false;
    vi.advanceTimersByTime(STALL_LOG_MS - 1000);
    expect(warn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('starts through a channel of the pane, and acknowledges through it', async () => {
    const t = sink();
    startOutput('s1', t.s);
    const start = invoke.mock.calls.find(([cmd]) => cmd === 'start_session_output')!;
    expect(start[1]!.sessionId).toBe('s1');
    expect(start[1]!.output).toBe(channels[0]);
    channels[0].onmessage(new Uint8Array(ACK_BATCH_BYTES + 1).buffer);
    t.parse();
    expect(invoke).toHaveBeenCalledWith('ack_pty_output', { sessionId: 's1', epoch: channels[0].id, bytes: ACK_BATCH_BYTES + 1 });
  });

  it('logs a failure to start, and a failure to acknowledge once for the stream', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    invoke.mockImplementation(async (cmd) => {
      throw new Error(`${cmd} refused`);
    });
    const t = sink();
    startOutput('s1', t.s);
    for (let i = 0; i < 3; i++) {
      channels[0].onmessage(new Uint8Array(ACK_BATCH_BYTES + 1).buffer);
      t.parse();
    }
    await vi.runAllTimersAsync();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'ack_pty_output')).toHaveLength(3);
    expect(warn.mock.calls).toEqual([
      ['output', 'start_session_output failed:', new Error('start_session_output refused')],
      ['output', 'ack_pty_output failed:', new Error('ack_pty_output refused')],
    ]);
    invoke.mockImplementation(async () => null);
  });

  it('a stream replaced by a new channel still delivers what was on its way, up to its held mark', () => {
    const t = sink();
    const first = startOutput('s1', t.s);
    // The pane takes its session back (a tear-off that did not happen) before the held mark came.
    first.retire();
    startOutput('s1', t.s);
    channels[0].onmessage(new Uint8Array(7).buffer);
    channels[0].onmessage({ held: true });
    channels[0].onmessage(new Uint8Array(9).buffer);
    channels[1].onmessage(new Uint8Array(5).buffer);
    expect(t.log).toEqual(['output 7', 'held', 'output 5']);
  });

  it('a new channel holds its output until the retired one has ended, so late output keeps its place', async () => {
    const t = sink();
    const first = startOutput('s1', t.s);
    first.retire();
    startOutput('s1', t.s, first.ended);
    channels[1].onmessage(new Uint8Array(5).buffer); // the new channel's first (what was held), arriving early
    channels[0].onmessage(new Uint8Array(7).buffer); // the old channel's last, arriving late
    expect(t.log).toEqual(['output 7']);
    channels[0].onmessage({ held: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.log).toEqual(['output 7', 'held', 'output 5']);
  });

  it('holds it at most RETIRED_WAIT_MS', async () => {
    const t = sink();
    startOutput('s1', t.s, new Promise<void>(() => {}));
    channels[0].onmessage(new Uint8Array(5).buffer);
    await vi.advanceTimersByTimeAsync(RETIRED_WAIT_MS - 1);
    expect(t.log).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.log).toEqual(['output 5']);
  });

  it('a disposed stream has ended', async () => {
    const t = sink();
    const first = startOutput('s1', t.s);
    let ended = false;
    void first.ended.then(() => { ended = true; });
    first.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe(true);
  });

  it("a disposed stream lets go of its channel's callback, once, so the page keeps nothing of the pane", () => {
    const t = sink();
    released.length = 0;
    const stream = startOutput('s1', t.s);
    expect(released).toEqual([]);
    stream.dispose();
    stream.dispose();
    expect(released).toEqual([channels[0]!.id]);
  });

  it('a retired stream lets go of its channel once it has ended', () => {
    const t = sink();
    released.length = 0;
    const stream = startOutput('s1', t.s);
    stream.retire();
    expect(released).toEqual([]);
    channels[0]!.onmessage({ held: true });
    expect(released).toEqual([channels[0]!.id]);
  });

  it('a disposed pane takes and acknowledges nothing more', () => {
    const t = sink();
    const stream = startOutput('s1', t.s);
    channels[0].onmessage(new Uint8Array(10).buffer);
    stream.dispose();
    t.parse();
    channels[0].onmessage(new Uint8Array(10).buffer);
    vi.advanceTimersByTime(1000);
    expect(t.log).toEqual(['output 10']);
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'ack_pty_output')).toBe(false);
  });
});

describe('pane output while the window is hidden', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is acknowledged as it arrives, not when a throttled page gets round to parsing it', () => {
    const t = sink();
    const sent: number[] = [];
    const acks = new OutputAcks((n) => sent.push(n));
    receive(new Uint8Array(100).buffer, t.s, acks, () => true);
    expect(sent).toEqual([100]);
    // Parsed later: not acknowledged twice.
    t.parse();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([100]);
  });

  it('up to HIDDEN_ACK_LIMIT unparsed, then once parsed as when shown', () => {
    const t = sink();
    const sent: number[] = [];
    const acks = new OutputAcks((n) => sent.push(n));
    const chunk = 1 << 20;
    for (let i = 0; i < HIDDEN_ACK_LIMIT / chunk + 2; i++) receive(new Uint8Array(chunk).buffer, t.s, acks, () => true);
    expect(sent.reduce((a, b) => a + b, 0)).toBe(HIDDEN_ACK_LIMIT);
    // Parsing frees room: the two over the limit are acknowledged as they are parsed, and more arriving goes early again.
    t.parse();
    expect(sent.reduce((a, b) => a + b, 0)).toBe(HIDDEN_ACK_LIMIT + 2 * chunk);
    receive(new Uint8Array(chunk).buffer, t.s, acks, () => true);
    expect(sent.reduce((a, b) => a + b, 0)).toBe(HIDDEN_ACK_LIMIT + 3 * chunk);
  });

  it('is acknowledged after parsing once the window shows again', () => {
    const t = sink();
    const sent: number[] = [];
    const acks = new OutputAcks((n) => sent.push(n));
    receive(new Uint8Array(ACK_BATCH_BYTES).buffer, t.s, acks, () => false);
    expect(sent).toEqual([]);
    t.parse();
    expect(sent).toEqual([ACK_BATCH_BYTES]);
  });
});

describe('PaneProtocol.afterFeed', () => {
  it('runs after what was fed is written to the terminal and parsed by it', async () => {
    const log: string[] = [];
    const parsing: (() => void)[] = [];
    const io: PaneIO = {
      writeTerminal: (d) => log.push(`write ${new TextDecoder().decode(d)}`),
      writePty: () => {},
      metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
      requestFrame: (fn) => fn(),
      promptConsent: () => {},
      atStream: (fn) => parsing.push(fn),
    };
    const p = new PaneProtocol(io);
    p.feed(new TextEncoder().encode('abc'));
    p.afterFeed(() => log.push('parsed'));
    p.feed(new TextEncoder().encode('def'));
    await Promise.resolve();
    expect(log).toEqual(['write abc', 'write def']);
    parsing.splice(0).forEach((fn) => fn());
    expect(log).toEqual(['write abc', 'write def', 'parsed']);
  });
});

describe('the output watermark (src-tauri/contract.json, which Rust shares)', () => {
  it('keeps what xterm has waiting far below its discard point', async () => {
    const { OUTPUT_HIGH_WATER, READ_CHUNK } = await import('../src/output-flow');
    const { OUTPUT_LOW_WATER } = await import('../src/generated/contract');
    const { readFileSync } = await import('node:fs');
    const xterm = readFileSync('vendor/xterm/src/common/input/WriteBuffer.ts', 'utf8');
    const discard = Number(xterm.match(/const DISCARD_WATERMARK = (\d+);/)![1]);
    // Unacknowledged output, at most the high watermark and one read past it, is all xterm can have waiting from the pty.
    expect(OUTPUT_HIGH_WATER + READ_CHUNK).toBeLessThan(discard / 10);
    expect(OUTPUT_LOW_WATER).toBeLessThan(OUTPUT_HIGH_WATER);
  });
});

describe('the output stall watch', () => {
  it('says once that output received has gone unacknowledged for STALL_LOG_MS', () => {
    const w = new StallWatch(0);
    w.received = 100;
    expect(w.tick(STALL_LOG_MS - 1)).toBeNull();
    expect(w.tick(STALL_LOG_MS)).toBe(STALL_LOG_MS);
    expect(w.tick(STALL_LOG_MS + 1000)).toBeNull();
    // Acknowledgements going on end the stall; the next one is said again.
    w.acked = 50;
    expect(w.tick(STALL_LOG_MS + 2000)).toBeNull();
    expect(w.tick(2 * STALL_LOG_MS + 2000)).toBe(STALL_LOG_MS);
  });

  it('times a stall from the output that came after a quiet spell', () => {
    const w = new StallWatch(0);
    w.received = 100;
    w.acked = 100;
    expect(w.tick(60000)).toBeNull();
    w.received = 200;
    w.start(120000);
    expect(w.tick(120000 + STALL_LOG_MS - 1)).toBeNull();
    expect(w.tick(120000 + STALL_LOG_MS)).toBe(STALL_LOG_MS);
  });

  it('says nothing while all that came is acknowledged', () => {
    const w = new StallWatch(0);
    w.received = 100;
    w.acked = 100;
    expect(w.tick(10 * STALL_LOG_MS)).toBeNull();
  });

  it('describes xterm\'s write queue, or says it cannot', () => {
    const terminal = { _core: { _writeBuffer: { _writeBuffer: ['a', 'b'], _bufferOffset: 1, _pendingData: 1 } } };
    expect(describeWriteBuffer(terminal)).toBe('write buffer 2 chunks from 1, 1 pending');
    expect(describeWriteBuffer({})).toBe('write buffer unknown');
  });
});
