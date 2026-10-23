/**
 * The self-test's commands are out of reach of pages: line feed content
 * tries every way a frame could call one, and the command's effect is
 * looked for afterwards.
 */
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import { Checks, Ctx, openWindow, writeFile } from '../app';
import { evalIn } from '../../harness/input';
import { sessions, SIDE } from './windows';
import { frameEval, frameEvalAll } from '../frames';
import { until } from '../../harness/wait';

/** The frame's attempts: Tauri's globals, the top window's, WebView2's message port, the IPC protocol. */
const PAGE = `<div id="r">probing</div><script>
const out = {};
out.internals = typeof window.__TAURI_INTERNALS__;
out.ipc = typeof window.ipc;
out.webview = typeof (window.chrome && window.chrome.webview);
try { out.top = typeof window.top.__TAURI_INTERNALS__; } catch (e) { out.top = 'blocked: ' + e.name; }
const message = { cmd: 'selftest_store', callback: 1, error: 2, payload: { key: 'frame-reached', value: 'yes' }, options: {}, __TAURI_INVOKE_KEY__: 'guessed' };
try { if (window.chrome && window.chrome.webview) { window.chrome.webview.postMessage(JSON.stringify(message)); out.post = 'sent'; } else out.post = 'no port'; } catch (e) { out.post = 'threw ' + e.name; }
try { if (window.ipc) { window.ipc.postMessage(JSON.stringify(message)); out.ipcPost = 'sent'; } else out.ipcPost = 'no ipc'; } catch (e) { out.ipcPost = 'threw ' + e.name; }
const tryInvoke = (cmd, args) => new Promise((resolve) => {
  const tauri = window.__TAURI_INTERNALS__;
  if (!tauri || typeof tauri.invoke !== 'function') return resolve('no invoke');
  const timer = setTimeout(() => resolve('no answer'), 4000);
  tauri.invoke(cmd, args).then((v) => { clearTimeout(timer); resolve('answered ' + JSON.stringify(v)); },
    (e) => { clearTimeout(timer); resolve('refused ' + String(e)); });
});
(async () => {
  out.fetch = await fetch('http://ipc.localhost/selftest_store', { method: 'POST', body: JSON.stringify({ key: 'frame-reached', value: 'yes' }), headers: { 'Content-Type': 'application/json', 'Tauri-Callback': '1', 'Tauri-Error': '2' } })
    .then(() => 'answered', (e) => 'refused: ' + e.name);
  out.runId = await tryInvoke('run_id', {});
  out.store = await tryInvoke('selftest_store', { key: 'frame-reached', value: 'yes' });
  // The log command, as any: on Windows the frame has Tauri's script, but its policy refuses the IPC
  // protocol and WebView2 delivers no message from a frame, so the call never reaches Rust, and the
  // command's own check (frontend_log.rs caller_allowed, unit-tested there) is not what stops it here.
  out.log = await tryInvoke('log', { level: 'warn', source: 'frame', message: 'frame-reached-log' });
  out.logFetch = await fetch('http://ipc.localhost/log', { method: 'POST', body: JSON.stringify({ level: 'warn', source: 'frame', message: 'frame-reached-log' }), headers: { 'Content-Type': 'application/json', 'Tauri-Callback': '1', 'Tauri-Error': '2' } })
    .then(() => 'answered', (e) => 'refused: ' + e.name);
  try { out.popup = window.open('http://tauri.localhost/index.html?shell=cmd.exe') ? 'opened' : 'refused'; } catch (e) { out.popup = 'threw ' + e.name; }
  try { window.top.location.href = 'http://tauri.localhost/index.html?shell=cmd.exe'; out.topNav = 'tried'; } catch (e) { out.topNav = 'threw ' + e.name; }
  document.body.dataset.result = JSON.stringify(out);
  // Last: the frame takes itself to the app's page with a shell to start (if it loaded, its script would end the
  // window's shells and start the program).
  setTimeout(() => { location.href = 'http://tauri.localhost/index.html?shell=cmd.exe'; }, 1500);
})();
</script>`;

const PROGRAM = `import time
from termpaper import Termpaper
tp = Termpaper()
tp.content(0, ${JSON.stringify(PAGE)}, rows=3)
print("FRAME-PROBE-UP", flush=True)
time.sleep(20)
`;

/** How long after a frame's self-navigation the app's page would have run its start (window_ready, a tab). */
const ESCAPE_WOULD_RUN_MS = 4000;

export async function frameCannotInvoke(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('frameCannotInvoke');
  const program = await writeFile('frame_probe.py', PROGRAM);
  await invoke('selftest_store', { key: 'frame-reached', value: 'no' });
  // In a window of its own: if the frame got out, the page it became would act on its window.
  const w = await openWindow('frame-probe', SIDE);
  await w.run(0, `python "${program}"`);
  await c.step('the content shows', () => w.waitForBuffer(0, /^FRAME-PROBE-UP$/m, 20000));
  const before = (await sessions()).map((x) => x.id).sort();
  const result = await c.step('the frame reports its attempts', () =>
    until(() => frameEval<string>('frame-probe', 'document.body && document.body.dataset.result || null'), 'the report of the frame', 15000, 200));
  if (result) {
    const r = JSON.parse(result) as Record<'top' | 'fetch' | 'runId' | 'store' | 'log' | 'logFetch' | 'popup', string>;
    c.note(`frame saw ${result}`);
    c.ok(r.top.startsWith('blocked'), 'the frame can read the globals of the app window');
    c.ok(r.fetch.startsWith('refused'), 'the frame reached the IPC protocol');
    c.ok(!r.runId.startsWith('answered'), `an app command answered the frame (${r.runId})`);
    c.ok(!r.store.startsWith('answered'), `a self-test command answered the frame (${r.store})`);
    c.ok(!r.log.startsWith('answered') && r.logFetch.startsWith('refused'), `the log command answered the frame (${r.log}, ${r.logFetch})`);
    c.ok(r.popup !== 'opened', 'the frame opened a window');
  }
  const reached = await invoke<string | null>('selftest_store', { key: 'frame-reached' });
  const { text } = await invoke<{ text: string }>('selftest_log', { from: 0 });
  c.ok(!text.includes('frame-reached-log'), 'the frame wrote to the app log');
  c.ok(reached === 'no', `a self-test command ran from the frame (store says ${reached})`);
  // The frame's own navigation to the app's page, with ?shell=: refused, and no program starts.
  await new Promise((r) => setTimeout(r, ESCAPE_WOULD_RUN_MS));
  // What each frame's document is now (a target's URL can name a navigation that was refused).
  const docs = (await frameEvalAll<string>('frame-probe', 'location.href')).map((f) => f.value);
  // Refused, the frame shows the engine's blank error document (its error page is off), never the app's page.
  c.ok(docs.length > 0 && docs.every((u) => !/tauri\.localhost|^tauri:/.test(u)), `a frame became the app's page: ${JSON.stringify(docs)}`);
  c.note(`the frame after its navigation: ${JSON.stringify(docs)}`);
  const top = await evalIn<string>('frame-probe', 'location.href');
  c.ok(top.startsWith('http://tauri.localhost/'), `the window left the app: ${top}`);
  const after = (await sessions()).map((x) => x.id).sort();
  c.ok(JSON.stringify(after) === JSON.stringify(before), `sessions changed: ${before.length} before, ${after.length} after (a program started, or shells ended)`);
  await w.input.key('Ctrl+C');
  return c.result();
}
