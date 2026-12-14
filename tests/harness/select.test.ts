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
    expect(() => selectScenes(scenes, '-zz')).toThrow(/zz/);
  });

  it('leaves out the scenes named with a minus, running the rest', () => {
    expect(selectScenes(scenes, '-b').map((s) => s.name)).toEqual(['a', 'c']);
    expect(selectScenes(scenes, ' -a , -c ').map((s) => s.name)).toEqual(['b']);
  });

  it('leaves out a minus-named scene from the named ones too', () => {
    expect(selectScenes(scenes, 'a,b,-b').map((s) => s.name)).toEqual(['a']);
  });
});
