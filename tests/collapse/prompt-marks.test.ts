// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { onPromptMark, PROMPT_MARKS } from '../../src/collapse';
import { fakeTerminal } from '../canvas/fakes';

describe('onPromptMark (spec 1.3)', () => {
  it('fires on OSC 133;A, any OSC 7 and OSC 9;9, and lets the other handlers see them', () => {
    const t = fakeTerminal();
    const fn = vi.fn();
    const other = vi.fn(() => false);
    t.parser.registerOscHandler(7, other);
    onPromptMark(t.parser, fn);
    t.osc(133, 'A');
    t.osc(133, 'B');
    t.osc(7, 'file://host/home');
    t.osc(9, '9;C:\Users');
    t.osc(9, '4;1;50');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('stops when disposed', () => {
    const t = fakeTerminal();
    const fn = vi.fn();
    onPromptMark(t.parser, fn).dispose();
    t.osc(133, 'A');
    expect(fn).not.toHaveBeenCalled();
  });

  it('lists the marks the canvas handler ends runs at', () => {
    expect(PROMPT_MARKS.map(([ident]) => ident)).toEqual([133, 7, 9]);
  });
});
