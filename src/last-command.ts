/**
 * A pane's last command: what was at the shell's prompt when Enter sent it. It is saved with the pane
 * (layout.ts `lastCommand`), and a restore types it at the pane's first prompt, never with Enter.
 *
 * It is only ever what the screen shows of the input line at Enter, never what was typed or pasted: a line
 * the shell did not echo (a password prompt, echo off) is never recorded. With the shell's marks (OSC
 * 133;B, FinalTerm's, which the shell integrations of PowerShell, fish, zsh and bash send) it is the text
 * from where the prompt ended to the end of its logical line (wrapped rows joined); without them, the
 * echoed text from where the cursor was at the line's first key to the cursor. A line edited, completed
 * or taken from the history is read as the shell shows it. A line with no known start (Enter its first
 * key) is not recorded, nor one whose prompt asks for a password, a passphrase, a PIN or a token, nor one
 * shown masked (`****`). Control characters are never part of it.
 *
 * Nothing is recorded in the alternate screen (a full-screen program's keys). Once the shell has sent a
 * mark, only a line begun at its prompt (a B since its last command's C) is: a program's own input line
 * (a REPL's) is not the shell's command. Without marks, such a line counts as the last command too.
 */
import type { IBuffer, IMarker } from '@xterm/xterm';

/** A longer line is not kept (a paste, not a command). */
const MAX_COMMAND_CHARS = 4096;

/** What the tracker reads of a pane's terminal (xterm's Terminal, or @xterm/headless's in tests). */
interface CommandTerminal {
  readonly buffer: { readonly active: IBuffer };
  registerMarker(cursorYOffset?: number): IMarker | undefined;
  readonly parser: { registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void } };
}

/** A prompt that asks for a secret: the line after it is never recorded. */
const SECRET_PROMPT = /pass(word|phrase)|\bPIN\b|token|secret/i;

/** A line shown masked. */
const MASKED = /^[*•●]+$/;

/** C0 and C1 control characters: never part of a command saved or typed. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;

/** `text` with its control characters taken out: what may be typed at a prompt from any file. */
export function withoutControls(text: string): string {
  return text.replace(CONTROL, '');
}

/**
 * What the terminal sends of its own, not the user's keys: a reply to a query (the cursor's place, its
 * attributes, a status), focus in and out, a mouse report, an OSC or DCS reply.
 */
const REPORT = /^(\x1b\[[\d;?>]*[Rcn]|\x1b\[[IO]|\x1b\[M[\s\S]{3}|\x1b\[<[\d;]+[Mm]|\x1b\][\s\S]*(\x07|\x1b\\)|\x1bP[\s\S]*\x1b\\)$/;

interface LineStart {
  marker: IMarker;
  x: number;
  /** Set by the shell's mark (OSC 133;B), not by a key. */
  fromMark: boolean;
}

export class LastCommand {
  private start: LineStart | null = null;
  /** The shell has sent OSC 133 marks. */
  private marks = false;
  /** Between a B and the C after it: the shell's line editor has the line. */
  private atPrompt = false;
  private readonly osc: { dispose(): void };

  constructor(private readonly terminal: CommandTerminal, private last: string | null, private readonly changed: () => void = () => {}) {
    // False: the pane's other handlers (prompt marks, collapse.ts) see the mark too.
    this.osc = terminal.parser.registerOscHandler(133, (data) => {
      const kind = data.charAt(0);
      if (kind === 'B') {
        this.marks = true;
        this.atPrompt = true;
        this.markStart(true);
      } else if (kind === 'C') {
        this.atPrompt = false;
      } else if (kind === 'A') {
        this.marks = true;
      }
      return false;
    });
  }

  get command(): string | null {
    return this.last;
  }

  /** The pane's input to its shell (keys and pastes, and the terminal's own replies), before it is sent. */
  input(data: string): void {
    // The terminal's reply to a query (ConPTY asks where the cursor is as the shell starts) is not a key.
    if (REPORT.test(data)) return;
    if (this.terminal.buffer.active.type !== 'normal') {
      this.clearStart();
      return;
    }
    const enter = data.indexOf('\r');
    if (enter < 0) {
      // Ctrl+C gives the line up; the shell starts another.
      if (data === '\x03') this.clearStart();
      else if (!this.start) this.markStart(false);
      return;
    }
    // Only what the screen shows now: text sent with the Enter, not yet echoed, is not read.
    this.record();
    this.clearStart();
  }

  /** A restore is about to type at the prompt: the line starts here. */
  typedAtPrompt(): void {
    this.markStart(this.marks && this.atPrompt);
  }

  dispose(): void {
    this.osc.dispose();
    this.clearStart();
  }

  private record(): void {
    const start = this.start;
    if (!start || (this.marks && !(start.fromMark && this.atPrompt))) return;
    if (SECRET_PROMPT.test(this.promptBefore(start))) return;
    const shown = start.fromMark ? this.lineFrom(start) : this.toCursor(start);
    const text = shown === null ? '' : withoutControls(shown).trim();
    if (!text || MASKED.test(text) || text.length > MAX_COMMAND_CHARS || text === this.last) return;
    this.last = text;
    this.changed();
  }

  /** The text from `start` to the end of its logical line; null if its row has left the buffer. */
  private lineFrom(start: LineStart): string | null {
    const y = start.marker.line;
    const b = this.terminal.buffer.active;
    const first = b.getLine(y);
    if (start.marker.isDisposed || y < 0 || !first) return null;
    let text = first.translateToString(false, start.x);
    for (let row = y + 1; row < b.length && b.getLine(row)?.isWrapped; row++) text += b.getLine(row)!.translateToString(false);
    return text;
  }

  /** The echoed text from `start` to the cursor; null if its row has left the buffer or the cursor is above it. */
  private toCursor(start: LineStart): string | null {
    const y = start.marker.line;
    const b = this.terminal.buffer.active;
    const end = b.baseY + b.cursorY;
    if (start.marker.isDisposed || y < 0 || y > end) return null;
    let text = '';
    for (let row = y; row <= end; row++) {
      const line = b.getLine(row);
      if (!line) return null;
      text += line.translateToString(false, row === y ? start.x : 0, row === end ? b.cursorX : undefined);
    }
    return text;
  }

  /** The prompt the line follows: its row up to `start`. */
  private promptBefore(start: LineStart): string {
    return this.terminal.buffer.active.getLine(start.marker.line)?.translateToString(true, 0, start.x) ?? '';
  }

  private markStart(fromMark: boolean): void {
    this.clearStart();
    const marker = this.terminal.registerMarker(0);
    if (marker) this.start = { marker, x: this.terminal.buffer.active.cursorX, fromMark };
  }

  private clearStart(): void {
    this.start?.marker.dispose();
    this.start = null;
  }
}
