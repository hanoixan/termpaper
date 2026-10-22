import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { emulateFocus, foregroundProblem } from '../../harness/input';
import { probeFrameTransport } from './probe';
import { webglSmoke } from './smoke';
import { seams } from './seams';
import { liveAndFrozen, splitKeepsCanvasLive } from './live';
import { navigationBlocked } from './isolation';
import { selectionOverTexture } from './overlay';
import { textureAlpha, texelClamp } from './textures';
import { transparentBackground } from './background';
import { tint, glyphBleed, noForeground, animatedGlyphs } from './tint';
import { animateLive, imageMaskDry, imageMaskLive, selectCopyLive } from './scripts';
import { blobImage, blobVideo, drawHtml } from './pages';
import { gzipBombScene } from './gzip-bomb';
import { pointerInput } from './pointer';
import { audioBlocked, audioUnlock } from './audio';
import { exampleBanner, examplePlayer, exampleTiles, exampleViewer } from './examples';
import { pageCannotTakeFocus } from './focus';
import { minimizedKeepsPace, sessionIo } from './session-io';
import { contextCap, contextLossRecreated, contextLossRestored, hiddenTabReleases, minimizeKeepsPtySize } from './render';
import {
  collapseAtPrompt,
  disappearCanvas,
  disappearContent,
  freezeFallbackWedged,
  freezePageHeavy,
  freezePageSmall,
  freezeScreenOffScreen,
  freezeScreenOnScreen,
} from './freeze';

export interface SceneResult {
  name: string;
  passed: boolean;
  detail: string;
  /** Not run, and why in `detail` (what it needs is missing here, say WSL). Counts neither way. */
  skipped?: boolean;
}

/**
 * A scene and the name it is reported by. The name is a fixed string: release
 * builds are minified, so a function's own `.name` is not readable there.
 */
export interface Scene {
  name: string;
  run: () => Promise<SceneResult>;
  /** Its own time limit, for a scene that needs longer than the suite's. */
  timeoutMs?: number;
  /** The scene provokes content policy violations on purpose (navigationBlocked): its own do not fail the run. */
  expectsViolations?: boolean;
}

/** Suites by the name given to --self-test. Later tasks append scenes. */
export const SUITES: Record<string, Scene[]> = {
  canvas: [
    { name: 'probeFrameTransport', run: probeFrameTransport },
    { name: 'webglSmoke', run: webglSmoke },
    { name: 'seams', run: seams },
    { name: 'liveAndFrozen', run: liveAndFrozen },
    { name: 'tint', run: tint },
    { name: 'glyphBleed', run: glyphBleed },
    { name: 'noForeground', run: noForeground },
    { name: 'animatedGlyphs', run: animatedGlyphs },
    { name: 'transparentBackground', run: transparentBackground },
    { name: 'navigationBlocked', run: navigationBlocked, expectsViolations: true },
    { name: 'splitKeepsCanvasLive', run: splitKeepsCanvasLive },
    { name: 'texelClamp', run: texelClamp },
    { name: 'textureAlpha', run: textureAlpha },
    { name: 'selectionOverTexture', run: selectionOverTexture },
    { name: 'imageMaskLive', run: imageMaskLive },
    { name: 'imageMaskDry', run: imageMaskDry },
    { name: 'animateLive', run: animateLive },
    { name: 'selectCopyLive', run: selectCopyLive },
    { name: 'drawHtml', run: drawHtml },
    { name: 'blobImage', run: blobImage },
    { name: 'blobVideo', run: blobVideo },
    { name: 'gzipBomb', run: gzipBombScene },
    { name: 'pageCannotTakeFocus', run: pageCannotTakeFocus },
    { name: 'pointerInput', run: pointerInput },
    { name: 'audioBlocked', run: audioBlocked },
    { name: 'audioUnlock', run: audioUnlock },
    { name: 'freezePageSmall', run: freezePageSmall },
    { name: 'freezePageHeavy', run: freezePageHeavy },
    { name: 'freezeFallbackWedged', run: freezeFallbackWedged },
    { name: 'disappearCanvas', run: disappearCanvas },
    { name: 'disappearContent', run: disappearContent },
    { name: 'collapseAtPrompt', run: collapseAtPrompt },
    { name: 'freezeScreenOnScreen', run: freezeScreenOnScreen },
    { name: 'freezeScreenOffScreen', run: freezeScreenOffScreen },
    { name: 'exampleTiles', run: exampleTiles },
    { name: 'exampleBanner', run: exampleBanner },
    { name: 'examplePlayer', run: examplePlayer },
    { name: 'exampleViewer', run: exampleViewer },
    { name: 'sessionIo', run: sessionIo },
    // Last: it leaves the window minimized.
    { name: 'minimizedKeepsPace', run: minimizedKeepsPace },
  ],
  /** Rendering resilience: context loss, hidden tabs, minimizing. */
  render: [
    { name: 'contextLossRestored', run: contextLossRestored },
    { name: 'contextLossRecreated', run: contextLossRecreated },
    { name: 'hiddenTabReleases', run: hiddenTabReleases },
    { name: 'contextCap', run: contextCap },
    // Last: it leaves the window minimized.
    { name: 'minimizeKeepsPtySize', run: minimizeKeepsPtySize },
  ],
};

/** The scene runScenes is running, for the violations a run reports. */
let running = '';

/** How long one scene may take before it is recorded as failed, so a hung scene cannot stall the run. */
export const SCENE_TIMEOUT_MS = 15000;

/**
 * Run `scenes` in order, each within its time limit. `after`, called after each scene, may fail it
 * (the run checks the foreground window there): its answer is added to the scene's detail.
 */
export async function runScenes(
  scenes: Scene[],
  timeoutMs = SCENE_TIMEOUT_MS,
  after?: (name: string) => Promise<string | null>,
): Promise<{ passed: boolean; results: SceneResult[] }> {
  const results: SceneResult[] = [];
  for (const scene of scenes) {
    const limit = scene.timeoutMs ?? timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<SceneResult>((resolve) => {
      timer = setTimeout(() => resolve({ name: scene.name, passed: false, detail: `timed out after ${limit} ms` }), limit);
    });
    running = scene.name;
    let result: SceneResult;
    try {
      result = await Promise.race([scene.run(), timedOut]);
    } catch (err) {
      result = { name: scene.name, passed: false, detail: String(err) };
    } finally {
      clearTimeout(timer);
      running = '';
    }
    const problem = after ? await after(scene.name) : null;
    if (problem) result = { ...result, passed: false, skipped: undefined, detail: result.detail ? `${result.detail}; ${problem}` : problem };
    if (result.skipped === undefined) delete result.skipped;
    results.push(result);
  }
  return { passed: results.some((r) => !r.skipped) && results.every((r) => r.passed), results };
}

/** After each scene: the foreground window, checked; how many checks, and the problems found. */
export function foregroundWatch(): { after: (name: string) => Promise<string | null>; summary: () => { checks: number; refusedActivations: number; problems: string[] } } {
  let checks = 0;
  let refused = 0;
  const problems: string[] = [];
  return {
    after: async (name) => {
      checks++;
      const found: string[] = [];
      const moved = await foregroundProblem();
      if (moved) found.push(moved);
      // Activations the run refused (src-tauri/src/self_test.rs): the scene made the app try to take the focus.
      const now = await invoke<number>('selftest_activations').catch(() => refused);
      if (now > refused) found.push(`the app tried to activate its window ${now - refused} time(s) (refused)`);
      refused = Math.max(refused, now);
      const problem = found.length ? found.join('; ') : null;
      if (problem) problems.push(`${name}: ${problem}`);
      return problem;
    },
    summary: () => ({ checks, refusedActivations: refused, problems }),
  };
}

export interface CspViolation {
  /** The scene that was running ('' between scenes). */
  scene: string;
  directive: string;
  blocked: string;
  source: string;
  disposition: string;
}

/**
 * Record the content policy violations of `doc` (the app's own document; pages' violations stay in
 * their frames) until the returned function is called, which returns them. A self-test run reports
 * them, so a policy that blocks something the app needs shows up next to the scenes.
 */
export function watchCspViolations(doc: Document): () => CspViolation[] {
  const seen: CspViolation[] = [];
  const record = (e: Event) => {
    const v = e as SecurityPolicyViolationEvent;
    seen.push({ scene: running, directive: v.effectiveDirective, blocked: v.blockedURI, source: v.sourceFile, disposition: v.disposition });
  };
  doc.addEventListener('securitypolicyviolation', record);
  return () => {
    doc.removeEventListener('securitypolicyviolation', record);
    return seen;
  };
}

/** The violations no scene expects: those of other scenes, and those between scenes. */
export function unexpectedViolations(violations: CspViolation[], scenes: Scene[]): CspViolation[] {
  const expecting = new Set(scenes.filter((s) => s.expectsViolations).map((s) => s.name));
  return violations.filter((v) => !expecting.has(v.scene));
}

/** Run a suite in this window, write the report and exit (src-tauri finish_self_test). */
export async function runSelfTest(suite: string): Promise<void> {
  let passed = false;
  let report: string;
  const violations = watchCspViolations(document);
  try {
    const scenes = SUITES[suite] ?? [];
    // Before any input: the page counts as focused, so no frame's focus call can activate the window.
    if (scenes.length) await emulateFocus(null).catch((e) => console.warn(`[self-test] ${e}`));
    const watch = foregroundWatch();
    const run = await runScenes(scenes, SCENE_TIMEOUT_MS, watch.after);
    const cspViolations = violations();
    const unexpectedCspViolations = unexpectedViolations(cspViolations, scenes);
    // A violation no scene expects is something the app's policy blocked that the app needs.
    passed = run.passed && unexpectedCspViolations.length === 0;
    report = JSON.stringify({ suite, passed, foreground: watch.summary(), results: run.results, cspViolations, unexpectedCspViolations }, null, 2);
  } catch (err) {
    report = JSON.stringify({ suite, passed: false, error: String(err), results: [] }, null, 2);
  }
  console.log(report);
  try {
    await invoke('finish_self_test', { report, passed });
  } catch (err) {
    // The Rust side normally exits the process; if the call itself failed, still end the run, failing.
    console.error(`finish_self_test failed: ${err}`);
    await invoke('finish_self_test', { report: '', passed: false }).catch(() => getCurrentWindow().destroy());
  }
}
