/**
 * Prompt marks and collapsing rows (RFC 1.2, 8.1, 9.8). A prompt mark means the
 * foreground program is done: Termpaper ends its output-only scopes there and
 * deletes the blank rows removed items left (RowCollapse).
 */
import type { IBuffer, IBufferCell, IBufferLine, IMarker } from '@xterm/xterm';
import { Clock, realClock } from './protocol/pane-protocol';
import { nth } from './bounds';

/** OSC idents and the data that make a prompt mark: OSC 133;A, any OSC 7, OSC 9;9 (RFC 9.4). @internal Exported for its tests. */
export const PROMPT_MARKS: ReadonlyArray<readonly [number, (data: string) => boolean]> = [
  [133, (data) => data.startsWith('A')],
  [7, () => true],
  [9, (data) => data.startsWith('9;')],
];

interface OscParserLike {
  registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void };
}

/**
 * The parsers whose shell has sent OSC 133;A. OSC 133;A is the prompt mark (RFC 9.4); OSC 7 and OSC 9;9 are
 * working-directory reports, a heuristic for a shell without it, and an editor or file manager sends them
 * too: once a pane's shell has shown it sends OSC 133;A, they are no longer prompt marks there.
 */
const hasPromptMark = new WeakSet<object>();

/** Whether OSC `ident` with `data`, on `parser`, is a prompt mark. Every handler of a parser agrees. @internal Exported for its tests. */
export function isPromptMark(parser: object, ident: number, data: string): boolean {
  const mark = PROMPT_MARKS.find(([id]) => id === ident);
  if (!mark || !mark[1](data)) return false;
  if (ident === 133) {
    hasPromptMark.add(parser);
    return true;
  }
  return !hasPromptMark.has(parser);
}

/**
 * Calls `fn` at every prompt mark, at its place in the stream. Returning false
 * lets the pane's other handlers (titles, the working directory) see the mark too.
 */
export function onPromptMark(parser: OscParserLike, fn: () => void): { dispose(): void } {
  const handlers = PROMPT_MARKS.map(([ident]) =>
    parser.registerOscHandler(ident, (data) => {
      if (isPromptMark(parser, ident, data)) fn();
      return false;
    }));
  return { dispose: () => handlers.forEach((h) => h.dispose()) };
}

/**
 * Marks expire this long after they were made when no prompt mark comes (spec 3.3).
 * @internal Exported for its tests.
 */
export const MARK_EXPIRY_MS = 60_000;

/** Where a pane's shell runs its line editor, as collapsing needs to know (spec 3.4). */
type ShellKind = 'posix' | 'wsl' | 'ssh' | 'powershell' | 'cmd' | 'git-bash' | 'other-windows';

/** On Windows every pane's shell runs on ConPTY. */
export const ON_WINDOWS = typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent);

/**
 * The kind of a pane's shell, from its program (ViewLeaf.shellPath; null is
 * the backend's default: pwsh, powershell or cmd). WSL is wsl.exe, or bash.exe
 * under System32 (its WSL launcher). list_shells (src-tauri/src/shell.rs)
 * offers a bare `bash.exe`, unresolved, which could be either; it is taken
 * for Git Bash, so collapsing stays off: the safe side. An SSH or WSL session
 * started from inside another shell counts as that shell, the safe side too.
 */
export function shellKind(shellPath: string | null, windows: boolean): ShellKind {
  if (!windows) return 'posix';
  // A shells file's `command#id` (shell-picker.ts `shellCommandOf`) is its command's kind.
  const path = (shellPath ?? '').replace(/#[A-Za-z0-9._-]{1,64}$/, '').replace(/\//g, '\\').toLowerCase();
  const name = (path.split('\\').pop() ?? '').replace(/\.exe$/, '');
  if (name === 'wsl' || (name === 'bash' && path.includes('\\system32\\'))) return 'wsl';
  if (name === 'ssh') return 'ssh';
  if (name === '' || name === 'pwsh' || name === 'powershell') return 'powershell';
  if (name === 'cmd') return 'cmd';
  if (name === 'bash' || name === 'sh' || name === 'zsh') return 'git-bash';
  return 'other-windows';
}

/**
 * Whether deleting rows keeps the shell in step (spec 3.4). ConPTY keeps its
 * own copy of the screen, and PSReadLine tracks absolute cursor positions, so
 * rows deleted under a line editor that runs on ConPTY would put it out of
 * step; a line editor on the far side (WSL, SSH) redraws relative to the cursor. Each Windows row is the
 * ConPTY spike's finding (reference/designs/page-lifetime-spikes.md).
 */
const COLLAPSE: Readonly<Record<ShellKind, boolean>> = {
  posix: true, // no ConPTY
  wsl: true,
  ssh: true,
  powershell: false,
  cmd: false,
  'git-bash': false,
  'other-windows': false,
};

export function collapseAllowed(shell: ShellKind): boolean {
  return COLLAPSE[shell];
}

/** What collapsing needs of the terminal; xterm's Terminal (with the canvas patches and patch 15) is one. */
interface CollapseTerminal {
  readonly buffer: { readonly active: { readonly type: 'normal' | 'alternate' }; readonly normal: IBuffer };
  /** The open draw run's pen (src/canvas/xterm-patch.d.ts), or null; deleteLines needs none open. */
  readonly drawPen: unknown;
  registerMarker(cursorYOffset?: number): IMarker | undefined;
  deleteLines(start: number, count: number): boolean;
}

interface CollapseOptions {
  /** Whether rows may be deleted in this pane now: collapseAllowed for its shell. */
  allowed(): boolean;
  /** Whether line feed content, live or a still, covers this normal-buffer line. */
  occupied(line: number): boolean;
}

/**
 * Entirely blank (spec 3.2): not a wrapped continuation; every cell empty or a space that shows nothing: a
 * foreground color alone (a denied banner's spaces) shows nothing, a background, inverse or a line does.
 */
function isBlankLine(line: IBufferLine, cell: IBufferCell): boolean {
  if (line.isWrapped) return false;
  for (let x = 0; x < line.length; x++) {
    const c = line.getCell(x, cell);
    if (!c) return false;
    const chars = c.getChars();
    if (chars !== '' && chars !== ' ') return false;
    if (!c.isAttributeDefault() && (!c.isBgDefault() || c.isInverse() || c.isUnderline() || c.isStrikethrough() || c.isOverline())) {
      return false;
    }
  }
  return true;
}

interface Mark {
  readonly marker: IMarker;
  readonly at: number;
}

/**
 * The rows l=r items left (spec 3). Each is an xterm marker, so it follows
 * scrolling, reflow and resizes. At the next prompt mark the rows still blank
 * and above the cursor are deleted, and every mark is dropped.
 */
export class RowCollapse {
  private marks: Mark[] = [];
  private timer: unknown = null;
  private disposed = false;

  constructor(
    private readonly terminal: CollapseTerminal,
    private readonly options: CollapseOptions,
    private readonly clock: Clock = realClock,
  ) {}

  /** Absolute normal-buffer lines an l=r item covered (spec 3.1). Nothing is marked while the alternate screen is shown. */
  mark(lines: readonly number[]): void {
    if (this.disposed || this.terminal.buffer.active.type !== 'normal') return;
    const normal = this.terminal.buffer.normal;
    const cursor = normal.baseY + normal.cursorY;
    const at = this.clock.now();
    for (const line of new Set(lines)) {
      const marker = this.terminal.registerMarker(line - cursor);
      if (marker) this.marks.push({ marker, at });
    }
    this.schedule();
  }

  /** The lines still marked, ascending. */
  marked(): number[] {
    return this.marks.filter((m) => !m.marker.isDisposed).map((m) => m.marker.line).sort((a, b) => a - b);
  }

  /**
   * A shell prompt mark (spec 3.2, 3.3), once the terminal has parsed it. Every
   * mark is dropped, deleted or not. Deleting lines under an open draw run would
   * move rows beneath its pen (the deleteLines precondition), so while one is
   * open nothing is deleted. Panes call this from a write callback, after the
   * rest of the chunk behind the mark is parsed, so a run opened after the mark
   * can still be open here: whatever order xterm runs OSC handlers in.
   */
  promptMark(): void {
    if (this.disposed) return;
    const marks = this.marks;
    this.marks = [];
    this.schedule();
    const lines = [...new Set(marks.filter((m) => !m.marker.isDisposed).map((m) => m.marker.line))];
    for (const m of marks) m.marker.dispose();
    if (lines.length === 0) return;
    if (this.terminal.buffer.active.type !== 'normal' || this.terminal.drawPen || !this.options.allowed()) return;
    const normal = this.terminal.buffer.normal;
    const cursor = normal.baseY + normal.cursorY;
    const cell = normal.getNullCell();
    const doomed = lines
      .filter((y) => {
        if (y < 0 || y >= cursor || this.options.occupied(y)) return false;
        const line = normal.getLine(y);
        return line !== undefined && isBlankLine(line, cell);
      })
      .sort((a, b) => b - a);
    // Bottom up, a run at a time, so the lines above keep their numbers.
    for (let i = 0; i < doomed.length;) {
      let top = nth(doomed, i);
      let j = i + 1;
      while (j < doomed.length && doomed[j] === top - 1) top = nth(doomed, j++);
      this.terminal.deleteLines(top, j - i);
      i = j;
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const m of this.marks) m.marker.dispose();
    this.marks = [];
    this.schedule();
  }

  /** One timer, for the oldest mark's expiry (spec 3.3). */
  private schedule(): void {
    if (this.timer !== null) this.clock.clearTimer(this.timer);
    this.timer = null;
    if (this.disposed || this.marks.length === 0) return;
    const first = Math.min(...this.marks.map((m) => m.at));
    this.timer = this.clock.setTimer(() => {
      this.timer = null;
      const now = this.clock.now();
      const expired = this.marks.filter((m) => m.at + MARK_EXPIRY_MS <= now);
      this.marks = this.marks.filter((m) => m.at + MARK_EXPIRY_MS > now);
      for (const m of expired) m.marker.dispose();
      this.schedule();
    }, Math.max(0, first + MARK_EXPIRY_MS - this.clock.now()));
  }
}

/**
 * The rows of draw runs the user denied (PaneIO.deniedRun): an output-only program sent its content while
 * the consent bar waited, and on Deny its letters print as text over the rows its pictures were to fill.
 * Every row a run went over, from its start to its end, is marked; the blank ones go at the next prompt mark,
 * where the pane's shell allows it (RowCollapse). Each edge is told once the terminal has parsed the stream
 * up to it.
 */
export class DeniedRuns {
  private from: IMarker | null = null;

  constructor(
    private readonly terminal: Pick<CollapseTerminal, 'buffer' | 'registerMarker'>,
    private readonly collapse: Pick<RowCollapse, 'mark'>,
  ) {}

  edge(edge: 'start' | 'end'): void {
    const from = this.from;
    this.from = null;
    const normal = this.terminal.buffer.active.type === 'normal' ? this.terminal.buffer.normal : null;
    if (edge === 'start') {
      from?.dispose();
      this.from = normal ? this.terminal.registerMarker(0) ?? null : null;
      return;
    }
    if (!from) return;
    const top = from.line;
    from.dispose();
    if (!normal || top < 0) return;
    const cursor = normal.baseY + normal.cursorY;
    const lines: number[] = [];
    for (let y = Math.min(top, cursor); y <= Math.max(top, cursor); y++) lines.push(y);
    this.collapse.mark(lines);
  }
}
