import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { log } from '../src/log';
import { isCtrlC } from '../src/keys/pane-keys';

const invoke = vi.fn(async (_cmd: string, _args?: unknown, _opts?: unknown): Promise<unknown> => ({ accepted: 5, done: 0 }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown, opts?: unknown) => invoke(cmd, args, opts) }));

import {
  PaneInput, PASTE_BYTES, PASTE_END, PROGRESS_AFTER_MS, PROGRESS_POLL_MS, RUST_BACKLOG, SEND_CHUNK, safeCut, sendInput, utf8Length,
} from '../src/input-progress';
import type { Progress } from '../src/input-progress';

const decode = (b: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(b);

/**
 * Rust's side of a session's input: it accepts every write at once; the
 * child takes it as the test says (`take`). `hold` keeps writes from
 * returning until `release`.
 */
function rust() {
  const state: Progress = { accepted: 0, done: 0 };
  const writes: Uint8Array[] = [];
  /** What reached the child, in order. */
  let child = new Uint8Array(0);
  const waiting: (() => void)[] = [];
  let holding = false;
  const take = (n: number) => {
    state.done = Math.min(state.accepted, state.done + n);
    child = all().subarray(0, state.done - dropped);
  };
  let dropped = 0;
  const all = () => {
    const out = new Uint8Array(writes.reduce((n, w) => n + w.length, 0));
    let at = 0;
    for (const w of writes) {
      out.set(w, at);
      at += w.length;
    }
    return out;
  };
  const backend = {
    write: vi.fn(async (data: Uint8Array) => {
      writes.push(data.slice());
      state.accepted += data.length;
      const result = { ...state };
      if (holding) await new Promise<void>((r) => waiting.push(r));
      return result;
    }),
    progress: vi.fn(async () => ({ ...state })),
    cancel: vi.fn(async () => {
      const n = state.accepted - state.done;
      dropped += n;
      state.done = state.accepted;
      return n;
    }),
  };
  return {
    state, writes, backend, take, all,
    text: () => decode(all()),
    hold: () => { holding = true; },
    release: () => { holding = false; waiting.splice(0).forEach((r) => r()); },
  };
}

function esc(): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('pane input', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('is sent as raw bytes, the session in a header', async () => {
    const data = new TextEncoder().encode('ls\r');
    expect(await sendInput('s1', data)).toEqual({ accepted: 5, done: 0 });
    expect(invoke).toHaveBeenCalledWith('write_to_pty', data, { headers: { 'session-id': 's1' } });
    expect(ArrayBuffer.isView(invoke.mock.calls[0][1])).toBe(true);
  });

  it('has one write in flight at a time, what comes meanwhile going together after it, in order', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    r.hold();
    input.send('a');
    input.send('b');
    input.send(new TextEncoder().encode('c'));
    input.send('d');
    await settle();
    expect(r.backend.write).toHaveBeenCalledTimes(1);
    r.release();
    await settle();
    expect(r.writes.map(decode)).toEqual(['a', 'bcd']);
  });

  it('sends a big paste in chunks, cut between characters and escape sequences, at most RUST_BACKLOG ahead of the child', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    // Characters of 1 to 4 bytes, and escape sequences, everywhere.
    const unit = 'aé€\u{1f600}\x1b[201~\x1b]0;title\x07';
    const paste = unit.repeat(Math.ceil((RUST_BACKLOG + 2 * SEND_CHUNK) / utf8Length(unit)));
    input.send(paste);
    await settle();
    // The child reads nothing: the pane holds the rest back.
    const ahead = r.state.accepted;
    expect(ahead).toBeGreaterThan(RUST_BACKLOG);
    expect(ahead).toBeLessThanOrEqual(RUST_BACKLOG + SEND_CHUNK);
    await vi.advanceTimersByTimeAsync(500);
    expect(r.state.accepted).toBe(ahead);
    // It reads: the rest goes.
    for (let i = 0; i < 20 && r.state.accepted < utf8Length(paste); i++) {
      r.take(SEND_CHUNK * 2);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(r.state.accepted).toBe(utf8Length(paste));
    for (const w of r.writes) {
      expect(w.length).toBeLessThanOrEqual(SEND_CHUNK);
      const text = decode(w); // throws on a split character
      expect(text).not.toMatch(/\x1b(\[[\x20-\x3f]*|\][^\x07]*)?$/); // no escape sequence left open at a cut
    }
    expect(r.text()).toBe(paste);
  });

  it('cuts raw bytes between UTF-8 characters and escape sequences', () => {
    const bytes = new TextEncoder().encode('xx€\x1b[201~yy');
    const at = (i: number) => bytes[i];
    const inside = (i: number) => (bytes[i] & 0xc0) === 0x80;
    expect(safeCut(at, bytes.length, 3, inside)).toBe(2); // not inside the euro sign
    expect(safeCut(at, bytes.length, 8, inside)).toBe(5); // not inside ESC[201~
    expect(safeCut(at, bytes.length, 11, inside)).toBe(11); // after it
  });

  it('shows a failed write in the strip, and drops what was waiting', async () => {
    const container = document.createElement('div');
    const r = rust();
    r.backend.write.mockRejectedValueOnce('input queue full (67108864 bytes waiting)');
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const input = new PaneInput(container, r.backend);
    input.send('x'.repeat(10));
    input.send('y');
    await settle();
    expect(container.querySelector('.input-progress-error')?.textContent).toBe('Input not sent: input queue full (67108864 bytes waiting)');
    expect(warn).toHaveBeenCalledWith('input', 'write failed:', 'input queue full (67108864 bytes waiting)');
    expect(r.backend.write).toHaveBeenCalledTimes(1);
    input.send('z');
    await settle();
    expect(r.writes.map(decode)).toEqual(['z']);
  });

  it('shows nothing when a paste drains within a second', async () => {
    const container = document.createElement('div');
    const r = rust();
    const input = new PaneInput(container, r.backend);
    input.send('p'.repeat(PASTE_BYTES));
    await settle();
    r.take(PASTE_BYTES);
    await vi.advanceTimersByTimeAsync(PROGRESS_AFTER_MS + 10);
    expect(input.visible).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.backend.progress).toHaveBeenCalledTimes(1);
  });

  it('shows how far a paste has got while it drains past a second, then goes', async () => {
    const container = document.createElement('div');
    const r = rust();
    const input = new PaneInput(container, r.backend);
    input.send('typed');
    const MB = 1024 * 1024;
    input.send('p'.repeat(3 * MB));
    await settle();
    r.take(5 + MB);
    await vi.advanceTimersByTimeAsync(PROGRESS_AFTER_MS + 10);
    expect(container.querySelector('.input-progress')!.textContent).toBe('Sending input: 1.0 MB of 3.0 MB. Esc stops the rest.');
    r.take(MB);
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    expect(container.querySelector('.input-progress')!.textContent).toContain('2.0 MB of 3.0 MB');
    r.take(MB);
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    expect(input.visible).toBe(false);
  });

  it('Esc drops the rest of a paste as soon as it is sent, before the strip shows, and reaches nothing else', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.send('p'.repeat(PASTE_BYTES * 4));
    await settle();
    r.take(PASTE_BYTES);
    const e = esc();
    expect(input.handleKey(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    await settle();
    expect(r.backend.cancel).toHaveBeenCalledTimes(1);
    expect(r.writes.map(decode).join('')).not.toContain('\x1b');
  });

  it('Esc after a paste that turns out done goes to the shell; with no paste it is the terminal\'s', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    expect(input.handleKey(esc())).toBe(false);
    input.send('p'.repeat(PASTE_BYTES));
    await settle();
    r.take(PASTE_BYTES);
    expect(input.handleKey(esc())).toBe(true);
    await settle();
    expect(r.backend.cancel).not.toHaveBeenCalled();
    expect(decode(r.writes[r.writes.length - 1])).toBe('\x1b');
    expect(input.handleKey(esc())).toBe(false);
  });

  it('ends a bracketed paste that a cancel cut, so the shell leaves paste mode', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.send(`\x1b[200~${'p'.repeat(PASTE_BYTES * 4)}\x1b[201~`);
    await settle();
    r.take(PASTE_BYTES); // its start reached the shell, its end did not
    input.handleKey(esc());
    await settle();
    expect(decode(r.writes[r.writes.length - 1])).toBe(PASTE_END);
  });

  it('does not end a bracketed paste that was written whole, or one that never started', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.send(`\x1b[200~${'p'.repeat(PASTE_BYTES)}\x1b[201~`);
    await settle();
    input.send('q'.repeat(PASTE_BYTES)); // another paste, not bracketed
    await settle();
    r.take(PASTE_BYTES + 12 + 10);
    input.handleKey(esc());
    await settle();
    expect(r.writes.length).toBe(2);

    const r2 = rust();
    const input2 = new PaneInput(document.createElement('div'), r2.backend);
    input2.send('q'.repeat(PASTE_BYTES)); // the child reads none of it
    await settle();
    input2.send(`\x1b[200~${'p'.repeat(PASTE_BYTES)}\x1b[201~`);
    await settle();
    input2.handleKey(esc());
    await settle();
    expect(r2.writes.map(decode).some((w) => w === PASTE_END)).toBe(false);
  });

  it('a lone Ctrl+C during a paste drops its rest, ends it, then goes, and later keys follow it', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.send(`\x1b[200~${'p'.repeat(PASTE_BYTES * 4)}\x1b[201~`);
    await settle();
    r.take(PASTE_BYTES);
    input.send('\x03');
    input.send('x');
    await settle();
    expect(r.backend.cancel).toHaveBeenCalledTimes(1);
    expect(r.writes.slice(1).map(decode).join('')).toBe(`${PASTE_END}\x03x`);
  });

  it('a Ctrl+C typed in a keyboard mode (win32-input-mode, kitty) stops a paste as ETX does', async () => {
    for (const ctrlC of ['\x1b[67;46;3;1;8;1_', '\x1b[99;5u', '\x1b[27;5;99~']) {
      const r = rust();
      const input = new PaneInput(document.createElement('div'), r.backend);
      input.send(`\x1b[200~${'p'.repeat(PASTE_BYTES * 4)}\x1b[201~`);
      await settle();
      r.take(PASTE_BYTES);
      input.send(ctrlC);
      await settle();
      expect(r.backend.cancel).toHaveBeenCalledTimes(1);
      expect(r.writes.slice(1).map(decode).join('')).toBe(`${PASTE_END}${ctrlC}`);
    }
    // Its release, or another key's record, is not one.
    expect(isCtrlC('\x1b[67;46;3;0;8;1_')).toBe(false);
    expect(isCtrlC('\x1b[67;46;99;1;0;1_')).toBe(false);
    expect(isCtrlC('\x1b[99;5:3u')).toBe(false);
  });

  it('Esc typed right after a paste that is done goes ahead of the keys typed after it', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.send('p'.repeat(PASTE_BYTES));
    await settle();
    r.take(PASTE_BYTES);
    // vim: Esc, then :w, typed while the pane asks whether the paste is done.
    expect(input.handleKey(esc())).toBe(true);
    input.send(':');
    input.send('w');
    await settle();
    expect(r.backend.cancel).not.toHaveBeenCalled();
    expect(r.text().slice(PASTE_BYTES)).toBe('\x1b:w');
  });

  it("sends that Esc as the pane's keyboard mode types it (a bare ESC under win32-input-mode is lost in ConPTY)", async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.escapeKey = () => '\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_';
    input.send('p'.repeat(PASTE_BYTES));
    await settle();
    r.take(PASTE_BYTES);
    expect(input.handleKey(esc())).toBe(true);
    input.send(':');
    await settle();
    expect(r.text().slice(PASTE_BYTES)).toBe('\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_:');
  });

  it('Esc typed right after a paste still draining drops its rest, and the keys after it go', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.send('p'.repeat(PASTE_BYTES * 4));
    await settle();
    r.take(PASTE_BYTES);
    expect(input.handleKey(esc())).toBe(true);
    input.send(':');
    input.send('w');
    await settle();
    expect(r.backend.cancel).toHaveBeenCalledTimes(1);
    expect(r.writes.slice(1).map(decode).join('')).toBe(':w');
  });

  it('a cancel waits for the write in flight, then drops what Rust has not written', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    r.hold();
    input.send('p'.repeat(PASTE_BYTES * 4));
    await settle();
    input.send('\x03');
    await settle();
    expect(r.backend.cancel).not.toHaveBeenCalled();
    r.release();
    await settle();
    expect(r.backend.cancel).toHaveBeenCalledTimes(1);
    expect(r.backend.cancel.mock.invocationCallOrder[0]).toBeGreaterThan(r.backend.write.mock.invocationCallOrder[0]);
    expect(decode(r.writes[r.writes.length - 1])).toBe('\x03');
  });

  it('stops holding a paste back once its session has gone, and says so', async () => {
    const container = document.createElement('div');
    const r = rust();
    const input = new PaneInput(container, r.backend);
    input.send('p'.repeat(RUST_BACKLOG + 3 * SEND_CHUNK));
    await settle();
    r.backend.progress.mockRejectedValue('Session not found: s1');
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.backend.progress.mock.calls.length).toBeLessThanOrEqual(2);
    expect(container.querySelector('.input-progress-error')?.textContent).toContain('the session has ended');
    expect(warn).toHaveBeenCalledWith('input', 'write failed:', expect.stringContaining('the session has ended'));
  });

  it('sends nothing for a pane whose process has exited', async () => {
    const r = rust();
    let alive = true;
    const input = new PaneInput(document.createElement('div'), r.backend, () => alive);
    input.send('a');
    await settle();
    alive = false;
    input.send('b');
    await settle();
    expect(r.writes.map(decode)).toEqual(['a']);
  });

  it('holds what is typed until a resize has reached the pty, then sends it in order', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    let resized!: () => void;
    input.holdUntil(new Promise<void>((done) => { resized = done; }));
    input.send('echo ');
    input.send('x\r');
    await settle();
    expect(r.backend.write).not.toHaveBeenCalled();
    resized();
    await settle();
    expect(r.writes.map(decode).join('')).toBe('echo x\r');
  });

  it('holds until every resize asked for has settled, a failed one too', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    let first!: () => void;
    let second!: (e: unknown) => void;
    input.holdUntil(new Promise<void>((done) => { first = done; }));
    input.holdUntil(new Promise<void>((_, fail) => { second = fail; }));
    input.send('a');
    first();
    await settle();
    expect(r.backend.write).not.toHaveBeenCalled();
    second(new Error('Session not found'));
    await settle();
    expect(r.writes.map(decode)).toEqual(['a']);
  });

  it('disposed while holding, sends nothing when the hold ends, and stops', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    let resized!: () => void;
    input.holdUntil(new Promise<void>((done) => { resized = done; }));
    input.send('held');
    await settle();
    input.dispose();
    resized();
    await settle();
    input.send('after');
    await settle();
    expect(r.backend.write).not.toHaveBeenCalled();
    expect((input as unknown as { pumping: boolean }).pumping).toBe(false);
  });

  it('holds no longer than its limit from the first hold, however many come after it', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    const never = new Promise<void>(() => {});
    input.holdUntil(never, 500);
    input.send('a');
    for (let i = 0; i < 9; i++) {
      await vi.advanceTimersByTimeAsync(50);
      input.holdUntil(never, 500);
    }
    await vi.advanceTimersByTimeAsync(49);
    expect(r.backend.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.writes.map(decode)).toEqual(['a']);
    // A hold after that one ended has its own limit.
    input.holdUntil(never, 500);
    input.send('b');
    await vi.advanceTimersByTimeAsync(499);
    expect(r.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.writes.map(decode)).toEqual(['a', 'b']);
  });

  it('a Ctrl+C during a paste still cancels Rust\'s backlog while a resize holds the rest', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.send(`\x1b[200~${'p'.repeat(PASTE_BYTES * 4)}\x1b[201~`);
    await settle();
    r.take(PASTE_BYTES);
    let resized!: () => void;
    input.holdUntil(new Promise<void>((done) => { resized = done; }));
    input.send('\x03');
    await settle();
    expect(r.backend.cancel).toHaveBeenCalledTimes(1);
    expect(r.writes).toHaveLength(1);
    resized();
    await settle();
    expect(r.writes.slice(1).map(decode).join('')).toBe(`${PASTE_END}\x03`);
  });

  it('a Ctrl+C with no paste draining just goes, in order', async () => {
    const r = rust();
    const input = new PaneInput(document.createElement('div'), r.backend);
    input.send('ls');
    input.send('\x03');
    await settle();
    expect(r.backend.cancel).not.toHaveBeenCalled();
    expect(r.writes.map(decode).join('')).toBe('ls\x03');
  });
});
