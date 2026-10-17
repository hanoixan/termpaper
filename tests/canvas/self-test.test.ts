import { describe, expect, it, vi } from 'vitest';
import { runScenes, Scene } from '../../src/canvas/self-test/index';

describe('runScenes', () => {
  it('passes only when every scene passes, and records a throwing scene as failed', async () => {
    const ok: Scene = async () => ({ name: 'ok', passed: true, detail: '' });
    const bad: Scene = async () => { throw new Error('boom'); };
    expect((await runScenes([ok])).passed).toBe(true);
    const r = await runScenes([ok, bad]);
    expect(r.passed).toBe(false);
    expect(r.results[1]).toEqual({ name: 'bad', passed: false, detail: 'Error: boom' });
  });

  it('fails an empty suite', async () => {
    expect((await runScenes([])).passed).toBe(false);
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
