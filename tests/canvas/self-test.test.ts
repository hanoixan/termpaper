import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runScenes, Scene, SUITES } from '../../src/canvas/self-test/index';

describe('runScenes', () => {
  it('passes only when every scene passes, and records a throwing scene as failed, by its registered name', async () => {
    const ok: Scene = { name: 'ok', run: async () => ({ name: 'ok', passed: true, detail: '' }) };
    // Minified, a function's own name is something like `a`: the report must not use it.
    const bad: Scene = { name: 'bad', run: async function a() { throw new Error('boom'); } };
    expect((await runScenes([ok])).passed).toBe(true);
    const r = await runScenes([ok, bad]);
    expect(r.passed).toBe(false);
    expect(r.results[1]).toEqual({ name: 'bad', passed: false, detail: 'Error: boom' });
  });

  it('records a scene that never settles as timed out, and runs the next one', async () => {
    const hung: Scene = { name: 'hung', run: () => new Promise<never>(() => {}) };
    const ok: Scene = { name: 'ok', run: async () => ({ name: 'ok', passed: true, detail: '' }) };
    const r = await runScenes([hung, ok], 20);
    expect(r.passed).toBe(false);
    expect(r.results).toEqual([
      { name: 'hung', passed: false, detail: 'timed out after 20 ms' },
      { name: 'ok', passed: true, detail: '' },
    ]);
  });

  it('fails an empty suite', async () => {
    expect((await runScenes([])).passed).toBe(false);
  });
});

describe('SUITES', () => {
  it('includes the B2 page and input scenes', () => {
    const names = SUITES.canvas.map((s) => s.name);
    for (const name of ['drawHtml', 'blobImage', 'blobVideo', 'pointerInput']) expect(names).toContain(name);
  });

  it('includes the sound scenes', () => {
    const names = SUITES.canvas.map((s) => s.name);
    for (const name of ['audioBlocked', 'audioUnlock']) expect(names).toContain(name);
  });

  it('includes the lifetime scenes (spec 6.3)', () => {
    const names = SUITES.canvas.map((s) => s.name);
    for (const name of ['freezePageSmall', 'freezePageHeavy', 'freezeFallbackWedged', 'disappearCanvas', 'disappearContent', 'collapseAtPrompt', 'freezeScreenOnScreen', 'freezeScreenOffScreen']) {
      expect(names).toContain(name);
    }
  });

  it('names every scene with a fixed string, unique within its suite, that minification cannot change', () => {
    const source = readFileSync(resolve(__dirname, '../../src/canvas/self-test/index.ts'), 'utf8');
    for (const scenes of Object.values(SUITES)) {
      const names = scenes.map((s) => s.name);
      expect(new Set(names).size).toBe(names.length);
      for (const name of names) {
        expect(typeof name).toBe('string');
        expect(name.length).toBeGreaterThan(0);
        // A literal in the source, not a function's .name.
        expect(source).toContain(`'${name}'`);
      }
    }
    expect(SUITES.canvas.map((s) => s.name)).toContain('probeFrameTransport');
  });

  it('includes the canvas check scripts, played from their captured streams (tests/fixtures/canvas-scripts)', () => {
    const names = SUITES.canvas.map((s) => s.name);
    for (const name of ['imageMaskLive', 'imageMaskDry', 'animateLive', 'selectCopyLive']) expect(names).toContain(name);
  });
});

describe('runSelfTest', () => {
  it('still ends the run, failing, when finish_self_test rejects', async () => {
    vi.resetModules();
    const calls: any[] = [];
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: async (cmd: string, args: any) => {
        calls.push([cmd, args]);
        if (calls.length === 1) throw new Error('ipc down');
      },
    }));
    vi.doMock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy: async () => {} }) }));
    const { runSelfTest } = await import('../../src/canvas/self-test/index');
    await runSelfTest('nosuch');
    expect(calls).toHaveLength(2);
    expect(calls[1][1].passed).toBe(false);
  });
});
