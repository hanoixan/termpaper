import { invoke } from '@tauri-apps/api/core';
import { Terminal } from '@xterm/xterm';
import type { SceneResult } from './index';
import { sendInput } from '../../input-progress';
import type { Progress } from '../../input-progress';
import { startOutput } from '../../output-flow';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the pane may have received and not yet parsed: the Rust watermark and one read past it, with the acks' batching. */
const MAX_UNPARSED = (1 << 20) + (64 << 10) + (64 << 10);

/**
 * A real session through the app's own paths, in the release build's webview:
 * input as raw IPC bodies (write_to_pty), output through the pane's channel,
 * acknowledged as xterm parses it, a big paste queued (and its rest dropped),
 * and the session's exit. Synthetic input only: it never takes the focus.
 */
export async function sessionIo(): Promise<SceneResult> {
  const name = 'sessionIo';
  const notes: string[] = [];
  const failures: string[] = [];
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '0', top: '0', width: '700px', height: '400px', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(host);
  const terminal = new Terminal({ cols: 80, rows: 24 });
  terminal.open(host);
  const { session_id: sid } = await invoke<{ session_id: string }>('create_session', { shell: 'cmd.exe', cwd: null, paneId: null });
  let received = 0;
  let parsed = 0;
  let maxUnparsed = 0;
  let lastLength = 0;
  let tail = '';
  let exited = false;
  const decoder = new TextDecoder();
  const typed = terminal.onData((d) => void sendInput(sid, new TextEncoder().encode(d)));
  const stream = startOutput(sid, {
    output: (d) => {
      received += d.length;
      lastLength = d.length;
      maxUnparsed = Math.max(maxUnparsed, received - parsed);
      tail = (tail + decoder.decode(d, { stream: true })).slice(-8192);
      terminal.write(d);
    },
    whenParsed: (fn) => {
      const n = lastLength;
      terminal.write('', () => {
        parsed += n;
        fn();
      });
    },
    foreground: () => {},
    held: () => {},
    exit: () => {
      exited = true;
    },
  });
  const until = async (what: string, ms: number, done: () => boolean): Promise<boolean> => {
    const t0 = performance.now();
    while (!done()) {
      if (performance.now() - t0 > ms) {
        failures.push(`${what} not within ${ms} ms`);
        return false;
      }
      await sleep(20);
    }
    return true;
  };
  const type = (text: string) => sendInput(sid, new TextEncoder().encode(text));
  try {
    await until('the prompt', 6000, () => tail.includes('>'));

    // Input and output, round trip: the shell expands %OS%, so this is its output, not the echo.
    const t0 = performance.now();
    await type('echo termpaper-%OS%-ok\r');
    if (await until('the echo', 3000, () => tail.includes('termpaper-Windows_NT-ok'))) {
      notes.push(`round trip ${(performance.now() - t0).toFixed(0)} ms`);
    }

    // A flood of output, paced by the pane.
    const line = '0123456789'.repeat(7);
    const before = received;
    const t1 = performance.now();
    await type(`(for /L %i in (1,1,8000) do @echo ${line}) & echo flood-%OS%-done\r`);
    if (await until('the flood', 9000, () => tail.includes('flood-Windows_NT-done'))) {
      const s = (performance.now() - t1) / 1000;
      notes.push(`flood ${((received - before) / 1e6).toFixed(2)} MB at ${((received - before) / 1e6 / s).toFixed(2)} MB/s`);
    }
    notes.push(`most unparsed ${(maxUnparsed / 1024).toFixed(0)} KiB`);
    if (maxUnparsed > MAX_UNPARSED) failures.push(`${maxUnparsed} bytes unparsed at once`);

    // A big paste to a program that does not read it: queued at once, drained slowly, its rest dropped on cancel.
    await type('ping -n 30 127.0.0.1 >nul\r');
    await sleep(300);
    const paste = new TextEncoder().encode(`${' '.repeat(79)}\r`.repeat(2 * 1024 * 1024 / 80));
    const t2 = performance.now();
    const accepted = await sendInput(sid, paste);
    const call = performance.now() - t2;
    notes.push(`2 MiB paste accepted in ${call.toFixed(0)} ms`);
    if (call > 500) failures.push(`the paste took ${call.toFixed(0)} ms to accept`);
    await sleep(1000);
    const draining = await invoke<Progress>('pty_input_progress', { sessionId: sid });
    notes.push(`after 1 s: ${(draining.done / 1e6).toFixed(2)} of ${(accepted / 1e6).toFixed(2)} MB written`);
    if (draining.done >= accepted) failures.push('the paste had drained within a second (expected it to be still draining)');
    const dropped = await invoke<number>('cancel_pty_input', { sessionId: sid });
    const after = await invoke<Progress>('pty_input_progress', { sessionId: sid });
    notes.push(`cancel dropped ${(dropped / 1e6).toFixed(2)} MB`);
    if (dropped <= 0 || after.done + 64 * 1024 < after.accepted) failures.push(`cancel left ${after.accepted - after.done} bytes`);
  } catch (e) {
    failures.push(String(e));
  } finally {
    await invoke('close_session', { sessionId: sid }).catch(() => {});
    await until('the exit', 5000, () => exited);
    stream.dispose();
    typed.dispose();
    terminal.dispose();
    host.remove();
  }
  return { name, passed: failures.length === 0, detail: [...failures, ...notes].join('; ') };
}
