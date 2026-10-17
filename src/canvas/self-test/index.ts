import { invoke } from '@tauri-apps/api/core';
import { probeFrameTransport } from './probe';
import { webglSmoke } from './smoke';

export interface SceneResult {
  name: string;
  passed: boolean;
  detail: string;
}

export type Scene = () => Promise<SceneResult>;

/** Suites by the name given to --self-test. Later tasks append scenes. */
export const SUITES: Record<string, Scene[]> = {
  canvas: [probeFrameTransport, webglSmoke],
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
  const { passed, results } = await runScenes(SUITES[suite] ?? []);
  const report = JSON.stringify({ suite, passed, results }, null, 2);
  console.log(report);
  await invoke('finish_self_test', { report, passed });
}
