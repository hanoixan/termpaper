/**
 * What a pane types into its shell as it starts: its initial command (Pane settings'), run with Enter as
 * it always is, then, for a restore, its last command, typed without Enter. Each waits until the shell's
 * output has gone quiet, so it lands at a prompt rather than racing the shell.
 *
 * The last command goes only to the pane's first prompt after its initial command has run: the shell's
 * prompt mark (OSC 133;A or B) after the initial command was sent tells it. Without a mark there is no
 * telling the next prompt from what the initial command started (ssh's password prompt, a REPL), so in a
 * pane with an initial command the last command is not typed at all. Neither is ever sent with a control
 * character: whatever a file holds, no key but the initial command's own Enter is pressed.
 */
import { withoutControls } from './last-command';

export class StartupInput {
  /** What comes next: the initial command, the wait for the prompt after it, the last command, or nothing. */
  private phase: 'initial' | 'awaiting-prompt' | 'typed' | 'done';
  private readonly initial: string | null;
  private readonly typed: string | null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (data: string) => void,
    opts: { initial: string | null; typed: string | null; quietMs: number },
    /** Called just before the last command is typed (last-command.ts `typedAtPrompt`). */
    private readonly atPrompt: () => void = () => {},
  ) {
    this.initial = opts.initial ? withoutControls(opts.initial) || null : null;
    this.typed = opts.typed ? withoutControls(opts.typed) || null : null;
    this.quietMs = opts.quietMs;
    this.phase = this.initial ? 'initial' : this.typed ? 'typed' : 'done';
  }

  private readonly quietMs: number;

  /** The shell's output arrived: what is due waits for it to go quiet again. */
  output(): void {
    if (this.phase === 'initial' || this.phase === 'typed') this.arm();
  }

  /** The shell's prompt mark (OSC 133;A or B): after the initial command, its next prompt is here. */
  promptMark(): void {
    if (this.phase !== 'awaiting-prompt') return;
    this.phase = 'typed';
    this.arm();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.phase = 'done';
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.phase === 'initial') {
        this.send(`${this.initial}\r`);
        this.phase = this.typed ? 'awaiting-prompt' : 'done';
      } else if (this.phase === 'typed') {
        this.atPrompt();
        this.send(this.typed!);
        this.phase = 'done';
      }
    }, this.quietMs);
  }
}
