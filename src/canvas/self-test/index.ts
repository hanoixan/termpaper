import { invoke } from '../../invoke';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { emulateFocus } from '../../harness/input';
import { probeFrameTransport } from './probe';
import { webglSmoke } from './smoke';
import { seams } from './seams';
import { liveAndFrozen, splitKeepsCanvasLive } from './live';
import { navigationBlocked } from './isolation';
import { selectionOverTexture } from './overlay';
import { textureAlpha, texelClamp } from './textures';
import { transparentBackground } from './background';
import { contentLookUnchanged, contentMasks, contentNoFg, contentOverlap, contentSelection, contentTint } from './content-layers';
import { tint, glyphBleed, noForeground, animatedGlyphs } from './tint';
import { animateLive, imageMaskDry, imageMaskLive, selectCopyLive } from './scripts';
import { blobImage, blobVideo, drawHtml } from './pages';
import { gzipBombScene } from './gzip-bomb';
import { pointerInput } from './pointer';
import { audioBlocked, audioUnlock } from './audio';
import { exampleBanner, examplePlayer, exampleTiles, exampleViewer } from './examples';
import { pageCannotTakeFocus } from './focus';
import { MINIMIZED_TIMEOUT_MS, minimizedKeepsPace, SESSION_IO_TIMEOUT_MS, sessionIo } from './session-io';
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

import { foregroundWatch, runScenes, SCENE_TIMEOUT_MS, unexpectedViolations, watchCspViolations } from '../../harness/runner';
import type { Scene } from '../../harness/runner';
import { log } from '../../log';
import { selectScenes } from '../../app-test/select';

/**
 * Suites by the name given to --self-test.
 * @internal Exported for its tests.
 */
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
    { name: 'contentMasks', run: contentMasks },
    { name: 'contentNoFg', run: contentNoFg },
    { name: 'contentSelection', run: contentSelection },
    { name: 'contentOverlap', run: contentOverlap },
    { name: 'contentLookUnchanged', run: contentLookUnchanged },
    { name: 'contentTint', run: contentTint },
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
    { name: 'sessionIo', run: sessionIo, timeoutMs: SESSION_IO_TIMEOUT_MS },
    // Last: it leaves the window minimized.
    { name: 'minimizedKeepsPace', run: minimizedKeepsPace, timeoutMs: MINIMIZED_TIMEOUT_MS },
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

/** Run a suite in this window, write the report and exit (src-tauri finish_self_test). */
export async function runSelfTest(suite: string): Promise<void> {
  let passed = false;
  let report: string;
  const violations = watchCspViolations(document);
  try {
    const scenes = selectScenes(SUITES[suite] ?? [], await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_SCENES' }));
    // Before any input: the page counts as focused, so no frame's focus call can activate the window.
    if (scenes.length) await emulateFocus(null).catch((e) => log.warn('self-test', 'Could not end the focus emulation:', e));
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
    log.error('self-test', 'finish_self_test failed:', err);
    await invoke('finish_self_test', { report: '', passed: false }).catch(() => getCurrentWindow().destroy());
  }
}
