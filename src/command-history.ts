/**
 * A pane's previous commands (Settings' Remember previous commands): the lines typed at its prompt, as its
 * shell marks them (OSC 133: B where the prompt ends and the typing starts, C where the command starts to
 * run). At C the text on the screen from B's place to the cursor is the command, as the shell echoed it
 * once Enter was pressed: so a shell without the marks keeps none, and nothing a program it runs reads is
 * ever one (no B before it). A command that spans more than one line of the screen's own (a line wrapped
 * by the terminal is one) is not kept: its next lines start with the shell's continuation prompt.
 *
 * The last MAX_COMMANDS unique ones are kept, the newest first (one typed again moves to the front), plain
 * (plain-text.ts) and each up to MAX_COMMAND_CHARS; saved with the pane (layout.ts `history`). Chosen in
 * the pane menu, one is pasted at the prompt, never run.
 */
import type { IBuffer } from '@xterm/xterm';
import { withoutControls } from './plain-text';

/** How many commands a pane keeps. */
const MAX_COMMANDS = 16;

/** A longer line is not kept. */
const MAX_COMMAND_CHARS = 4096;

/** What the history reads of a pane's terminal (xterm's Terminal, or @xterm/headless's in tests). */
interface HistoryTerminal {
  readonly buffer: { readonly active: Pick<IBuffer, 'type' | 'baseY' | 'cursorX' | 'cursorY' | 'getLine'> };
  readonly parser: { registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void } };
}

/**
 * `commands` with `command` at the front (taken out of where it was), at most MAX_COMMANDS.
 * @internal Exported for its tests.
 */
export function withCommand(commands: readonly string[], command: string): string[] {
  return [command, ...commands.filter((c) => c !== command)].slice(0, MAX_COMMANDS);
}

/**
 * The command on `buffer`'s screen from `from` (B's place: its absolute row and column) to the end of the
 * cursor's line (of the line before, with the cursor at the start of the next); null if there is none, or
 * it spans more than one of the screen's own lines.
 */
export function typedSince(buffer: Pick<IBuffer, 'baseY' | 'cursorX' | 'cursorY' | 'getLine'>, from: { row: number; col: number }): string | null {
  const end = { row: buffer.baseY + buffer.cursorY, col: buffer.cursorX };
  if (end.row < from.row || (end.row === from.row && end.col < from.col)) return null;
  // The cursor at the start of the next line (the shell's newline after Enter): the command ended before it.
  const last = end.col === 0 && end.row > from.row ? end.row - 1 : end.row;
  let text = '';
  for (let row = from.row; row <= last; row++) {
    const line = buffer.getLine(row);
    if (!line) return null;
    // A line of its own, not the terminal's wrap of the one before: a second line of the command.
    if (row > from.row && !line.isWrapped) return null;
    // To the line's end, wherever the cursor is in it (moved back along the line before Enter).
    text += line.translateToString(row === last, row === from.row ? from.col : 0);
  }
  const command = withoutControls(text).trim();
  return command && command.length <= MAX_COMMAND_CHARS ? command : null;
}

export class CommandHistory {
  private readonly osc: { dispose(): void };
  /** Where the typing started (B), until the command runs (C) or the prompt is drawn again (A). */
  private typing: { row: number; col: number } | null = null;
  private list: string[];

  /**
   * `keeping`: whether a command is taken now (Settings' Remember previous commands). `commands`, the ones
   * saved with the pane, are taken only while it is on: off, they belong to no "from now on".
   */
  constructor(private readonly terminal: HistoryTerminal, commands: readonly string[] | null, private readonly keeping: () => boolean) {
    this.list = keeping() ? (commands ?? []).slice(0, MAX_COMMANDS) : [];
    this.osc = terminal.parser.registerOscHandler(133, (data) => {
      const buffer = this.terminal.buffer.active;
      const mark = data.charAt(0);
      // Off: nothing is taken, and what was kept before is forgotten.
      if (!this.keeping()) this.list = [];
      if (mark === 'B') {
        this.typing = buffer.type === 'normal' ? { row: buffer.baseY + buffer.cursorY, col: buffer.cursorX } : null;
      } else if (mark === 'C') {
        const from = this.typing;
        this.typing = null;
        const command = from && buffer.type === 'normal' && this.keeping() ? typedSince(buffer, from) : null;
        if (command) this.list = withCommand(this.list, command);
      } else if (mark === 'A' || mark === 'D') {
        this.typing = null;
      }
      // The other handlers of the marks (split-view-leaf.ts) hear them too.
      return false;
    });
  }

  /**
   * The setting changed (window/settings.ts, as Settings apply): turned off, what was kept is forgotten now. Waiting for
   * the next mark or read was not enough: a pane idle at its prompt while the setting went off and on again
   * (no mark between, nobody reading) kept its old commands, shown as soon as it was on.
   */
  settingChanged(): void {
    if (!this.keeping()) this.list = [];
  }

  /** The commands kept, the newest first. */
  get commands(): readonly string[] {
    // Setting turned off since: what was kept is gone, not just hidden (back on, it starts from nothing).
    if (this.list.length > 0 && !this.keeping()) this.list = [];
    return this.list;
  }

  dispose(): void {
    this.osc.dispose();
  }
}
