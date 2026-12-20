/**
 * Runs a recipe's steps in a pane (experimental flag `recipes`): each line of each step typed at the prompt
 * with Enter, one at a time, the next only once the shell has said the last ended (OSC 133 D) and drawn its
 * prompt again (B); a step that fails (an exit other than 0) stops the run. Only where the shell marks its
 * prompts: without the marks nothing would say when a step ended, and the recipe is only typed.
 *
 * A run starts only from the user's choice in the pane menu: never at a start, from a link, or from a program.
 */

/** The part of a pane's terminal the runner reads. */
interface RunnerTerminal {
  readonly parser: { registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void } };
}

/** The window's timers, called as its own: WebKit refuses a timer called on another object ("Can only call
 * Window.setTimeout on instances of Window"). */
const WINDOW_TIMERS = {
  setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
  clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
};

/** How long after a step's end the prompt may take to be drawn before the next step is typed anyway. */
const PROMPT_WAIT_MS = 3000;

export type RunResult =
  | { kind: 'done'; ran: number }
  | { kind: 'failed'; ran: number; line: string; exit: number }
  | { kind: 'stopped'; ran: number };

export class RecipeRunner {
  private readonly osc: { dispose(): void };
  /** Whether the shell has marked a prompt at all (a shell without marks cannot run a recipe). */
  private marked = false;
  /** Whether the shell is at its prompt now: a B (or A) since the last C. */
  private prompt = false;
  private waiting: ((mark: { kind: string; exit: number | null }) => void) | null = null;
  private running = false;
  private stopAsked = false;

  constructor(terminal: RunnerTerminal, private readonly send: (text: string) => void, private readonly timers = WINDOW_TIMERS) {
    this.osc = terminal.parser.registerOscHandler(133, (data) => {
      const kind = data.charAt(0);
      this.marked = true;
      if (kind === 'A' || kind === 'B') this.prompt = true;
      else if (kind === 'C') this.prompt = false;
      const code = Number.parseInt(data.split(';')[1] ?? '', 10);
      this.waiting?.({ kind, exit: kind === 'D' && Number.isFinite(code) ? code : null });
      return false;
    });
  }

  /** Whether a recipe can run now: the shell marks its prompts, is at one, and no run is going. */
  get canRun(): boolean {
    return this.marked && this.prompt && !this.running;
  }

  /** Whether the shell marks its prompts (else a recipe is only typed). */
  get hasMarks(): boolean {
    return this.marked;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Asks a run to stop after its current line ends. */
  stop(): void {
    if (this.running) this.stopAsked = true;
  }

  /** The next mark of a kind in `kinds`, or null after `ms` (when given). */
  private next(kinds: string, ms?: number): Promise<{ kind: string; exit: number | null } | null> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (mark: { kind: string; exit: number | null } | null) => {
        if (timer !== undefined) this.timers.clearTimeout(timer);
        this.waiting = null;
        resolve(mark);
      };
      this.waiting = (mark) => { if (kinds.includes(mark.kind)) done(mark); };
      if (ms !== undefined) timer = this.timers.setTimeout(() => done(null), ms);
    });
  }

  /**
   * Types each line of `lines` with Enter, waiting for it to end; stops at the first that fails.
   * Refused (stopped with nothing run) when it cannot run now.
   */
  async run(lines: readonly string[]): Promise<RunResult> {
    const todo = lines.map((l) => l.trim()).filter((l) => l.length > 0);
    if (!this.canRun) return { kind: 'stopped', ran: 0 };
    this.running = true;
    this.stopAsked = false;
    let ran = 0;
    try {
      for (const line of todo) {
        if (this.stopAsked) return { kind: 'stopped', ran };
        const ended = this.next('D');
        this.send(`${line}\r`);
        const end = await ended;
        ran++;
        if (end && end.exit !== null && end.exit !== 0) return { kind: 'failed', ran, line, exit: end.exit };
        // The prompt again (B), before the next line is typed into it.
        if (!this.prompt) await this.next('AB', PROMPT_WAIT_MS);
      }
      return { kind: 'done', ran };
    } finally {
      this.running = false;
      this.waiting = null;
    }
  }

  dispose(): void {
    this.waiting?.({ kind: 'D', exit: null });
    this.osc.dispose();
  }
}

/** The lines to type for `steps`, filled: each line of each step on its own. */
export function linesOf(steps: readonly string[]): string[] {
  return steps.flatMap((s) => s.split('\n')).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}
