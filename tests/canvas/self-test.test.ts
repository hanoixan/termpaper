import { describe, expect, it } from 'vitest';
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
