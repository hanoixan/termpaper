// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseLifetime } from '../../src/protocol/pane-protocol';
import { parseBody } from '../../src/protocol/wire';

const l = (body: string) => parseLifetime(parseBody(body)!.keys.get('l'));

describe('parseLifetime (spec 1.1)', () => {
  it('is r only for l=r', () => {
    expect(l('cv;k=1;v=1;l=r')).toBe('r');
  });

  it('is f by default, for l=f, for any other value and for a bare flag', () => {
    expect(l('cv;k=1;v=1')).toBe('f');
    expect(l('cv;k=1;v=1;l=f')).toBe('f');
    expect(l('cv;k=1;v=1;l=x')).toBe('f');
    expect(l('cv;k=1;v=1;l=rr')).toBe('f');
    expect(l('cv;k=1;v=1;l')).toBe('f');
  });
});
