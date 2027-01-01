/**
 * What a pane's bar says (spec 2027-01-01, part 6), for a shell that marks its commands (OSC 133 B and C:
 * Termpaper's bash, zsh and PowerShell hooks): a title a program set while it ran (OSC 0, 1 or 2 between its
 * command's start and the next prompt), until the next command starts; else the command started last, read
 * from the screen as it starts (command-history.ts `typedSince`, whatever Remember previous commands says);
 * else the last command the shell reported (last-command.ts, OSC 1339: a command on more than one line once
 * reported, never its predecessor while it runs; or a restored pane's). Null for a shell that marks nothing (cmd.exe): the bar shows what it did before
 * (split-view-types.ts `paneTitle`).
 *
 * A title is the shell's, and left out, when it comes while no command runs (a prompt's title), before any
 * output since the command started (a zsh theme's preexec title), or with no output between it and the next
 * prompt mark (a PROMPT_COMMAND's). "Output" is the cursor moving, or the screen changing to or from the
 * alternate one.
 *
 * Its own handlers, each returning false: every other handler of these sequences (CommandHistory's, the
 * titles' in pane-wiring.ts, LastCommand's) hears them as before, and nothing of theirs is changed here.
 */
import type { IBuffer } from '@xterm/xterm';
import { onPromptMark } from './collapse';
import { typedSince } from './command-history';

/** What the bar's reader reads of a pane's terminal (xterm's Terminal, or @xterm/headless's in tests). */
interface BarTerminal {
  readonly buffer: { readonly active: Pick<IBuffer, 'type' | 'baseY' | 'cursorX' | 'cursorY' | 'getLine'> };
  readonly parser: { registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void } };
}

/** Where the output was at a moment: the cursor's absolute place and the screen shown. */
interface Spot {
  row: number;
  col: number;
  type: string;
}

const TITLE_OSCS = [0, 1, 2];
/** The shell's report of its last command (last-command.ts). */
const LAST_COMMAND_OSC = 1339;

export class BarTitle {
  private readonly handlers: { dispose(): void }[];
  /** Where the typing started (B), until the command starts (C) or a prompt comes. */
  private typing: { row: number; col: number } | null = null;
  /** Where the running command started (C); null while none runs. */
  private started: Spot | null = null;
  private command: string | null = null;
  /** A command started that could not be read (more than one line): the reported last command is its predecessor's until the shell reports this one. */
  private unread = false;
  private programTitle: string | null = null;
  /** The last program title taken, where it came, and the one before it: put back if the prompt follows with no output. */
  private lastTitle: { at: Spot; previous: string | null } | null = null;

  constructor(private readonly terminal: BarTerminal, private readonly lastCommand: () => string | null, private readonly changed: () => void) {
    const { parser } = terminal;
    this.handlers = [
      parser.registerOscHandler(133, (data) => {
        const mark = data.charAt(0);
        if (mark === 'B') this.typing = this.buffer.type === 'normal' ? { row: this.buffer.baseY + this.buffer.cursorY, col: this.buffer.cursorX } : null;
        else if (mark === 'C') this.commandStarted();
        return false;
      }),
      onPromptMark(parser, () => this.prompt()),
      ...TITLE_OSCS.map((ident) => parser.registerOscHandler(ident, (data) => { this.title(data); return false; })),
      // LastCommand's handler, registered before this one, runs after it: the bar is told once it has the report.
      parser.registerOscHandler(LAST_COMMAND_OSC, () => { this.unread = false; queueMicrotask(() => this.changed()); return false; }),
    ];
  }

  /** The bar's text, or null: the bar shows what it did before. */
  get text(): string | null {
    return this.programTitle ?? this.command ?? (this.unread ? null : this.lastCommand());
  }

  private get buffer() {
    return this.terminal.buffer.active;
  }

  private spot(): Spot {
    return { row: this.buffer.baseY + this.buffer.cursorY, col: this.buffer.cursorX, type: this.buffer.type };
  }

  private static same(a: Spot, b: Spot): boolean {
    return a.row === b.row && a.col === b.col && a.type === b.type;
  }

  private commandStarted(): void {
    const from = this.typing;
    this.typing = null;
    // The same start sent twice (Termpaper's hook beside a prompt's own integration): one command.
    if (this.started && BarTitle.same(this.started, this.spot())) return;
    this.started = this.spot();
    this.command = from && this.buffer.type === 'normal' ? typedSince(this.buffer, from) : null;
    this.unread = this.command === null;
    this.programTitle = null;
    this.lastTitle = null;
    this.changed();
  }

  private title(data: string): void {
    const started = this.started;
    // At a prompt, or before any output of the command: the shell's.
    if (!started || BarTitle.same(started, this.spot())) return;
    this.lastTitle = { at: this.spot(), previous: this.programTitle };
    this.programTitle = data || null;
    this.changed();
  }

  private prompt(): void {
    this.typing = null;
    // A title with no output after it, just before the prompt: the shell's, set as the command ended.
    if (this.lastTitle && BarTitle.same(this.lastTitle.at, this.spot())) {
      this.programTitle = this.lastTitle.previous;
      this.changed();
    }
    this.lastTitle = null;
    this.started = null;
  }

  dispose(): void {
    for (const h of this.handlers) h.dispose();
  }
}
