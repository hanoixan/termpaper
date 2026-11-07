/**
 * `termpaper -W` from a pane (Windows, where there is no -w): a window opens, unfocused as every
 * window of a self-test run, whose pane runs the command in the caller's folder with the caller's
 * environment, and the caller's prompt is back at once. The pane then follows the pane rule: a
 * nonzero exit keeps it with a notice, exit 0 closes it, and its window with it.
 *
 * The caller reaches this run's app, not the user's: its pane has TERMPAPER_PROFILE, the run's
 * profile, whose channel is the run's own (src-tauri/src/spawn/channel.rs).
 */
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import { evalIn } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, closeWindow, Ctx, Win, windowLabels, writeFile } from '../app';

const SPAWNED = 'termpaper-spawn-';

/** A window `termpaper -W` opened that is not in `before`, once its page is up. */
async function newSpawnedWindow(before: string[]): Promise<string> {
  const label = await until(
    async () => (await windowLabels()).find((l) => l.startsWith(SPAWNED) && !before.includes(l)) ?? null,
    'a window for termpaper -W', 20000, 100,
  );
  await until(() => evalIn<boolean>(label, '!!window.__termpaperTest').catch(() => false), `window ${label} to load`, 20000, 100);
  return label;
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function spawnW(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('spawnW');
  const exe = await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_EXE' });
  if (!exe) return c.skip('TERMPAPER_SELFTEST_EXE is not set (scripts/self-test.ps1 sets it)');
  const folder = (await writeFile('spawn-here.txt', '')).replace(/\\[^\\]+$/, '');
  const probe = `SPAWN-${Math.random().toString(36).slice(2, 10)}`;
  // Never an app of its own: with no listener, the caller fails rather than start one (which,
  // not a self-test run, would take the focus).
  await ctx.main.run(0, `cd /d "${folder}" & set TP_SPAWN_PROBE=${probe}& set TERMPAPER_SPAWN_NO_START=1`);
  await ctx.main.prompt(0);

  // A command that stays a while (the caller's prompt is back meanwhile), then exits 3.
  let before = await windowLabels();
  await ctx.main.run(0, `"${exe}" -W "set TP_SPAWN_PROBE & cd & ping -n 4 127.0.0.1 >nul & exit 3" & echo SPAWN-RETURNED`);
  const label = await c.step('a window opens', () => newSpawnedWindow(before));
  await c.step('the caller is back at once', () => ctx.main.waitForBuffer(0, /^SPAWN-RETURNED$/m, 15000));
  if (!label) return c.result();
  const w = new Win(label);
  c.ok(!(await evalIn<boolean>(label, "!!document.querySelector('.launch-overlay')")), 'a termpaper -W window shows the launch window');
  await c.step('its pane has the caller\'s environment', () => w.waitForBuffer(0, new RegExp(`^TP_SPAWN_PROBE=${probe}$`, 'm'), 15000));
  await c.step('and the caller\'s folder', () => w.waitForBuffer(0, new RegExp(`^${escaped(folder)}$`, 'mi'), 5000));
  await c.step('a nonzero exit keeps the pane, saying so', () => w.waitForBuffer(0, /\[Process exited with code 3\]/, 20000));
  c.ok((await w.panes()).length === 1, 'the window has one pane');
  await closeWindow(label);

  // Exit 0: the pane closes, and its window, the last pane gone.
  before = await windowLabels();
  await ctx.main.run(0, `"${exe}" -W "ping -n 3 127.0.0.1 >nul"`);
  const second = await c.step('a second window opens', () => newSpawnedWindow(before));
  if (second) {
    await c.step('and closes itself once its command exits 0', () => until(async () => !(await windowLabels()).includes(second), `window ${second} to close`, 20000, 100));
  }
  return c.result();
}
