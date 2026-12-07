/**
 * The keyboard modes a pane's program asked for, read from its output as xterm parses it (xterm 5.5 knows
 * none of them): one per pane, on the pane's own terminal, whichever terminal the keys are typed in (the pane's
 * or its mini split's).
 *
 * - **win32-input-mode**, DECSET/DECRST 9001 (Windows panes): ConPTY asks for it at the session's start. A
 *   full reset (RIS) keeps it: it is ConPTY's, not the program's, and ConPTY would not ask again.
 * - **The kitty keyboard protocol**: its flags, one stack for the main screen and one for the alternate
 *   screen, as the protocol says. `CSI = flags ; mode u` sets (1), adds (2) or removes (3) the current flags;
 *   `CSI > flags u` pushes; `CSI < n u` pops n (an empty stack is flags 0); `CSI ? u` is answered
 *   `CSI ? flags u`. A full reset clears both stacks.
 * - **modifyOtherKeys**, `CSI > 4 ; n m` (`CSI > 4 m`, `CSI > m` and `CSI > 4 n` turn it off); its query,
 *   XTQMODKEYS `CSI ? 4 m`, is answered `CSI > 4 ; n m`.
 *
 * Windows panes read the kitty protocol and modifyOtherKeys too: the bundled ConPTY (1.25) passes a program's
 * `CSI > flags u`, `CSI > 4 ; n m` and their queries through to the terminal, the answers back to the program,
 * and a key typed as `CSI 13 ; 2 u` or `CSI 27 ; 2 ; 13 ~` reaches a program reading VT input (Claude Code's
 * runtime, Node's) as those bytes. A key typed as a win32-input-mode record reaches such a program as ConPTY
 * makes it into VT, without its modifiers (Shift+Enter as CR), so a program that asked for either protocol
 * gets its keys in it (pane-keys.ts), as in Windows Terminal 1.25.
 *
 * The kitty flags of the main screen and modifyOtherKeys go when the shell has the keyboard again (its prompt
 * mark, its group back in the foreground: shellHasKeyboard), so a program that crashed with them on does not
 * leave Ctrl+C an escape code in the shell. The alternate screen's stack starts afresh each time it is entered.
 */
import type { IDisposable, Terminal } from '@xterm/xterm';

/**
 * How many flags a stack keeps (kitty's own limit is 256; a program pushing past it loses the oldest).
 * @internal Exported for its tests.
 */
export const KITTY_STACK_LIMIT = 16;

export interface KeyModesView {
  readonly win32: boolean;
  /** The current kitty flags of the screen shown (0: none). */
  readonly kitty: number;
  /** modifyOtherKeys: 0 off, 1 or 2. */
  readonly modifyOtherKeys: number;
}

/** What a pane carries to its next window (tear-off.ts). */
export interface KeyModesState {
  win32: boolean;
  modifyOtherKeys: number;
  /** Each screen's stack, the current flags last; the first entry is the base, never popped. */
  kitty: { normal: number[]; alternate: number[] };
}

interface KeyModesOptions {
  /** Read DECSET 9001: Windows panes. */
  readonly win32: boolean;
  /** Read the kitty protocol and modifyOtherKeys, and answer their queries: every pane (Windows' through ConPTY). */
  readonly kitty: boolean;
  /** The answer to a query, for the pane's process. */
  reply(data: string): void;
}

type Params = (number | number[])[];

const first = (params: Params, fallback: number): number => {
  const p = params[0];
  const n = Array.isArray(p) ? p[0] : p;
  return typeof n === 'number' && n > 0 ? n : fallback;
};

/** A kitty flags value: the five flags the protocol defines. */
const flagsOf = (n: number): number => n & 0x1f;

export class KeyModes implements KeyModesView {
  private win32On = false;
  private mok = 0;
  private stacks: { normal: number[]; alternate: number[] } = { normal: [0], alternate: [0] };
  private readonly handlers: IDisposable[] = [];
  /** Whether the last foreground group reported was the shell's (null: none reported yet). */
  private lastShell: boolean | null = null;

  constructor(private readonly terminal: Pick<Terminal, 'parser' | 'buffer'>, private readonly options: KeyModesOptions) {
    const parser = terminal.parser;
    if (options.win32) {
      const set = (on: boolean) => (params: Params) => {
        if (params.some((p) => p === 9001)) this.win32On = on;
        return false;  // the rest of the sequence's modes are xterm's
      };
      this.handlers.push(parser.registerCsiHandler({ prefix: '?', final: 'h' }, set(true)));
      this.handlers.push(parser.registerCsiHandler({ prefix: '?', final: 'l' }, set(false)));
    }
    if (options.kitty) {
      this.handlers.push(parser.registerCsiHandler({ prefix: '=', final: 'u' }, (params) => {
        const value = flagsOf(Array.isArray(params[0]) ? params[0][0] ?? 0 : params[0] ?? 0);
        const mode = first(params.slice(1), 1);
        const stack = this.stack();
        const top = stack.length - 1;
        if (mode === 1) stack[top] = value;
        else if (mode === 2) stack[top] = stack[top]! | value;
        else if (mode === 3) stack[top] = stack[top]! & ~value;
        return true;
      }));
      this.handlers.push(parser.registerCsiHandler({ prefix: '>', final: 'u' }, (params) => {
        const stack = this.stack();
        stack.push(flagsOf(Array.isArray(params[0]) ? params[0][0] ?? 0 : params[0] ?? 0));
        if (stack.length > KITTY_STACK_LIMIT + 1) stack.splice(1, 1);
        return true;
      }));
      this.handlers.push(parser.registerCsiHandler({ prefix: '<', final: 'u' }, (params) => {
        const stack = this.stack();
        const n = first(params, 1);
        // Popped past what was pushed: everything off.
        if (n >= stack.length) stack.splice(0, stack.length, 0);
        else stack.splice(stack.length - n, n);
        return true;
      }));
      this.handlers.push(parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => {
        options.reply(`\x1b[?${this.kitty}u`);
        return true;
      }));
      this.handlers.push(parser.registerCsiHandler({ prefix: '>', final: 'm' }, (params) => {
        // XTMODKEYS: the resource first (4 is modifyOtherKeys), then its value (absent: off). With no resource
        // (`CSI > m`) every resource is reset, modifyOtherKeys too. xterm.js hands a handler the same [0] for
        // `CSI > m` and `CSI > 0 m` (which in xterm resets resource 0 alone), so both reset it here.
        if (params.length === 0 || (params.length === 1 && first(params, 0) === 0)) {
          this.mok = 0;
          return true;
        }
        if (first(params, 0) !== 4) return true;
        const value = params.length > 1 ? (Array.isArray(params[1]) ? params[1][0] ?? 0 : params[1] ?? 0) : 0;
        this.mok = Math.max(0, Math.min(2, value));
        return true;
      }));
      // XTQMODKEYS: modifyOtherKeys' value asked for (the other resources are not Termpaper's to report).
      this.handlers.push(parser.registerCsiHandler({ prefix: '?', final: 'm' }, (params) => {
        if (params.length === 1 && first(params, 0) === 4) options.reply(`\x1b[>4;${this.mok}m`);
        return true;
      }));
      this.handlers.push(parser.registerCsiHandler({ prefix: '>', final: 'n' }, (params) => {
        if (first(params, 0) === 4) this.mok = 0;
        return true;
      }));
      // Entering the alternate screen starts its stack afresh: flags a full-screen program left there (it quit
      // without popping) are not the next one's, which may know nothing of the protocol (less). A program that
      // asks for it again while it is shown (on a redraw) keeps its flags.
      this.handlers.push(parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
        if (terminal.buffer.active.type === 'alternate') return false;
        if (params.some((p) => p === 1049 || p === 1047 || p === 47)) this.stacks.alternate = [0];
        return false;
      }));
    }
    // RIS: the program's modes go (win32-input-mode is ConPTY's: kept). xterm resets the rest.
    this.handlers.push(parser.registerEscHandler({ final: 'c' }, () => {
      this.stacks = { normal: [0], alternate: [0] };
      this.mok = 0;
      return false;
    }));
  }

  /**
   * The shell has the keyboard again: its prompt is marked (OSC 133;A), or its process group is back in the
   * foreground. A program that left the kitty protocol or modifyOtherKeys on (it crashed, it was killed) does
   * not leave the shell with Ctrl+C as `CSI 99;5u`: the main screen's flags and modifyOtherKeys go. A shell
   * that wants the protocol itself (fish 4) asks for it after its mark. win32-input-mode stays: it is
   * ConPTY's, asked for once, and the shell's input runs through ConPTY too.
   */
  shellHasKeyboard(): void {
    if (this.terminal.buffer.active.type === 'alternate') return;
    this.stacks.normal = [0];
    this.mok = 0;
  }

  /**
   * The pane's foreground process group changed (POSIX), at its place in the output: `shell`, it is the pane's
   * own process's (Rust compares the group's leader with the child it started). Back to it from another, the
   * shell has the keyboard again: true then.
   */
  foreground(shell: boolean): boolean {
    const back = shell && this.lastShell === false;
    if (back) this.shellHasKeyboard();
    this.lastShell = shell;
    return back;
  }

  get win32(): boolean {
    return this.win32On;
  }

  get kitty(): number {
    const stack = this.stack();
    return stack[stack.length - 1] ?? 0;
  }

  get modifyOtherKeys(): number {
    return this.mok;
  }

  private stack(): number[] {
    return this.terminal.buffer.active.type === 'alternate' ? this.stacks.alternate : this.stacks.normal;
  }

  state(): KeyModesState {
    return { win32: this.win32On, modifyOtherKeys: this.mok, kitty: { normal: [...this.stacks.normal], alternate: [...this.stacks.alternate] } };
  }

  /** A carried pane's modes (its program, and ConPTY, asked for them in its old window). */
  restore(state: KeyModesState): void {
    if (this.options.win32) this.win32On = state.win32;
    if (!this.options.kitty) return;
    this.mok = state.modifyOtherKeys;
    this.stacks = { normal: [...state.kitty.normal], alternate: [...state.kitty.alternate] };
  }

  dispose(): void {
    for (const h of this.handlers) h.dispose();
    this.handlers.length = 0;
  }
}

/** A carried pane's modes as parsed, or undefined when they are not well formed. */
export function parseKeyModesState(raw: unknown): KeyModesState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const stack = (v: unknown): number[] | null => (Array.isArray(v) && v.length >= 1 && v.length <= KITTY_STACK_LIMIT + 1
    && v.every((n) => Number.isInteger(n) && n >= 0 && n <= 0x1f) ? v as number[] : null);
  const kitty = r.kitty as Record<string, unknown> | undefined;
  const normal = stack(kitty?.normal);
  const alternate = stack(kitty?.alternate);
  const mok = r.modifyOtherKeys;
  if (typeof r.win32 !== 'boolean' || !normal || !alternate || !(mok === 0 || mok === 1 || mok === 2)) return undefined;
  return { win32: r.win32, modifyOtherKeys: mok, kitty: { normal: [...normal], alternate: [...alternate] } };
}
