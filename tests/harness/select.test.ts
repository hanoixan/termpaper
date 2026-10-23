// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { selectScenes } from '../../src/app-test/select';

const scenes = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];

describe('selectScenes', () => {
  it('runs every scene without a list', () => {
    expect(selectScenes(scenes, null)).toEqual(scenes);
    expect(selectScenes(scenes, ' ')).toEqual(scenes);
  });

  it('runs the named scenes, in suite order', () => {
    expect(selectScenes(scenes, 'c, a').map((s) => s.name)).toEqual(['a', 'c']);
  });

  it('refuses a name no scene has', () => {
    expect(() => selectScenes(scenes, 'a,zz')).toThrow(/zz/);
  });
});
