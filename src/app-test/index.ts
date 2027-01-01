/**
 * `--self-test app`: the real app, real windows and real shells, driven by
 * trusted DevTools input, in a scratch profile. It boots as a normal launch
 * does (main.ts), then the main window runs the scenes, each from one fresh
 * tab in one window, and writes the report as the canvas suite does.
 *
 * Nothing takes the focus: every window opens unfocused, input never goes
 * through the OS, and the foreground window is checked after every scene.
 */
import { invoke } from '../invoke';
import { availableMonitors, getCurrentWindow } from '@tauri-apps/api/window';
import type { TabManager } from '../tab-manager';
import { foregroundWatch, runScenes, unexpectedViolations, watchCspViolations } from '../harness/runner';
import type { Scene, SceneResult } from '../harness/runner';
import { updateSetting } from '../settings';
import { Ctx, layoutWindows, MAIN_BOUNDS, resetApp, setRepositoryRoot, Win } from './app';
import { installProbe } from './probe';
import { selectScenes } from './select';
import { frameCannotInvoke } from './scenes/gating';
import { ctrlAC, ctrlAPython, typingInShell } from './scenes/typing';
import { tabClicks } from './scenes/tab-clicks';
import { windowGuard } from './scenes/window-guard';
import { noBrowserSurface } from './scenes/surface';
import { backgroundPage } from './scenes/background-page';
import { paneGear, paneRightClick } from './scenes/pane-gear';
import { bigPaste, vimAfterPaste } from './scenes/paste';
import { catUnterminated, dividerDuringOutput, manyTabs, minimizedBuild, paneLifecycleHeap, shorterThenType, typingDuringFlood, windowShrinkThenType } from './scenes/output';
import { contentLayersSpike } from './scenes/content-layers';
import { canvasDrop, clickCalc, clickEdit, clickPaint, fileDrop, firstFocus, focusByHand, underText } from './scenes/content';
import { closeNonLastWindow, rendererCrash, restoreMissingShell } from './scenes/windows';
import { consentCarried, consentHeldCarried, tabOntoOverlap, tabOntoWindow, tearOff3Pane, tearOffDuringOutput } from './scenes/tabs';
import { uiSnapshots } from './scenes/snapshots';
import { consentHeldAllow, consentHeldBanner, consentHeldDeny, consentHeldFlood } from './scenes/consent';
import { edgeSplit } from './scenes/edge-split';
import { maximizeFocusedPane } from './scenes/maximize';
import { activityGlyph } from './scenes/activity-glyph';
import { scrollBar } from './scenes/scroll-bar';
import { memoryFootprint, splitWheel } from './scenes/split-wheel';
import { settingsPanel } from './scenes/settings';
import { windowChrome } from './scenes/chrome';
import { windowFrame } from './scenes/frame';
import { paneSettings } from './scenes/pane-settings';
import { heldEnterWsl } from './scenes/held-enter';
import { frontendLog } from './scenes/log';
import { spawnW } from './scenes/spawn';
import { launchButtons, noLaunchElsewhere, restoreLastState, windowSetDelete, windowSetLoad, windowSetLoadAtOnce, windowSetUpdate, lastCommandFromHistory } from './scenes/window-sets';
import { describeError, log } from '../log';

export { installProbe } from './probe';

const APP_SUITE = 'app';

interface AppScene {
  name: string;
  run: (ctx: Ctx) => Promise<SceneResult>;
  timeoutMs?: number;
  /** The app's document reports policy violations in it, which the scene checks itself. */
  expectsViolations?: boolean;
}

/** The scenes, in order. Each starts from one window with one fresh cmd.exe tab, and is reset after. */
const APP_SCENES: AppScene[] = [
  // Opt-in (a snapshot folder: scripts/self-test.ps1 -Snapshots <folder>). First, so it starts from the
  // same state whether it runs alone or with the others.
  { name: 'uiSnapshots', run: uiSnapshots, timeoutMs: 300000 },
  { name: 'frameCannotInvoke', run: frameCannotInvoke },
  { name: 'frontendLog', run: frontendLog, timeoutMs: 60000 },
  { name: 'typingInShell', run: typingInShell },
  { name: 'tabClicks', run: tabClicks, timeoutMs: 60000 },
  { name: 'windowGuard', run: windowGuard, timeoutMs: 60000 },
  { name: 'noBrowserSurface', run: noBrowserSurface, timeoutMs: 120000 },
  { name: 'backgroundPage', run: backgroundPage, timeoutMs: 120000, expectsViolations: true },
  { name: 'paneRightClick', run: paneRightClick, timeoutMs: 90000 },
  { name: 'paneGear', run: paneGear, timeoutMs: 120000 },
  { name: 'ctrlAPython', run: ctrlAPython, timeoutMs: 60000 },
  { name: 'ctrlAC', run: ctrlAC, timeoutMs: 60000 },
  { name: 'bigPaste', run: bigPaste, timeoutMs: 120000 },
  { name: 'vimAfterPaste', run: vimAfterPaste, timeoutMs: 90000 },
  { name: 'typingDuringFlood', run: typingDuringFlood, timeoutMs: 60000 },
  { name: 'dividerDuringOutput', run: dividerDuringOutput, timeoutMs: 60000 },
  { name: 'edgeSplit', run: edgeSplit, timeoutMs: 120000 },
  { name: 'maximizeFocusedPane', run: maximizeFocusedPane, timeoutMs: 90000 },
  { name: 'activityGlyph', run: activityGlyph, timeoutMs: 90000 },
  { name: 'scrollBar', run: scrollBar, timeoutMs: 60000 },
  { name: 'splitWheel', run: splitWheel, timeoutMs: 120000 },
  { name: 'memoryFootprint', run: memoryFootprint, timeoutMs: 180000 },
  { name: 'settingsPanel', run: settingsPanel, timeoutMs: 60000 },
  { name: 'windowChrome', run: windowChrome },
  { name: 'windowFrame', run: windowFrame, timeoutMs: 60000 },
  { name: 'paneSettings', run: paneSettings, timeoutMs: 120000 },
  { name: 'heldEnterWsl', run: heldEnterWsl, timeoutMs: 90000 },
  { name: 'shorterThenType', run: shorterThenType, timeoutMs: 60000 },
  { name: 'windowShrinkThenType', run: windowShrinkThenType, timeoutMs: 60000 },
  { name: 'catUnterminated', run: catUnterminated },
  { name: 'clickCalc', run: clickCalc, timeoutMs: 60000 },
  { name: 'clickEdit', run: clickEdit, timeoutMs: 60000 },
  { name: 'clickPaint', run: clickPaint, timeoutMs: 60000 },
  { name: 'firstFocus', run: firstFocus, timeoutMs: 90000 },
  { name: 'focusByHand', run: focusByHand, timeoutMs: 90000 },
  { name: 'underText', run: underText, timeoutMs: 90000 },
  { name: 'contentLayersSpike', run: contentLayersSpike, timeoutMs: 180000 },
  { name: 'fileDrop', run: fileDrop, timeoutMs: 300000 },
  { name: 'canvasDrop', run: canvasDrop, timeoutMs: 60000 },
  { name: 'manyTabs', run: manyTabs, timeoutMs: 180000 },
  { name: 'paneLifecycleHeap', run: paneLifecycleHeap, timeoutMs: 240000 },
  { name: 'minimizedBuild', run: minimizedBuild, timeoutMs: 240000 },
  { name: 'rendererCrash', run: rendererCrash, timeoutMs: 90000 },
  { name: 'closeNonLastWindow', run: closeNonLastWindow, timeoutMs: 60000 },
  { name: 'restoreMissingShell', run: restoreMissingShell, timeoutMs: 60000 },
  { name: 'launchButtons', run: launchButtons, timeoutMs: 90000 },
  { name: 'noLaunchElsewhere', run: noLaunchElsewhere, timeoutMs: 60000 },
  { name: 'windowSetUpdate', run: windowSetUpdate, timeoutMs: 120000 },
  { name: 'windowSetLoad', run: windowSetLoad, timeoutMs: 180000 },
  { name: 'windowSetLoadAtOnce', run: windowSetLoadAtOnce, timeoutMs: 90000 },
  { name: 'windowSetDelete', run: windowSetDelete, timeoutMs: 60000 },
  { name: 'restoreLastState', run: restoreLastState, timeoutMs: 120000 },
  { name: 'lastCommandFromHistory', run: lastCommandFromHistory, timeoutMs: 120000 },
  { name: 'spawnW', run: spawnW, timeoutMs: 90000 },
  { name: 'tearOff3Pane', run: tearOff3Pane, timeoutMs: 90000 },
  { name: 'tabOntoWindow', run: tabOntoWindow, timeoutMs: 60000 },
  { name: 'tabOntoOverlap', run: tabOntoOverlap, timeoutMs: 60000 },
  { name: 'tearOffDuringOutput', run: tearOffDuringOutput, timeoutMs: 90000 },
  { name: 'consentCarried', run: consentCarried, timeoutMs: 90000 },
  { name: 'consentHeldAllow', run: consentHeldAllow, timeoutMs: 60000 },
  { name: 'consentHeldDeny', run: consentHeldDeny, timeoutMs: 60000 },
  { name: 'consentHeldFlood', run: consentHeldFlood, timeoutMs: 180000 },
  { name: 'consentHeldBanner', run: consentHeldBanner, timeoutMs: 60000 },
  { name: 'consentHeldCarried', run: consentHeldCarried, timeoutMs: 90000 },
];

const APP_SCENE_TIMEOUT_MS = 45000;

/** Runs the suite from the main window, writes the report and exits (finish_self_test). */
export async function runAppSuite(tm: TabManager): Promise<void> {
  const violations = watchCspViolations(document);
  let report: string;
  let passed = false;
  try {
    const probe = await installProbe(tm);
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    await layoutWindows();
    await invoke('selftest_place', {
      label: null, x: Math.round(MAIN_BOUNDS.x * scale), y: Math.round(MAIN_BOUNDS.y * scale),
      width: Math.round(MAIN_BOUNDS.width * scale), height: Math.round(MAIN_BOUNDS.height * scale),
    });
    // Content shows without the consent bar, except in the scenes about it.
    updateSetting('allowPageContent', 'always');
    const profile = await invoke<string>('selftest_profile');
    setRepositoryRoot(await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_ROOT' }));
    const ctx: Ctx = { tm, main: new Win(null, probe), files: `${profile}\\files` };
    await resetApp(ctx);
    const monitors = (await availableMonitors().catch(() => [])).map((m) => `${m.size.width}x${m.size.height}@${m.scaleFactor}`);
    const watch = foregroundWatch();
    const chosen = selectScenes(APP_SCENES, await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_SCENES' }));
    // The window's warnings and errors, so a failed scene's report says what the app said meanwhile.
    const said: string[] = [];
    for (const level of ['warn', 'error'] as const) {
      const original = log[level];
      log[level] = (source: string, ...parts: unknown[]) => {
        said.push(`[${source}] ${parts.map(describeError).join(' ')}`.slice(0, 300));
        if (said.length > 200) said.shift();
        original(source, ...parts);
      };
    }
    const scenes: Scene[] = chosen.map((s) => ({
      name: s.name,
      timeoutMs: s.timeoutMs,
      expectsViolations: s.expectsViolations,
      run: async () => {
        said.length = 0;
        const result = await s.run(ctx);
        if (!result.passed && said.length) result.detail += `; the window said: ${said.slice(-6).join(' | ')}`;
        return result;
      },
    }));
    const run = await runScenes(scenes, APP_SCENE_TIMEOUT_MS, async (name) => {
      const problem = await watch.after(name);
      await resetApp(ctx).catch((e) => log.warn('self-test', `reset after ${name} failed:`, e));
      updateSetting('allowPageContent', 'always');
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
    log.error('self-test', 'finish_self_test failed:', err);
    await invoke('finish_self_test', { report: '', passed: false }).catch(() => getCurrentWindow().destroy());
  });
}
