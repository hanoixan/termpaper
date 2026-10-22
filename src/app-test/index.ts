/**
 * `--self-test app`: the real app, real windows and real shells, driven by
 * trusted DevTools input, in a scratch profile. It boots as a normal launch
 * does (main.ts), then the main window runs the scenes, each from one fresh
 * tab in one window, and writes the report as the canvas suite does.
 *
 * Nothing takes the focus: every window opens unfocused, input never goes
 * through the OS, and the foreground window is checked after every scene.
 */
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { availableMonitors } from '@tauri-apps/api/window';
import type { TabManager } from '../tab-manager';
import { foregroundWatch, runScenes, unexpectedViolations, watchCspViolations } from '../canvas/self-test/index';
import type { Scene, SceneResult } from '../canvas/self-test/index';
import { updateSetting } from '../settings';
import { Ctx, MAIN_BOUNDS, resetApp, Win } from './app';
import { installProbe } from './probe';
import { frameCannotInvoke } from './scenes/gating';
import { ctrlAC, ctrlAPython, typingInShell } from './scenes/typing';

export { installProbe } from './probe';

export const APP_SUITE = 'app';

interface AppScene {
  name: string;
  run: (ctx: Ctx) => Promise<SceneResult>;
  timeoutMs?: number;
}

/** The scenes, in order. Each starts from one window with one fresh cmd.exe tab, and is reset after. */
export const APP_SCENES: AppScene[] = [
  { name: 'frameCannotInvoke', run: frameCannotInvoke },
  { name: 'typingInShell', run: typingInShell },
  { name: 'ctrlAPython', run: ctrlAPython, timeoutMs: 60000 },
  { name: 'ctrlAC', run: ctrlAC, timeoutMs: 60000 },
];


const APP_SCENE_TIMEOUT_MS = 45000;

/** Runs the suite from the main window, writes the report and exits (finish_self_test). */
export async function runAppSuite(tm: TabManager): Promise<void> {
  const violations = watchCspViolations(document);
  let report: string;
  let passed = false;
  try {
    const probe = installProbe(tm);
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    await invoke('selftest_place', {
      label: null, x: Math.round(MAIN_BOUNDS.x * scale), y: Math.round(MAIN_BOUNDS.y * scale),
      width: Math.round(MAIN_BOUNDS.width * scale), height: Math.round(MAIN_BOUNDS.height * scale),
    });
    // Content shows without the consent bar, except in the scenes about it.
    updateSetting('alwaysAllowContent', true);
    const profile = await invoke<string>('selftest_profile');
    const ctx: Ctx = { tm, main: new Win(null, probe), files: `${profile}\\files` };
    await resetApp(ctx);
    const monitors = (await availableMonitors().catch(() => [])).map((m) => `${m.size.width}x${m.size.height}@${m.scaleFactor}`);
    const watch = foregroundWatch();
    const scenes: Scene[] = APP_SCENES.map((s) => ({ name: s.name, timeoutMs: s.timeoutMs, run: () => s.run(ctx) }));
    const run = await runScenes(scenes, APP_SCENE_TIMEOUT_MS, async (name) => {
      const problem = await watch.after(name);
      await resetApp(ctx).catch((e) => console.warn(`[self-test] reset after ${name}: ${e}`));
      updateSetting('alwaysAllowContent', true);
      return problem;
    });
    const cspViolations = violations();
    const unexpectedCspViolations = unexpectedViolations(cspViolations, scenes);
    passed = run.passed && unexpectedCspViolations.length === 0;
    report = JSON.stringify({
      suite: APP_SUITE, passed, foreground: watch.summary(), environment: { profile, scale, monitors },
      results: run.results, cspViolations, unexpectedCspViolations,
    }, null, 2);
  } catch (err) {
    report = JSON.stringify({ suite: APP_SUITE, passed: false, error: String(err), results: [] }, null, 2);
  }
  console.log(report);
  await invoke('finish_self_test', { report, passed }).catch(async (err) => {
    console.error(`finish_self_test failed: ${err}`);
    await invoke('finish_self_test', { report: '', passed: false }).catch(() => getCurrentWindow().destroy());
  });
}
