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

export interface SceneResult {
  name: string;
  passed: boolean;
  detail: string;
}

export type Scene = () => Promise<SceneResult>;

/** Suites by the name given to --self-test. Later tasks append scenes. */
export const SUITES: Record<string, Scene[]> = {
  canvas: [
    probeFrameTransport, webglSmoke, seams, liveAndFrozen, tint, glyphBleed, noForeground, animatedGlyphs, transparentBackground,
    navigationBlocked, splitKeepsCanvasLive, texelClamp, textureAlpha, selectionOverTexture,
  ],
};

export async function runScenes(scenes: Scene[]): Promise<{ passed: boolean; results: SceneResult[] }> {
  const results: SceneResult[] = [];
  for (const scene of scenes) {
    try {
      results.push(await scene());
    } catch (err) {
      results.push({ name: scene.name, passed: false, detail: String(err) });
    }
  }
  return { passed: results.length > 0 && results.every((r) => r.passed), results };
}

/** Run a suite in this window, write the report and exit (src-tauri finish_self_test). */
export async function runSelfTest(suite: string): Promise<void> {
  let passed = false;
  let report: string;
  try {
    const run = await runScenes(SUITES[suite] ?? []);
    passed = run.passed;
    report = JSON.stringify({ suite, passed, results: run.results }, null, 2);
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
