import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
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
  /** Not run: it sends real input, and the run did not ask for that (--real-input). */
  skipped?: boolean;
}

/**
 * A scene and the name it is reported by. The name is a fixed string: release
 * builds are minified, so a function's own `.name` is not readable there.
 */
export interface Scene {
  name: string;
  run: () => Promise<SceneResult>;
  /**
   * The scene sends real input (self_test_click, self_test_escape), which takes the foreground: it runs
   * only when the run asks for that (--real-input), and is otherwise skipped, so a default run never
   * takes the focus from the user.
   */
  realInput?: boolean;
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
    { name: 'pointerInput', run: pointerInput, realInput: true },
    { name: 'audioBlocked', run: audioBlocked, realInput: true },
    { name: 'audioUnlock', run: audioUnlock, realInput: true },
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

export async function runScenes(
  scenes: Scene[],
  timeoutMs = SCENE_TIMEOUT_MS,
  realInput = false,
): Promise<{ passed: boolean; results: SceneResult[] }> {
  const results: SceneResult[] = [];
  for (const scene of scenes) {
    if (scene.realInput && !realInput) {
      results.push({ name: scene.name, passed: true, skipped: true, detail: 'skipped: it sends real input and takes the focus (--real-input runs it)' });
      continue;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<SceneResult>((resolve) => {
      timer = setTimeout(() => resolve({ name: scene.name, passed: false, detail: `timed out after ${timeoutMs} ms` }), timeoutMs);
    });
    running = scene.name;
    try {
      results.push(await Promise.race([scene.run(), timedOut]));
    } catch (err) {
      results.push({ name: scene.name, passed: false, detail: String(err) });
    } finally {
      clearTimeout(timer);
      running = '';
    }
  }
  return { passed: results.some((r) => !r.skipped) && results.every((r) => r.passed), results };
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
export async function runSelfTest(suite: string, realInput = false): Promise<void> {
  let passed = false;
  let report: string;
  const violations = watchCspViolations(document);
  try {
    const scenes = SUITES[suite] ?? [];
    const run = await runScenes(scenes, SCENE_TIMEOUT_MS, realInput);
    const cspViolations = violations();
    const unexpectedCspViolations = unexpectedViolations(cspViolations, scenes);
    // A violation no scene expects is something the app's policy blocked that the app needs.
    passed = run.passed && unexpectedCspViolations.length === 0;
    report = JSON.stringify({ suite, passed, realInput, results: run.results, cspViolations, unexpectedCspViolations }, null, 2);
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
