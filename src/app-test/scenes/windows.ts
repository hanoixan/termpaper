/**
 * Windows (sub-project D backlog, from the sessions audit): a renderer crash
 * recovers, closing a window that is not the last ends its shells, and a
 * saved window whose shell is gone restores with a placeholder.
 */
import { invoke } from '@tauri-apps/api/core';
import type { SceneResult } from '../../canvas/self-test/index';
import { crashRenderer, evalIn } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, closeWindow, Ctx, logMark, openWindow, waitForLog, Win, windowLabels } from '../app';

export const SIDE = { x: 1180, y: 40, width: 700, height: 500 };

interface Session {
  id: string;
  owner: string | null;
  moving: boolean;
}

export const sessions = () => invoke<Session[]>('selftest_sessions');
const alive = (pid: number) => invoke<boolean>('selftest_process_alive', { pid });

/** Starts a program in pane 0 of `w` that prints its own and its shell's process ids, then waits; the ids. */
async function startSleeper(w: Win, marker: string): Promise<{ program: number; shell: number }> {
  await w.run(0, `python -c "import os, time; print('${marker}', os.getpid(), os.getppid(), flush=True); time.sleep(600)"`);
  const m = await w.waitForBuffer(0, new RegExp(`^${marker} (\\d+) (\\d+)$`, 'm'), 20000);
  return { program: Number(m[1]), shell: Number(m[2]) };
}

/** A window's renderer crashes: it reloads with a fresh pane, its old shells end, other windows go on. */
export async function rendererCrash(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('rendererCrash');
  const w = await openWindow('crash-target', SIDE);
  const pids = await startSleeper(w, 'CRASH-PIDS');
  const before = (await sessions()).filter((s) => s.owner === 'crash-target').map((s) => s.id);
  const mark = await logMark();
  await crashRenderer('crash-target');
  await c.step('the crash is logged', () => waitForLog(/window crash-target: WebView2 process failed/, mark, 15000));
  await c.step('the page reloads and ends the sessions it had', () => waitForLog(/window crash-target reloaded: ended 1 session/, mark, 20000));
  await c.step('the window comes back with a fresh pane at its prompt', async () => {
    await until(async () => (await evalIn<boolean>('crash-target', '!!window.__termpaperTest').catch(() => false)) && (await w.panes().catch(() => [])).length === 1, 'the reloaded page', 20000, 200);
    await w.prompt(0, 20000);
  });
  const after = (await sessions()).filter((s) => s.owner === 'crash-target').map((s) => s.id);
  c.ok(after.length === 1 && !before.includes(after[0]), `sessions before ${before.join(',')}, after ${after.join(',')}`);
  await c.step('the old shell and its program end', () => until(async () => !(await alive(pids.shell)) && !(await alive(pids.program)), 'the old processes to end', 10000, 200));
  c.ok((await windowLabels()).includes('crash-target'), 'the crashed window is gone');
  // The engine's settings are the webview's: set once, still off after the reload.
  const settings = await invoke<Record<string, unknown>>('selftest_engine', { label: 'crash-target' });
  c.ok(settings.AreDefaultContextMenusEnabled === false && settings.AreBrowserAcceleratorKeysEnabled === false, `after the reload the engine has ${JSON.stringify(settings)}`);
  await w.run(0, 'echo AFTER-CRASH');
  await c.step('the reloaded window takes commands', () => w.waitForBuffer(0, /^AFTER-CRASH$/m, 10000));
  await ctx.main.run(0, 'echo MAIN-UNAFFECTED');
  await c.step('the main window goes on', () => ctx.main.waitForBuffer(0, /^MAIN-UNAFFECTED$/m, 10000));
  return c.result();
}

/** Closing a window that is not the last ends its shells (and their programs); the others go on. */
export async function closeNonLastWindow(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('closeNonLastWindow');
  const w = await openWindow('closing', SIDE);
  const pids = await startSleeper(w, 'CLOSE-PIDS');
  c.ok((await sessions()).some((s) => s.owner === 'closing'), 'the window has no session');
  await closeWindow('closing');
  await c.step('its sessions end', () => until(async () => !(await sessions()).some((s) => s.owner === 'closing'), 'no session of the closed window', 10000, 100));
  await c.step('its shell and program end', () => until(async () => !(await alive(pids.shell)) && !(await alive(pids.program)), 'the processes to end', 10000, 200));
  await ctx.main.run(0, 'echo STILL-HERE');
  await c.step('the main window goes on', () => ctx.main.waitForBuffer(0, /^STILL-HERE$/m, 10000));
  return c.result();
}

/** A saved window whose shell path is gone restores as a placeholder; Enter starts the default shell. */
export async function restoreMissingShell(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('restoreMissingShell');
  const id = crypto.randomUUID();
  const paneId = crypto.randomUUID();
  const missing = 'C:\\nope\\missing-shell.exe';
  const layout = {
    version: 1, id, bounds: { ...SIDE, maximized: false }, activeTab: 0,
    tabs: [{ shellName: 'gone', focusedPane: paneId, root: { type: 'pane', id: paneId, shell: missing, startCwd: null, cwd: null, command: null } }],
  };
  await invoke('write_config', { path: `session/${id}.json`, data: JSON.stringify(layout) });
  const w = await openWindow('restored', SIDE, `?restore=${encodeURIComponent(id)}`);
  await c.step('the pane says the shell could not start', () => w.waitForBuffer(0, /Could not start C:\\nope\\missing-shell\.exe/, 15000));
  await c.step('and offers Enter', () => w.waitForBuffer(0, /Enter: start the default shell/, 5000));
  c.ok((await w.panes())[0]?.failed === true, 'the pane is not a placeholder');
  await w.focus(0);
  await w.input.key('Enter');
  await c.step('Enter starts the default shell', () => until(async () => {
    const [pane] = await w.panes();
    return pane && !pane.failed && /[A-Za-z]:\\[^\n]*>\s*$/.test((await w.text(0)).trimEnd());
  }, 'a live pane at a prompt', 20000, 100));
  await closeWindow('restored');
  return c.result();
}
