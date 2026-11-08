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
    // ssh ended (its C, then D), and the shell's next prompt is marked.
    for (const kind of ['C', 'D', 'A']) s.mark(kind);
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
    for (const kind of ['C', 'D', 'A']) s.mark(kind);
    vi.advanceTimersByTime(QUIET);
    expect(sent).toEqual(['dir\r', 'rm -rf ~[201~']);
  });

  it('a mark before the initial command has run does not count', () => {
    const s = make('cls', 'ver');
    s.mark('A');
    s.output();
    vi.advanceTimersByTime(QUIET);
    vi.advanceTimersByTime(QUIET * 5);
    expect(sent).toEqual(['cls\r']);
  });

  it("a slow shell's first prompt, after the initial command went as type-ahead, does not count: only C, D, then a prompt", () => {
    const s = make('ssh prod', 'sudo reboot');
    s.output();
    vi.advanceTimersByTime(QUIET);
    expect(sent).toEqual(['ssh prod\r']);
    // The profile finishes loading: the first prompt's marks, with no C between.
    s.mark('A');
    s.mark('B');
    s.output();
    vi.advanceTimersByTime(QUIET * 5);
    expect(sent).toEqual(['ssh prod\r']);
    // The type-ahead runs (C); ssh asks for its password: no D yet, nothing typed.
    s.mark('C');
    s.mark('B');
    s.output();
    vi.advanceTimersByTime(QUIET * 5);
    expect(sent).toEqual(['ssh prod\r']);
    // ssh ends (D), and the next prompt (A): typed there.
    s.mark('D');
    s.mark('A');
    s.output();
    vi.advanceTimersByTime(QUIET);
    expect(sent).toEqual(['ssh prod\r', 'sudo reboot']);
  });
});
