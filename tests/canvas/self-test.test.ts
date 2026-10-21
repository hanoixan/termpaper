import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runScenes, Scene, SUITES, unexpectedViolations, watchCspViolations } from '../../src/canvas/self-test/index';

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

  it('skips the scenes that send real input unless asked, reporting them as skipped, not failed', async () => {
    const ran: string[] = [];
    const scene = (name: string, realInput?: boolean): Scene =>
      ({ name, realInput, run: async () => { ran.push(name); return { name, passed: true, detail: '' }; } });
    const r = await runScenes([scene('ok'), scene('clicks', true)]);
    expect(ran).toEqual(['ok']);
    expect(r.passed).toBe(true);
    expect(r.results[1]).toEqual({ name: 'clicks', passed: true, skipped: true, detail: 'skipped: it sends real input and takes the focus (--real-input runs it)' });
    ran.length = 0;
    expect((await runScenes([scene('ok'), scene('clicks', true)], 1000, true)).results[1]).toEqual({ name: 'clicks', passed: true, detail: '' });
    expect(ran).toEqual(['ok', 'clicks']);
    // Nothing run is no pass.
    expect((await runScenes([scene('clicks', true)])).passed).toBe(false);
  });
});

describe('SUITES', () => {
  it('marks every scene that sends real input (it takes the focus) as needing it', async () => {
    const real = SUITES.canvas.filter((s) => s.realInput).map((s) => s.name).sort();
    expect(real).toEqual(['audioBlocked', 'audioUnlock', 'pointerInput']);
    // And no other scene's file calls the commands that send it.
    const dir = resolve(__dirname, '../../src/canvas/self-test');
    for (const file of ['audio.ts', 'pointer.ts']) expect(readFileSync(resolve(dir, file), 'utf8')).toMatch(/self_test_(click|escape)/);
    const { readdirSync } = await import('node:fs');
    const others = readdirSync(dir).filter((f) => f.endsWith('.ts') && !['audio.ts', 'pointer.ts', 'index.ts'].includes(f));
    for (const file of others) expect(readFileSync(resolve(dir, file), 'utf8')).not.toMatch(/self_test_(click|escape)/);
  });

  it("includes the examples' scenes (canvas examples spec 7.3)", () => {
    const names = SUITES.canvas.map((s) => s.name);
    for (const name of ['exampleTiles', 'exampleBanner', 'examplePlayer', 'exampleViewer']) expect(names).toContain(name);
  });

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

describe('watchCspViolations', () => {
  it('records the main document\'s content policy violations until stopped', () => {
    const stop = watchCspViolations(document);
    const event = Object.assign(new Event('securitypolicyviolation'), {
      effectiveDirective: 'img-src', blockedURI: 'https://example.com/x.png', sourceFile: 'app.js', disposition: 'enforce',
    });
    document.dispatchEvent(event);
    const seen = stop();
    document.dispatchEvent(event);
    expect(seen).toEqual([{ scene: '', directive: 'img-src', blocked: 'https://example.com/x.png', source: 'app.js', disposition: 'enforce' }]);
  });
});

describe('the gzipBomb scene', () => {
  it('runs in a default run (it sends no real input)', () => {
    const scene = SUITES.canvas.find((s) => s.name === 'gzipBomb');
    expect(scene).toBeDefined();
    expect(scene!.realInput).toBeFalsy();
  });
});

describe('unexpectedViolations', () => {
  const v = (scene: string) => ({ scene, directive: 'frame-src', blocked: '', source: '', disposition: 'enforce' });

  it('keeps every violation except those of a scene that expects them', () => {
    const scenes: Scene[] = [
      { name: 'nav', run: async () => ({ name: 'nav', passed: true, detail: '' }), expectsViolations: true },
      { name: 'draw', run: async () => ({ name: 'draw', passed: true, detail: '' }) },
    ];
    expect(unexpectedViolations([v('nav'), v('draw'), v('')], scenes)).toEqual([v('draw'), v('')]);
  });

  it('expects violations only from navigationBlocked in the canvas suite', () => {
    expect(SUITES.canvas.filter((s) => s.expectsViolations).map((s) => s.name)).toEqual(['navigationBlocked']);
  });
});

describe('runSelfTest and content policy violations', () => {
  async function run(expectsViolations: boolean) {
    vi.resetModules();
    const calls: { report: string; passed: boolean }[] = [];
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: async (_cmd: string, args: { report: string; passed: boolean }) => { calls.push(args); },
    }));
    vi.doMock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy: async () => {} }) }));
    const mod = await import('../../src/canvas/self-test/index');
    mod.SUITES.cspcheck = [{
      name: 'violates',
      expectsViolations,
      run: async () => {
        document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { effectiveDirective: 'img-src', blockedURI: 'x', sourceFile: '', disposition: 'enforce' }));
        return { name: 'violates', passed: true, detail: '' };
      },
    }];
    await mod.runSelfTest('cspcheck');
    vi.doUnmock('@tauri-apps/api/core');
    vi.doUnmock('@tauri-apps/api/window');
    return calls[0];
  }

  it('fails a run whose scenes all pass when a scene that expects none caused a violation', async () => {
    const call = await run(false);
    expect(call.passed).toBe(false);
    expect(JSON.parse(call.report).unexpectedCspViolations).toHaveLength(1);
  });

  it('passes it when the scene expects violations', async () => {
    expect((await run(true)).passed).toBe(true);
  });
});
