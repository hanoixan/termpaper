/**
 * Command blocks on screen (experimental flag `commandBlocks`, command-blocks.ts): a mark on the edges of the
 * first cell of each finished command's row (panes.css), colored by how it exited, its command, folder,
 * duration and exit shown on hover; a click on it folds the block's output that has scrolled off the screen
 * to its command line, or unfolds it, and a right click opens the pane menu for it (pane-right-click.ts). Jumping between
 * blocks, copying a block's output or command, and folding by key are here too, for the pane's keys and
 * its menu.
 */
import type { IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm';
import { CommandBlocks, outputRows, type CommandBlock } from './command-blocks';
import { log } from './log';

/** A fold of rows that stay in the buffer (vendored xterm, PATCHES.md "Folded rows"). */
interface FoldHandle extends IDisposable {
  readonly isDisposed: boolean;
}
type FoldingTerminal = Terminal & {
  registerFold?(start: IMarker, count: number): FoldHandle | undefined;
  onFoldsChanged?: (listener: () => void) => IDisposable;
};

/** What a block's mark says on hover. @internal Exported for its tests. */
export function blockTitle(block: CommandBlock): string {
  const lines = [block.command ?? '(command not known)'];
  if (block.cwd) lines.push(`in ${block.cwd}`);
  if (block.durationMs !== null) lines.push(`took ${formatDuration(block.durationMs)}`);
  lines.push(block.exit === null ? 'exit status not known' : block.exit === 0 ? 'succeeded' : `failed with ${block.exit}`);
  return lines.join('\n');
}

/** `ms` as people say it: 0.25 s, 12 s, 3 min 4 s, 1 h 2 min. @internal Exported for its tests. */
export function formatDuration(ms: number): string {
  if (ms < 10_000) return `${Math.round(ms / 10) / 100} s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** The mark's class for `block`'s exit. @internal Exported for its tests. */
export function exitClass(block: CommandBlock): string {
  return block.exit === null ? 'command-block-unknown' : block.exit === 0 ? 'command-block-ok' : 'command-block-failed';
}

export class CommandBlockView {
  private readonly marks = new Map<CommandBlock, IDecoration>();
  private readonly folds = new Map<CommandBlock, FoldHandle>();
  /** The block last jumped to, which keys act on; else the latest finished one. */
  private current: CommandBlock | null = null;

  private readonly foldsChanged: IDisposable | undefined;

  /** Says something to the user in the pane (its notice): why a click did not fold. */
  notice: ((text: string) => void) | null = null;

  constructor(private readonly terminal: FoldingTerminal, readonly blocks: CommandBlocks) {
    blocks.onChange = () => this.sync();
    // A fold undoes itself (its rows trimmed or cleared, a reflow): the block is unfolded with it.
    this.foldsChanged = terminal.onFoldsChanged?.(() => this.sync());
  }

  /** Marks for finished blocks, folds as the blocks say (a restored block may come folded). */
  sync(): void {
    const live = new Set(this.blocks.blocks);
    for (const [block, mark] of this.marks) {
      if (!live.has(block)) { mark.dispose(); this.marks.delete(block); }
    }
    for (const [block, fold] of this.folds) {
      if (!live.has(block) || fold.isDisposed) {
        fold.dispose();
        this.folds.delete(block);
        block.folded = false;
        this.repaint(block);
      }
    }
    for (const block of live) {
      if (!block.end || this.marks.has(block)) continue;
      const mark = this.terminal.registerDecoration({ marker: block.head, x: 0, width: 1, layer: 'top' });
      if (!mark) continue;
      mark.onRender((el) => {
        try { this.paint(el, block); } catch (e) { log.warn('blocks', 'mark paint failed:', e instanceof Error ? `${e.message} ${e.stack ?? ''}` : String(e)); }
      });
      this.marks.set(block, mark);
      if (block.folded && !this.folds.has(block)) {
        block.folded = false;
        this.setFolded(block, true);
      }
    }
  }

  private paint(el: HTMLElement, block: CommandBlock): void {
    el.classList.add('command-block-decoration');
    let bar = el.firstElementChild as HTMLElement | null;
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'command-block-mark';
      bar.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
      bar.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleFold(block);
      });
      el.appendChild(bar);
    }
    bar.classList.remove('command-block-ok', 'command-block-failed', 'command-block-unknown');
    bar.classList.add(exitClass(block));
    bar.classList.toggle('command-block-folded', block.folded);
    const hint = block.folded ? 'Click to unfold' : this.canFold(block) ? 'Click to fold' : outputRows(block) ? 'Its output folds once it scrolls up off the screen' : '';
    bar.title = blockTitle(block) + (hint ? `\n${hint}` : '') + '\nRight click for its menu';
  }

  /**
   * The rows of `block`'s output that fold now: those that have scrolled into the scrollback (the vendored
   * xterm folds only rows above the screen, PATCHES.md patch 40, so the screen never moves); null for none.
   */
  private foldRows(block: CommandBlock): { from: number; count: number } | null {
    const rows = outputRows(block);
    if (!rows) return null;
    const to = Math.min(rows.to, this.terminal.buffer.active.baseY);
    return to > rows.from ? { from: rows.from, count: to - rows.from } : null;
  }

  /** Whether `block`'s output can be folded now: it has finished, has output, and some has scrolled off. */
  canFold(block: CommandBlock): boolean {
    if (block.folded || !this.terminal.registerFold) return false;
    return this.foldRows(block) !== null;
  }

  /** Folds `block`'s output to its command line, or unfolds it; false if it cannot (running, no output, on screen). */
  setFolded(block: CommandBlock, folded: boolean): boolean {
    if (!folded) {
      const fold = this.folds.get(block);
      fold?.dispose();
      this.folds.delete(block);
      block.folded = false;
      this.repaint(block);
      return true;
    }
    if (block.folded || !this.terminal.registerFold || !block.out) return false;
    const rows = this.foldRows(block);
    if (!rows) return false;
    const fold = this.terminal.registerFold(block.out, rows.count);
    if (!fold) return false;
    this.folds.set(block, fold);
    block.folded = true;
    this.repaint(block);
    return true;
  }

  /** Folds or unfolds `block`; when it cannot fold, says why (its output still on screen, or none). */
  toggleFold(block: CommandBlock): boolean {
    const done = this.setFolded(block, !block.folded);
    if (!done && !block.folded) {
      this.notice?.(outputRows(block) ? 'That command\u2019s output folds once it scrolls up off the screen.' : 'That command has no output to fold.');
    }
    return done;
  }

  private repaint(block: CommandBlock): void {
    const mark = this.marks.get(block);
    if (mark?.element) this.paint(mark.element, block);
  }

  /** Scrolls to the block above (-1) or below (1) the top of the view; past the last, to the bottom. */
  jump(dir: -1 | 1): CommandBlock | null {
    const top = this.terminal.buffer.active.viewportY;
    const block = this.blocks.nextFrom(top, dir);
    if (!block) {
      if (dir > 0) this.terminal.scrollToBottom();
      this.current = null;
      return null;
    }
    this.terminal.scrollToLine(block.head.line);
    this.current = block;
    return block;
  }

  /** The block keys act on: the one last jumped to, else the latest that has finished. */
  target(): CommandBlock | null {
    const list = this.blocks.blocks;
    if (this.current && list.includes(this.current)) return this.current;
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!.end) return list[i]!;
    return null;
  }

  dispose(): void {
    this.foldsChanged?.dispose();
    for (const mark of this.marks.values()) mark.dispose();
    for (const fold of this.folds.values()) fold.dispose();
    this.marks.clear();
    this.folds.clear();
  }
}
