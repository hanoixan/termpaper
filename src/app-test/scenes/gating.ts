/**
 * The self-test's commands are out of reach of pages: line feed content
 * tries every way a frame could call one, and the command's effect is
 * looked for afterwards.
 */
import { invoke } from '@tauri-apps/api/core';
import type { SceneResult } from '../../canvas/self-test/index';
import { Checks, Ctx, newTab, writeFile } from '../app';
import { frameEval } from '../frames';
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
  document.body.dataset.result = JSON.stringify(out);
})();
</script>`;

const PROGRAM = `import time
from termpaper import Termpaper
tp = Termpaper()
tp.content(0, ${JSON.stringify(PAGE)}, rows=3)
print("FRAME-PROBE-UP", flush=True)
time.sleep(20)
`;

export async function frameCannotInvoke(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('frameCannotInvoke');
  const program = await writeFile('frame_probe.py', PROGRAM);
  await invoke('selftest_store', { key: 'frame-reached', value: 'no' });
  await newTab(ctx);
  const w = ctx.main;
  await w.run(0, `python "${program}"`);
  await c.step('the content shows', () => w.waitForBuffer(0, /^FRAME-PROBE-UP$/m, 20000));
  const result = await c.step('the frame reports its attempts', () =>
    until(() => frameEval<string>(null, 'document.body && document.body.dataset.result || null'), 'the frame\'s report', 10000, 200));
  if (result) {
    const r = JSON.parse(result) as Record<string, string>;
    c.note(`frame saw ${result}`);
    c.ok(r.top.startsWith('blocked'), 'the frame can read the app window\'s globals');
    c.ok(r.fetch.startsWith('refused'), 'the frame reached the IPC protocol');
    c.ok(!r.runId.startsWith('answered'), `an app command answered the frame (${r.runId})`);
    c.ok(!r.store.startsWith('answered'), `a self-test command answered the frame (${r.store})`);
  }
  const reached = await invoke<string | null>('selftest_store', { key: 'frame-reached' });
  c.ok(reached === 'no', `a self-test command ran from the frame (store says ${reached})`);
  await w.input.key('Ctrl+C');
  return c.result();
}
