/**
 * A pane's last command, as its shell reports it from its own history: Termpaper's hooks (bash's
 * `PROMPT_COMMAND` and PowerShell's prompt in src-tauri/src/pty.rs, zsh's in spawn/launch.rs `ZSH_ENV`)
 * send `ESC ] 1339 ; last-command ; <line> ST` at the prompt after each command the shell adds to its
 * history. So it is only ever what the shell took as a command: never what a program it runs reads
 * (vim's, less's, a REPL's, a password prompt's), never a line typed with a leading space where the
 * shell keeps those out of its history, and nothing at all from a shell with no hook (cmd.exe). It is
 * saved with the pane (layout.ts `lastCommand`), and a restore types it at the pane's first prompt,
 * never with Enter (startup-input.ts).
 *
 * A report is taken only in the normal screen (a full-screen program's output is not the shell's), as
 * plain text (plain-text.ts), and only up to MAX_COMMAND_CHARS.
 */
import type { IBuffer } from '@xterm/xterm';
import { withoutControls } from './plain-text';

/** A longer line is not kept. */
const MAX_COMMAND_CHARS = 4096;

/** The report's OSC, and what its data starts with. */
const OSC = 1339;
const PREFIX = 'last-command;';

/** What the tracker reads of a pane's terminal (xterm's Terminal, or @xterm/headless's in tests). */
interface CommandTerminal {
  readonly buffer: { readonly active: Pick<IBuffer, 'type'> };
  readonly parser: { registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void } };
}

export class LastCommand {
  private readonly osc: { dispose(): void };

  constructor(private readonly terminal: CommandTerminal, private last: string | null) {
    this.osc = terminal.parser.registerOscHandler(OSC, (data) => {
      if (!data.startsWith(PREFIX)) return false;
      if (this.terminal.buffer.active.type !== 'normal') return true;
      const text = withoutControls(data.slice(PREFIX.length)).trim();
      if (text && text.length <= MAX_COMMAND_CHARS) this.last = text;
      // Taken: the report never shows.
      return true;
    });
  }

  get command(): string | null {
    return this.last;
  }

  dispose(): void {
    this.osc.dispose();
  }
}
