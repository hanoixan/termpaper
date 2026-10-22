/**
 * The self-test's scene runner, shared by every suite (canvas, render, app):
 * scenes run in order, each within its time limit, with a check after each
 * (the foreground window, activations refused); and the content policy
 * violations a run reports, by scene.
 */
import { invoke } from '@tauri-apps/api/core';
import { foregroundProblem } from './input';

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
