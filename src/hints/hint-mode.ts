/**
 * Hints in a pane (experimental flag `hints`): its key (Ctrl+Shift+Space by default) labels every match in
 * the rows shown (patterns.ts) with one or two letters; typing a label acts on its match (opens it, copies
 * it, opens it in the editor or shows a preview), Shift with the label copies it instead. Escape, or a key
 * that is no label, leaves without acting. The pane's program hears none of these keys.
 */
import type { Terminal } from '@xterm/xterm';
import { cellMetrics } from '../cell-metrics';
import { findHints, hintLabels, type HintMatch, type UserPattern } from './patterns';

interface HintActions {
  /** Does `match`'s action; `copy` when Shift was held with its label. */
  act(match: HintMatch, copy: boolean): void;
  /** The user's own patterns (Settings' hintPatterns). */
  patterns(): readonly UserPattern[];
}

export class HintMode {
  private layer: HTMLElement | null = null;
  private labelled: { label: string; match: HintMatch; el: HTMLElement }[] = [];
  private typed = '';

  constructor(private readonly terminal: Terminal, private readonly container: HTMLElement, private readonly actions: HintActions) {}

  get active(): boolean {
    return this.layer !== null;
  }

  /** The text of each row shown, top first, and which go on from the row above (wrapped): a row the next
   * goes on from is kept at its full width, so a match across the wrap is found whole. */
  private shownRows(): { rows: string[]; wrapped: boolean[] } {
    const buffer = this.terminal.buffer.active;
    const rows: string[] = [];
    const wrapped: boolean[] = [];
    for (let y = 0; y < this.terminal.rows; y++) {
      const next = buffer.getLine(buffer.viewportY + y + 1);
      const goesOn = y + 1 < this.terminal.rows && next?.isWrapped === true;
      rows.push(buffer.getLine(buffer.viewportY + y)?.translateToString(!goesOn) ?? '');
      wrapped.push(y > 0 && buffer.getLine(buffer.viewportY + y)?.isWrapped === true);
    }
    return { rows, wrapped };
  }

  /** Labels the matches shown; false (and nothing shown) when there are none. */
  enter(): boolean {
    this.exit();
    const screen = this.container.querySelector<HTMLElement>('.xterm-screen');
    const cell = cellMetrics(this.terminal);
    if (!screen || !cell) return false;
    const { rows, wrapped } = this.shownRows();
    const matches = findHints(rows, this.actions.patterns(), { wrapped, cols: this.terminal.cols });
    if (matches.length === 0) return false;
    const labels = hintLabels(matches.length);
    const layer = document.createElement('div');
    layer.className = 'hint-layer';
    this.labelled = matches.map((match, i) => {
      const el = document.createElement('span');
      el.className = 'hint-label';
      el.textContent = labels[i]!;
      el.dataset.hint = match.text;
      el.style.left = `${match.col * cell.width}px`;
      el.style.top = `${match.row * cell.height}px`;
      const under = document.createElement('span');
      under.className = 'hint-match';
      under.style.left = `${match.col * cell.width}px`;
      under.style.top = `${match.row * cell.height}px`;
      under.style.width = `${match.length * cell.width}px`;
      under.style.height = `${cell.height}px`;
      layer.append(under, el);
      return { label: labels[i]!, match, el };
    });
    screen.append(layer);
    this.layer = layer;
    this.typed = '';
    return true;
  }

  exit(): void {
    this.layer?.remove();
    this.layer = null;
    this.labelled = [];
    this.typed = '';
  }

  /** A key while active: true always (the mode takes the keys); acts and leaves once a label is typed. */
  handleKey(event: KeyboardEvent): boolean {
    if (event.type !== 'keydown') return true;
    event.preventDefault();
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return true;
    if (event.key === 'Escape') { this.exit(); return true; }
    if (event.key === 'Backspace') { this.typed = this.typed.slice(0, -1); this.mark(); return true; }
    const letter = event.key.length === 1 ? event.key.toLowerCase() : '';
    if (!/^[a-z]$/.test(letter)) { this.exit(); return true; }
    this.typed += letter;
    const exact = this.labelled.find((l) => l.label === this.typed);
    if (exact) {
      const match = exact.match;
      this.exit();
      this.actions.act(match, event.shiftKey);
      return true;
    }
    if (!this.labelled.some((l) => l.label.startsWith(this.typed))) this.exit();
    else this.mark();
    return true;
  }

  /** Dims the labels the letters typed so far rule out. */
  private mark(): void {
    for (const l of this.labelled) l.el.classList.toggle('hint-label-out', !l.label.startsWith(this.typed));
  }

  /** Acts on the match labelled `label` as if it were typed (the harness). */
  choose(label: string, copy = false): HintMatch | null {
    const found = this.labelled.find((l) => l.label === label);
    if (!found) return null;
    this.exit();
    this.actions.act(found.match, copy);
    return found.match;
  }

  /** The labels shown and what each labels (the harness). */
  shown(): { label: string; text: string; kind: string }[] {
    return this.labelled.map((l) => ({ label: l.label, text: l.match.text, kind: l.match.kind }));
  }

  dispose(): void {
    this.exit();
  }
}
