/**
 * Find in a pane (Ctrl+Shift+F, the Mac's Cmd+F): a bar over the pane's top right finds text in its
 * scrollback, the rows in memory and the older ones in its scrollback store on disk (scrollback-store.ts),
 * newest first. Enter (or ↑) goes to the next older match, Shift+Enter (or ↓) to the next newer one, and the
 * match shown is selected and scrolled to; a match on disk is put back above the memory's top first, or
 * said to be beyond the scroll view's reach. Escape closes it and gives the pane its keyboard back. It
 * floats over the text, so the pane keeps its size (a resize would release the rows put back).
 */
import type { Terminal } from '@xterm/xterm';
import { warnWith } from './log';
import type { ScrollbackStore } from './scrollback-store';

/** Matches on disk asked for at most. */
const DISK_MATCHES = 1000;

/** A match: in memory at a buffer row (taken less the rows put back then, so it holds as they change), or on disk at a file row. */
type Match = { where: 'memory'; line: number; col: number; length: number } | { where: 'disk'; row: number };

type FindTerminal = Pick<Terminal, 'rows' | 'select' | 'scrollToLine' | 'clearSelection' | 'focus' | 'prependedScrollback'> & {
  buffer: { normal: { length: number; getLine(y: number): { translateToString(trim?: boolean): string; isWrapped: boolean } | undefined } };
};

/**
 * The matches of `query` in the buffer's rows, newest first, wrapped rows joined (a match starting in a
 * row's continuation is told at that row). `line` is the buffer row less `prepended`.
 * @internal Exported for its tests.
 */
export function memoryMatches(terminal: FindTerminal, query: string, caseSensitive: boolean): Match[] {
  if (!query) return [];
  const buffer = terminal.buffer.normal;
  const needle = caseSensitive ? query : query.toLowerCase();
  const found: Match[] = [];
  let row = 0;
  while (row < buffer.length) {
    // A logical line: this row and the wrapped ones after it.
    const rows: string[] = [];
    const start = row;
    do {
      rows.push(buffer.getLine(row)?.translateToString(false) ?? '');
      row++;
    } while (row < buffer.length && buffer.getLine(row)?.isWrapped);
    const text = rows.join('');
    const hay = caseSensitive ? text : text.toLowerCase();
    const width = rows[0]!.length || 1;
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
      const line = start + Math.floor(at / width);
      found.push({ where: 'memory', line: line - terminal.prependedScrollback, col: at % width, length: query.length });
    }
  }
  return found.reverse();
}

export class FindBar {
  readonly element: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly status: HTMLElement;
  private readonly caseButton: HTMLButtonElement;
  private caseSensitive = false;
  private matches: Match[] = [];
  private index = -1;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private searching = 0;

  constructor(
    private readonly container: HTMLElement,
    private readonly terminal: FindTerminal,
    private readonly store: () => ScrollbackStore | undefined,
  ) {
    const bar = document.createElement('div');
    bar.className = 'find-bar';
    bar.hidden = true;
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'find-bar-input';
    this.input.placeholder = 'Find';
    this.input.setAttribute('aria-label', 'Find in the pane');
    this.caseButton = this.button('Aa', 'Match case', () => {
      this.caseSensitive = !this.caseSensitive;
      this.caseButton.classList.toggle('find-bar-on', this.caseSensitive);
      this.caseButton.setAttribute('aria-pressed', String(this.caseSensitive));
      this.later(this.search());
    });
    this.caseButton.setAttribute('aria-pressed', 'false');
    this.status = document.createElement('span');
    this.status.className = 'find-bar-status';
    bar.append(
      this.input,
      this.status,
      this.caseButton,
      this.button('↑', 'Older match (Enter)', () => this.later(this.step(1))),
      this.button('↓', 'Newer match (Shift+Enter)', () => this.later(this.step(-1))),
      this.button('×', 'Close (Escape)', () => this.close()),
    );
    this.input.addEventListener('input', () => this.searchSoon());
    // Its keys are its own: the pane's key handling never sees them.
    bar.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.key === 'Enter' || e.key === 'F3') {
        e.preventDefault();
        this.later(this.step(e.shiftKey ? -1 : 1));
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        this.later(this.step(e.key === 'ArrowUp' ? 1 : -1));
      }
    });
    bar.addEventListener('keyup', (e) => e.stopPropagation());
    this.element = bar;
    container.classList.add('find-bar-host');
    container.appendChild(bar);
  }

  /** A search or step started from an event: a failure logged, never left unhandled. */
  private later(work: Promise<unknown>): void {
    work.catch(warnWith('find', 'Find failed:'));
  }

  private button(text: string, title: string, act: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'find-bar-button';
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', act);
    return b;
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  /** Shown with the keyboard in its field; `query` (a selection) starts it. */
  open(query?: string): void {
    this.element.hidden = false;
    if (query) this.input.value = query;
    this.input.focus();
    this.input.select();
    if (this.input.value) this.later(this.search());
  }

  close(): void {
    this.element.hidden = true;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.terminal.focus();
  }

  private searchSoon(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.later(this.search());
    }, 150);
  }

  /** The matches found anew, the newest shown. */
  async search(): Promise<void> {
    const run = ++this.searching;
    const query = this.input.value;
    const memory = memoryMatches(this.terminal, query, this.caseSensitive);
    this.matches = memory;
    this.index = -1;
    this.show(memory.length ? 'Finding…' : query ? 'Finding on disk…' : '');
    const store = this.store();
    const disk = store && query ? await store.search(query, this.caseSensitive, DISK_MATCHES) : [];
    if (run !== this.searching) return;
    this.matches = [...memory, ...disk.map((row): Match => ({ where: 'disk', row }))];
    if (!this.matches.length) {
      this.terminal.clearSelection();
      this.show(query ? 'No matches' : '');
      return;
    }
    await this.step(1);
  }

  /** The next older (1) or newer (-1) match shown. */
  async step(direction: 1 | -1): Promise<void> {
    if (!this.matches.length) return;
    this.index = this.index < 0 ? 0 : (this.index + direction + this.matches.length) % this.matches.length;
    const match = this.matches[this.index]!;
    if (match.where === 'disk') {
      const store = this.store();
      if (!store || !(await store.reveal(match.row))) {
        this.terminal.clearSelection();
        this.show(`${this.count()}: beyond the scroll view, ${(store?.unseen ?? 0) - match.row} lines above it`);
        return;
      }
      // Its row is the buffer's (row less the rows still on disk); its place in it found there.
      const line = match.row - store.unseen;
      const text = this.terminal.buffer.normal.getLine(line)?.translateToString(false) ?? '';
      const query = this.input.value;
      const col = Math.max(0, (this.caseSensitive ? text : text.toLowerCase()).indexOf(this.caseSensitive ? query : query.toLowerCase()));
      this.reveal(line, col, query.length);
    } else {
      this.reveal(match.line + this.terminal.prependedScrollback, match.col, match.length);
    }
    this.show(this.count());
  }

  private reveal(line: number, col: number, length: number): void {
    this.terminal.select(col, line, length);
    this.terminal.scrollToLine(Math.max(0, line - Math.floor(this.terminal.rows / 2)));
  }

  private count(): string {
    return `${this.index + 1} of ${this.matches.length}${this.matches.length >= DISK_MATCHES ? '+' : ''}`;
  }

  private show(text: string): void {
    this.status.textContent = text;
  }

  dispose(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searching++;
    this.element.remove();
  }
}
