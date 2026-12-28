/**
 * Command blocks (experimental flag `commandBlocks`): each command a pane's shell runs, as its prompt marks
 * tell it (OSC 133: A the prompt, B where the typing starts, C where the command starts to run, D;<exit>
 * where it ended), kept as a block: the row the command was typed on, the rows of its output, the command
 * (read from the screen as command-history.ts reads it), its folder at the start (OSC 7), when it ran,
 * how long, and how it exited.
 *
 * Only where the shell marks its prompts: cmd.exe, and a shell over ssh without Termpaper's hook, have none.
 * A mark sent twice (Termpaper's hook beside a prompt's own integration) counts once. Rows are kept as
 * markers, so they follow the scrollback; a block whose row leaves the scrollback goes with it.
 *
 * A pane's blocks are saved with its history: `historyWithBlocks` puts them after the serialized buffer
 * as one OSC 1341 (`BLOCKS_OSC`), rows counted from the serialized text's first row; a restore replays the
 * text and takes them back (`restoring`), and only while it replays: the same sequence from a program is
 * ignored.
 */
import type { IBuffer, IMarker } from '@xterm/xterm';
import { typedSince } from './command-history';
import { log } from './log';

/** Runs `fn`, logging what it throws: a fault here must never stop the pane's output from being parsed. */
function guarded(what: string, fn: () => void): void {
  try {
    fn();
  } catch (e) {
    log.warn('blocks', `${what} failed:`, e instanceof Error ? `${e.name}: ${e.message} ${e.stack ?? ''}` : String(e));
  }
}

/** The private OSC the saved blocks ride in, after a pane's saved history. @internal Exported for its tests. */
export const BLOCKS_OSC = 1341;

/** A pane keeps at most this many blocks, the oldest dropped first. */
const MAX_BLOCKS = 1000;

/** A block's command is kept up to this long. */
const MAX_COMMAND_CHARS = 4096;

export interface CommandBlock {
  /** The row the command was typed on (its prompt's row, B). */
  readonly head: IMarker;
  /** The first row of its output (C); null until it runs. */
  out: IMarker | null;
  /** The row the cursor was on when it ended (D); null while it runs. */
  end: IMarker | null;
  /** Whether `end`'s row holds output (the cursor was not at its start). */
  endsOnRow: boolean;
  command: string | null;
  cwd: string | null;
  /** When it started (ms since the epoch), if known. */
  startedAt: number | null;
  durationMs: number | null;
  /** Its exit status; null while it runs, or when the shell did not say. */
  exit: number | null;
  /** Whether it is folded to its command line. */
  folded: boolean;
}

/** The part of a pane's terminal the blocks read (xterm's Terminal, or @xterm/headless's in tests). */
interface BlocksTerminal {
  readonly rows: number;
  readonly buffer: {
    readonly active: Pick<IBuffer, 'type' | 'baseY' | 'cursorX' | 'cursorY' | 'getLine' | 'length'>;
    readonly normal: Pick<IBuffer, 'length'>;
  };
  readonly parser: { registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void } };
  registerMarker(cursorYOffset?: number): IMarker | undefined;
}

/** One block as saved: rows from the saved text's first row. */
interface SavedBlock {
  h: number;
  o?: number;
  e?: number;
  r?: 1;
  c?: string;
  w?: string;
  t?: number;
  d?: number;
  x?: number;
  f?: 1;
}

/** The output rows of `block`, [from, to); null while it runs or once a row has left the scrollback. */
export function outputRows(block: CommandBlock): { from: number; to: number } | null {
  if (!block.out || !block.end || block.out.isDisposed || block.end.isDisposed || block.out.line < 0 || block.end.line < 0) return null;
  const from = block.out.line;
  const to = block.end.line + (block.endsOnRow ? 1 : 0);
  return to >= from ? { from, to } : null;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const int = (v: unknown): v is number => finite(v) && Number.isInteger(v);

export class CommandBlocks {
  private readonly osc: { dispose(): void };
  private readonly restoreOsc: { dispose(): void };
  private list: CommandBlock[] = [];
  /** Where the typing started (B) at the prompt now showing, until the command runs (C). */
  private typing: { row: number; col: number; head: IMarker } | null = null;
  /** The block whose command is running (after C, until D). */
  private running: CommandBlock | null = null;
  /** True while a saved history is replayed into the pane: only then is BLOCKS_OSC taken. */
  restoring = false;
  /** Told when a block is added, ends, folds or goes. */
  onChange: () => void = () => {};

  constructor(
    private readonly terminal: BlocksTerminal,
    private readonly cwd: () => string | null,
    private readonly now: () => number = Date.now,
  ) {
    this.osc = terminal.parser.registerOscHandler(133, (data) => {
      guarded('prompt mark', () => this.mark(data));
      // The other handlers of the marks (command-history.ts, split-view-leaf.ts) hear them too.
      return false;
    });
    this.restoreOsc = terminal.parser.registerOscHandler(BLOCKS_OSC, (data) => {
      if (this.restoring) guarded('restore', () => this.restore(data));
      // Never shown, whoever sent it.
      return true;
    });
  }

  /** The blocks, the oldest first, without those whose row has left the scrollback. */
  get blocks(): readonly CommandBlock[] {
    this.prune();
    return this.list;
  }

  private cursorRow(): number {
    const b = this.terminal.buffer.active;
    return b.baseY + b.cursorY;
  }

  /** A marker at absolute row `row` of the normal buffer. */
  private markerAt(row: number): IMarker | undefined {
    return this.terminal.registerMarker(row - this.cursorRow());
  }

  private mark(data: string): void {
    const buffer = this.terminal.buffer.active;
    if (buffer.type !== 'normal') return;
    const kind = data.charAt(0);
    if (kind === 'A') {
      this.typing = null;
    } else if (kind === 'B') {
      // The same prompt's second B (two integrations) keeps the first.
      if (this.typing && this.typing.row === this.cursorRow()) return;
      this.typing?.head.dispose();
      const head = this.terminal.registerMarker(0);
      this.typing = head ? { row: this.cursorRow(), col: buffer.cursorX, head } : null;
    } else if (kind === 'C') {
      const typing = this.typing;
      if (!typing) return;
      this.typing = null;
      const command = typedSince(buffer, { row: typing.row, col: typing.col });
      const out = this.terminal.registerMarker(0) ?? null;
      const block: CommandBlock = {
        head: typing.head, out, end: null, endsOnRow: false,
        command: command ? command.slice(0, MAX_COMMAND_CHARS) : null,
        cwd: this.cwd(), startedAt: this.now(), durationMs: null, exit: null, folded: false,
      };
      this.running = block;
      this.add(block);
    } else if (kind === 'D') {
      const block = this.running;
      if (!block) return;
      this.running = null;
      block.end = this.terminal.registerMarker(0) ?? null;
      block.endsOnRow = buffer.cursorX > 0;
      const code = Number.parseInt(data.split(';')[1] ?? '', 10);
      block.exit = Number.isFinite(code) ? code : null;
      if (block.startedAt !== null) block.durationMs = Math.max(0, this.now() - block.startedAt);
      this.onChange();
    }
  }

  private add(block: CommandBlock): void {
    this.list.push(block);
    while (this.list.length > MAX_BLOCKS) this.drop(this.list.shift()!);
    this.onChange();
  }

  private drop(block: CommandBlock): void {
    block.head.dispose();
    block.out?.dispose();
    block.end?.dispose();
  }

  private prune(): void {
    const kept = this.list.filter((b) => !b.head.isDisposed && b.head.line >= 0);
    if (kept.length !== this.list.length) {
      for (const b of this.list) if (!kept.includes(b)) this.drop(b);
      this.list = kept;
    }
  }

  /** The block whose head or output holds absolute row `row`, or null. */
  blockAt(row: number): CommandBlock | null {
    for (const b of this.blocks) {
      if (b.head.line === row) return b;
      const rows = outputRows(b);
      if (rows && row >= rows.from && row < rows.to) return b;
    }
    return null;
  }

  /** The nearest block whose head is above `row` (`dir` -1) or below it (1), or null. */
  nextFrom(row: number, dir: -1 | 1): CommandBlock | null {
    const list = this.blocks;
    if (dir < 0) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i]!.head.line < row) return list[i]!;
    } else {
      for (const b of list) if (b.head.line > row) return b;
    }
    return null;
  }

  /** The text of `block`'s output, its lines joined by \n, trailing blanks trimmed; null if it has none. */
  outputText(block: CommandBlock): string | null {
    const rows = outputRows(block);
    if (!rows || rows.to === rows.from) return null;
    const buffer = this.terminal.buffer.active;
    let text = '';
    for (let row = rows.from; row < rows.to; row++) {
      const line = buffer.getLine(row);
      if (!line) break;
      if (row > rows.from && !line.isWrapped) text += '\n';
      text += line.translateToString(true);
    }
    return text.replace(/\s+$/, '') || null;
  }

  /**
   * The blocks to save with the pane's history, after its serialized text, whose first row is `firstRow`
   * of the buffer: '' when there are none.
   */
  savedTrailer(firstRow: number): string {
    const saved: SavedBlock[] = [];
    for (const b of this.blocks) {
      if (b.head.line < firstRow) continue;
      const s: SavedBlock = { h: b.head.line - firstRow };
      const rows = b.out && b.end && !b.out.isDisposed && !b.end.isDisposed ? { o: b.out.line, e: b.end.line } : null;
      if (rows && rows.o >= firstRow) {
        s.o = rows.o - firstRow;
        s.e = rows.e - firstRow;
        if (b.endsOnRow) s.r = 1;
      }
      if (b.command) s.c = b.command;
      if (b.cwd) s.w = b.cwd;
      if (b.startedAt !== null) s.t = b.startedAt;
      if (b.durationMs !== null) s.d = b.durationMs;
      if (b.exit !== null) s.x = b.exit;
      if (b.folded) s.f = 1;
      saved.push(s);
    }
    // JSON escapes every control character, so the payload cannot end the sequence early.
    return saved.length ? `\x1b]${BLOCKS_OSC};${JSON.stringify({ v: 1, blocks: saved })}\x07` : '';
  }

  /** Takes back blocks saved by `savedTrailer`, the replayed text's first row being row 0. */
  private restore(data: string): void {
    if (this.terminal.buffer.active.type !== 'normal') return;
    let parsed: unknown;
    try { parsed = JSON.parse(data); } catch { return; }
    const blocks = (parsed as { blocks?: unknown })?.blocks;
    if (!Array.isArray(blocks)) return;
    const last = this.terminal.buffer.normal.length - 1;
    const restored: CommandBlock[] = [];
    for (const raw of blocks.slice(-MAX_BLOCKS)) {
      if (!raw || typeof raw !== 'object') continue;
      const s = raw as SavedBlock;
      if (!int(s.h) || s.h < 0 || s.h > last) continue;
      const head = this.markerAt(s.h);
      if (!head) continue;
      const hasRows = int(s.o) && int(s.e) && s.o >= 0 && s.e >= s.o && s.e <= last;
      restored.push({
        head,
        out: hasRows ? this.markerAt(s.o!) ?? null : null,
        end: hasRows ? this.markerAt(s.e!) ?? null : null,
        endsOnRow: s.r === 1,
        command: typeof s.c === 'string' ? s.c.slice(0, MAX_COMMAND_CHARS) : null,
        cwd: typeof s.w === 'string' ? s.w : null,
        startedAt: finite(s.t) ? s.t : null,
        durationMs: finite(s.d) ? s.d : null,
        exit: int(s.x) ? s.x : null,
        folded: s.f === 1,
      });
    }
    this.list.push(...restored);
    this.onChange();
  }

  dispose(): void {
    this.osc.dispose();
    this.restoreOsc.dispose();
    this.typing?.head.dispose();
    for (const b of this.list) this.drop(b);
    this.list = [];
  }
}

/**
 * The first row of the normal buffer that a serialization keeping `scrollback` rows of history starts at
 * (SerializeAddon: the last scrollback + rows rows).
 */
export function serializedFirstRow(terminal: { rows: number; buffer: { normal: { length: number } } }, scrollback: number): number {
  return Math.max(0, terminal.buffer.normal.length - (scrollback + terminal.rows));
}
