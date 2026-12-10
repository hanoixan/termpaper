// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { isPromptMark, onPromptMark, PROMPT_MARKS } from '../../src/collapse';
import { fakeTerminal } from '../canvas/fakes';

describe('onPromptMark (spec 1.3)', () => {
  it('fires on OSC 133;A, any OSC 7 and OSC 9;9, and lets the other handlers see them', () => {
    const t = fakeTerminal();
    const fn = vi.fn();
    const other = vi.fn(() => false);
    t.parser.registerOscHandler(7, other);
    onPromptMark(t.parser, fn);
    t.osc(133, 'B');
    t.osc(7, 'file://host/home');
    t.osc(9, '9;C:\Users');
    t.osc(9, '4;1;50');
    t.osc(133, 'A');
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

describe('prompt marks: OSC 133;A normative, OSC 7 and 9;9 a heuristic (RFC 9.4)', () => {
  it('stops taking OSC 7 and OSC 9;9 as prompt marks once the shell has sent OSC 133;A', () => {
    const t = fakeTerminal();
    const fn = vi.fn();
    onPromptMark(t.parser, fn);
    t.osc(7, 'file://host/a');  // a shell without OSC 133: OSC 7 is its prompt
    expect(fn).toHaveBeenCalledTimes(1);
    t.osc(133, 'A');
    t.osc(7, 'file://host/b');  // an editor's working-directory report: not a prompt now
    t.osc(9, '9;C:\b');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('isPromptMark agrees for every handler of the same parser', () => {
    const t = fakeTerminal();
    expect(isPromptMark(t.parser, 7, 'file://h/x')).toBe(true);
    expect(isPromptMark(t.parser, 133, 'A')).toBe(true);
    expect(isPromptMark(t.parser, 7, 'file://h/x')).toBe(false);
    expect(isPromptMark(t.parser, 133, 'A')).toBe(true);
  });
});
