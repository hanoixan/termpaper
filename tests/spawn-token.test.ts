import { describe, it, expect } from 'vitest';
import { spawnTokenToRun } from '../src/spawn-token';

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const items = new Map<string, string>();
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v); } };
}

describe('a termpaper -w window\'s request', () => {
  it('runs on the first load of its page', () => {
    expect(spawnTokenToRun('tok', memory())).toBe('tok');
  });

  it('is spent after a reload: the window opens a plain shell, as any reloaded window', () => {
    const storage = memory();
    expect(spawnTokenToRun('tok', storage)).toBe('tok');
    expect(spawnTokenToRun('tok', storage)).toBeNull();
  });

  it('is none for a window opened for none', () => {
    expect(spawnTokenToRun(null, memory())).toBeNull();
  });

  it('runs when the page cannot remember (storage refused)', () => {
    const refusing = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
    expect(spawnTokenToRun('tok', refusing)).toBe('tok');
    expect(spawnTokenToRun('tok', null)).toBe('tok');
  });
});
