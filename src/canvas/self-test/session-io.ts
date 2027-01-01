import { invoke } from '../../invoke';
import { Terminal } from '@xterm/xterm';
import type { SceneResult } from '../../harness/runner';
import { PaneInput, sessionInput } from '../../input-progress';
import type { Progress } from '../../input-progress';
import { show, SW } from '../../harness/input';
import { ACK_BATCH_BYTES, OUTPUT_HIGH_WATER, READ_CHUNK, startOutput } from '../../output-flow';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the pane may have received and not yet parsed: the Rust watermark and one read past it, with the acks' batching. */
const MAX_UNPARSED = OUTPUT_HIGH_WATER + READ_CHUNK + ACK_BATCH_BYTES;

/** After this, a draining paste's strip shows (PROGRESS_AFTER_MS and a poll). */
const PROGRESS_SHOWS_BY = 1400;
/** The paste that must still be draining by PROGRESS_SHOWS_BY: its MiB. */
const PASTE_MIB = 8;

/**
 * How long a flood of 8000 lines may take. cmd.exe's own `for /L` echo is the bottleneck (about 0.6 MB/s,
 * some 3 s), and on a busy CI runner it took over 9 s: neither scene asserts a rate against the clock.
 */
const FLOOD_MS = 30000;

/** The scenes' own limits (runner.ts), past their floods' waits; exported for index.ts. */
export const SESSION_IO_TIMEOUT_MS = 60000;
export const MINIMIZED_TIMEOUT_MS = 90000;

/** A real cmd.exe session in an unseen pane, through the app's own input and output paths. */
async function openSession() {
  const failures: string[] = [];
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '0', top: '0', width: '700px', height: '400px', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(host);
  const terminal = new Terminal({ cols: 80, rows: 24 });
  terminal.open(host);
  const { session_id: sid } = await invoke<{ session_id: string }>('create_session', { shell: 'cmd.exe', cwd: null, paneId: null });
  const input = new PaneInput(host, sessionInput(sid));
  const s = { received: 0, parsed: 0, maxUnparsed: 0, tail: '', exited: false };
  let lastLength = 0;
  const decoder = new TextDecoder();
  const typed = terminal.onData((d) => input.send(d));
  const stream = startOutput(sid, {
    output: (d) => {
      s.received += d.length;
      lastLength = d.length;
      s.maxUnparsed = Math.max(s.maxUnparsed, s.received - s.parsed);
      s.tail = (s.tail + decoder.decode(d, { stream: true })).slice(-8192);
      terminal.write(d);
    },
    whenParsed: (fn) => {
      const n = lastLength;
      terminal.write('', () => {
        s.parsed += n;
        fn();
      });
    },
    foreground: () => {},
    held: () => {},
    exit: () => {
      s.exited = true;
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
  let floods = 0;
  /** Floods `lines` lines of output; its rate in MB/s, null if it did not finish. */
  const flood = async (lines: number, ms: number): Promise<{ mb: number; rate: number } | null> => {
    const marker = `flood${++floods}-%OS%-done`;
    const before = s.received;
    const t0 = performance.now();
    input.send(`(for /L %i in (1,1,${lines}) do @echo ${'0123456789'.repeat(7)}) & echo ${marker}\r`);
    if (!(await until(`flood ${floods}`, ms, () => s.tail.includes(marker.replace('%OS%', 'Windows_NT'))))) return null;
    const mb = (s.received - before) / 1e6;
    return { mb, rate: mb / ((performance.now() - t0) / 1000) };
  };
  const close = async () => {
    await invoke('close_session', { sessionId: sid }).catch(() => {});
    await until('the exit', 5000, () => s.exited);
    input.dispose();
    stream.dispose();
    typed.dispose();
    terminal.dispose();
    host.remove();
  };
  return { sid, host, input, s, failures, until, flood, close };
}

/**
 * A real session through the app's own paths, in the release build's webview:
 * input through the pane's PaneInput as raw IPC bodies (write_to_pty), output
 * through the pane's channel, acknowledged as xterm parses it, a big paste
 * queued, its progress shown, and its rest dropped by Esc; then the session's
 * exit. Synthetic input only: it never takes the focus.
 */
export async function sessionIo(): Promise<SceneResult> {
  const notes: string[] = [];
  const t = await openSession();
  try {
    await t.until('the prompt', 6000, () => t.s.tail.includes('>'));

    // Round trip: the shell expands %OS%, so this is its output, not the echo.
    const t0 = performance.now();
    t.input.send('echo termpaper-%OS%-ok\r');
    if (await t.until('the echo', 3000, () => t.s.tail.includes('termpaper-Windows_NT-ok'))) notes.push(`round trip ${(performance.now() - t0).toFixed(0)} ms`);

    const f = await t.flood(8000, FLOOD_MS);
    if (f) notes.push(`flood ${f.mb.toFixed(2)} MB at ${f.rate.toFixed(2)} MB/s`);
    notes.push(`most unparsed ${(t.s.maxUnparsed / 1024).toFixed(0)} KiB`);
    if (t.s.maxUnparsed > MAX_UNPARSED) t.failures.push(`${t.s.maxUnparsed} bytes unparsed at once`);

    // A big paste to a program that does not read it: it drains slowly, the strip shows, Esc drops the rest.
    // Until cmd.exe runs the line, it reads the paste itself, which drained before the strip could show
    // (CI, even after 1.5 s). Its echo (%OS% expanded: cmd's output, not the line typed) says it is running
    // it, and it reads nothing more until ping ends.
    t.input.send('echo paste-wait-%OS% & ping -n 30 127.0.0.1 >nul\r');
    await t.until('cmd running the ping line', 10000, () => t.s.tail.includes('paste-wait-Windows_NT'));
    const t2 = performance.now();
    // Big enough to still be draining when the strip is looked for, on any runner: 2 MiB drained within
    // PROGRESS_SHOWS_BY on a CI runner (no strip: right for a paste that short), half of it here.
    t.input.send(`${' '.repeat(79)}\r`.repeat((PASTE_MIB * 1024 * 1024) / 80));
    notes.push(`${PASTE_MIB} MiB paste handed over in ${(performance.now() - t2).toFixed(0)} ms`);
    await sleep(PROGRESS_SHOWS_BY);
    const strip = t.host.querySelector('.input-progress')?.textContent ?? null;
    notes.push(`strip: ${strip}`);
    if (!strip?.startsWith('Sending input:')) t.failures.push('no progress strip while the paste drained');
    const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    if (!t.input.handleKey(esc)) t.failures.push('Esc was not taken for the paste');
    await sleep(200);
    const after = await invoke<Progress>('pty_input_progress', { sessionId: t.sid });
    if (after.done + 64 * 1024 < after.accepted) t.failures.push(`Esc left ${after.accepted - after.done} bytes`);
    if (t.host.querySelector('.input-progress')) t.failures.push('the strip stayed after Esc');
  } catch (e) {
    t.failures.push(String(e));
  } finally {
    await t.close();
  }
  return { name: 'sessionIo', passed: t.failures.length === 0, detail: [...t.failures, ...notes].join('; ') };
}

/**
 * Output keeps its pace while the window is minimized: panes acknowledge
 * output as xterm parses it, and a throttled hidden page would stall the
 * program. Minimized without activating any window (it never takes the
 * focus), and left so: run last.
 */
export async function minimizedKeepsPace(): Promise<SceneResult> {
  const notes: string[] = [];
  const t = await openSession();
  try {
    await t.until('the prompt', 6000, () => t.s.tail.includes('>'));
    const shown = await t.flood(8000, FLOOD_MS);
    await show(null, SW.SHOWMINNOACTIVE);
    await sleep(500);
    notes.push(`minimized: document.hidden ${document.hidden} (${document.visibilityState})`);
    const hidden = await t.flood(8000, FLOOD_MS);
    if (shown && hidden) {
      notes.push(`shown ${shown.rate.toFixed(2)} MB/s, minimized ${hidden.rate.toFixed(2)} MB/s`);
      if (hidden.rate < shown.rate / 2) t.failures.push('output slowed while minimized');
    }
  } catch (e) {
    t.failures.push(String(e));
  } finally {
    await t.close();
  }
  return { name: 'minimizedKeepsPace', passed: t.failures.length === 0, detail: [...t.failures, ...notes].join('; ') };
}
