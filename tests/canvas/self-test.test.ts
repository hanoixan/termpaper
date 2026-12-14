import { describe, expect, it, vi } from 'vitest';
import { logLine } from '../fixtures/console';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { SUITES } from '../../src/canvas/self-test/index';
import { runScenes, Scene, unexpectedViolations, watchCspViolations } from '../../src/harness/runner';
import { APP_COMMANDS, SELF_TEST_COMMANDS } from '../../src/generated/contract';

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

  it('gives a scene its own time limit when it names one', async () => {
    const slow: Scene = { name: 'slow', timeoutMs: 200, run: () => new Promise((r) => setTimeout(() => r({ name: 'slow', passed: true, detail: '' }), 60)) };
    const r = await runScenes([slow], 20);
    expect(r.results).toEqual([{ name: 'slow', passed: true, detail: '' }]);
  });

  it('fails a passing scene when the check after it finds something wrong (the foreground moved)', async () => {
    const ok = (name: string): Scene => ({ name, run: async () => ({ name, passed: true, detail: 'fine' }) });
    const checked: string[] = [];
    const r = await runScenes([ok('a'), ok('b')], 1000, async (name) => {
      checked.push(name);
      return name === 'b' ? 'the foreground became Termpaper' : null;
    });
    expect(checked).toEqual(['a', 'b']);
    expect(r.passed).toBe(false);
    expect(r.results[0]).toEqual({ name: 'a', passed: true, detail: 'fine' });
    expect(r.results[1]).toEqual({ name: 'b', passed: false, detail: 'fine; the foreground became Termpaper' });
  });

  it('reports a scene that skips itself as skipped, and a run of nothing but skips as no pass', async () => {
    const skip: Scene = { name: 'wsl', run: async () => ({ name: 'wsl', passed: true, skipped: true, detail: 'skipped: no WSL' }) };
    const ok: Scene = { name: 'ok', run: async () => ({ name: 'ok', passed: true, detail: '' }) };
    expect((await runScenes([ok, skip])).passed).toBe(true);
    expect((await runScenes([skip])).passed).toBe(false);
  });
});

describe('SUITES', () => {
  it('sends no OS input: no command a scene can invoke sends any; input is selftest_cdp\'s, trusted DevTools input', () => {
    // A scene invokes only contract.json's commands (src/invoke.ts); lib.rs refuses --real-input.
    const commands: readonly string[] = [...APP_COMMANDS, ...SELF_TEST_COMMANDS];
    expect(commands).toContain('selftest_cdp');
    expect(commands.filter((c) => /self_test_|click|escape|mouse|send_?input/.test(c))).toEqual([]);
  });

  it('gives the input scenes their input through harness/input (trusted DevTools input), by their imports', () => {
    // The imports as TypeScript reads them, not the source text.
    const imports = (file: string) => ts.preProcessFile(readFileSync(resolve(__dirname, '../../src/canvas/self-test', file), 'utf8'))
      .importedFiles.map((f) => f.fileName);
    for (const file of ['audio.ts', 'pointer.ts']) expect([file, imports(file)]).toEqual([file, expect.arrayContaining(['../../harness/input'])]);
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
        // No scene list (TERMPAPER_SELFTEST_SCENES unset): every scene of the suite.
        if (cmd === 'selftest_env') return null;
        calls.push([cmd, args]);
        if (calls.length === 1) throw new Error('ipc down');
      },
    }));
    vi.doMock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy: async () => {} }) }));
    const { runSelfTest } = await import('../../src/canvas/self-test/index');
    const { log } = await import('../../src/log');
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    await runSelfTest('nosuch');
    expect(calls).toHaveLength(2);
    expect(calls[1][1].passed).toBe(false);
    expect(consoleLog).toHaveBeenCalledExactlyOnceWith(calls[0][1].report);
    expect(error).toHaveBeenCalledExactlyOnceWith('self-test', 'finish_self_test failed:', new Error('ipc down'));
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

describe('unexpectedViolations', () => {
  const v = (scene: string) => ({ scene, directive: 'frame-src', blocked: '', source: '', disposition: 'enforce' });

  it('keeps every violation except those of a scene that expects them', () => {
    const scenes: Scene[] = [
      { name: 'nav', run: async () => ({ name: 'nav', passed: true, detail: '' }), expectsViolations: true },
      { name: 'draw', run: async () => ({ name: 'draw', passed: true, detail: '' }) },
    ];
    expect(unexpectedViolations([v('nav'), v('draw'), v('')], scenes)).toEqual([v('draw'), v('')]);
  });
});

describe('runSelfTest and content policy violations', () => {
  async function run(expectsViolations: boolean) {
    vi.resetModules();
    const calls: { report: string; passed: boolean }[] = [];
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: async (cmd: string, args: { report: string; passed: boolean }) => {
        if (cmd === 'finish_self_test') calls.push(args);
        else if (cmd === 'selftest_env') return null;
        else return { hwnd: 1, pid: 1, title: 'another app', ours: false };
      },
    }));
    vi.doMock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy: async () => {} }) }));
    const mod = await import('../../src/canvas/self-test/index');
    const { log } = await import('../../src/log');
    mod.SUITES.cspcheck = [{
      name: 'violates',
      expectsViolations,
      run: async () => {
        document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { effectiveDirective: 'img-src', blockedURI: 'x', sourceFile: '', disposition: 'enforce' }));
        return { name: 'violates', passed: true, detail: '' };
      },
    }];
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    // jsdom has no DevTools to emulate focus with: the run says so and goes on.
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    await mod.runSelfTest('cspcheck');
    expect(consoleLog).toHaveBeenCalledExactlyOnceWith(calls[0].report);
    expect(warn).toHaveBeenCalledOnce();
    expect(logLine(...warn.mock.calls[0])).toBe('[self-test] Could not end the focus emulation: Error: the page of this window does not report focus: no trusted mouse input is sent to it');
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

describe('foregroundWatch', () => {
  it('fails the scene after which the app tried to activate its window, and only that one', async () => {
    vi.resetModules();
    let refused = 0;
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: async (cmd: string) => (cmd === 'selftest_activations' ? refused : { hwnd: 1, pid: 1, title: 'another app', ours: false }),
    }));
    const { foregroundWatch } = await import('../../src/harness/runner');
    const watch = foregroundWatch();
    expect(await watch.after('quiet')).toBeNull();
    refused = 2;
    expect(await watch.after('clicky')).toMatch(/tried to activate its window 2 time/);
    expect(await watch.after('next')).toBeNull();
    expect(watch.summary()).toMatchObject({ checks: 3, refusedActivations: 2 });
    vi.doUnmock('@tauri-apps/api/core');
  });
});
