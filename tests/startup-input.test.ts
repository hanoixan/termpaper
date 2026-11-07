// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StartupInput } from '../src/startup-input';

const QUIET = 300;

describe("what a pane types as it starts", () => {
  let sent: string[];
  let atPrompt: ReturnType<typeof vi.fn>;
  const make = (initial: string | null, typed: string | null) => new StartupInput((d) => sent.push(d), { initial, typed, quietMs: QUIET }, atPrompt);

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    atPrompt = vi.fn();
  });
  afterEach(() => vi.useRealTimers());

  it('types the last command, without Enter, once the shell is quiet at its prompt', () => {
    const s = make(null, 'git status');
    s.output();
    vi.advanceTimersByTime(QUIET - 1);
    expect(sent).toEqual([]);
    s.output();
    vi.advanceTimersByTime(QUIET);
    expect(sent).toEqual(['git status']);
    expect(atPrompt).toHaveBeenCalledOnce();
  });

  it('runs the initial command first, and the last command only at the prompt the shell marks after it', () => {
    const s = make('ssh prod', 'sudo systemctl restart web');
    s.output();
    vi.advanceTimersByTime(QUIET);
    expect(sent).toEqual(['ssh prod\r']);
    // ssh's own output (its password prompt): nothing is typed into it.
    s.output();
    vi.advanceTimersByTime(QUIET * 10);
    expect(sent).toEqual(['ssh prod\r']);
    // The shell's next prompt, marked.
    s.promptMark();
    s.output();
    vi.advanceTimersByTime(QUIET);
    expect(sent).toEqual(['ssh prod\r', 'sudo systemctl restart web']);
  });

  it('with an initial command and no prompt mark, never types the last command', () => {
    const s = make('python', 'print(1)');
    for (let i = 0; i < 5; i++) {
      s.output();
      vi.advanceTimersByTime(QUIET);
    }
    expect(sent).toEqual(['python\r']);
  });

  it('never sends a control character a file holds: only the initial command\'s own Enter', () => {
    const s = make('dir\r\x03', 'rm -rf ~\r\n\x1b[201~');
    s.output();
    vi.advanceTimersByTime(QUIET);
    s.promptMark();
    vi.advanceTimersByTime(QUIET);
    expect(sent).toEqual(['dir\r', 'rm -rf ~[201~']);
  });

  it('a mark before the initial command has run does not count', () => {
    const s = make('cls', 'ver');
    s.promptMark();
    s.output();
    vi.advanceTimersByTime(QUIET);
    vi.advanceTimersByTime(QUIET * 5);
    expect(sent).toEqual(['cls\r']);
  });
});
