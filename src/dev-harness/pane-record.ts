/**
 * What a program wrote to a pane, and the attributes its cells hold (the dev harness's pane.record and
 * pane.cells): for a colour that is drawn wrong, the bytes the program sent (after ConPTY on Windows)
 * and what xterm made of them, side by side.
 */
import type { IBufferCell, Terminal } from '@xterm/xterm';
import type { ViewLeaf } from '../split-view';

/** The most text kept for one pane (the earliest kept). */
const RECORD_MAX = 4 * 1024 * 1024;

/** The most prompt marks a record lists (the latest). */
const MAX_MARKS = 200;

const records = new WeakMap<Terminal, { text: string; since: number; exchanges: string[] }>();

/** A query a program sends a terminal (device attributes, version, cursor place, a colour, the keyboard protocol). */
const QUERY = /\x1b\[[>=]?0?c|\x1b\[>0q|\x1b\[6n|\x1b\[\?u|\x1b\][0-9;]*\?(\x07|\x1b\\)/g;

/**
 * pane.record: with `start`, everything written to the pane's terminal from now on is kept (its write
 * wrapped); then what was kept, summed up: each SGR (CSI m), OSC and other control sequence the program
 * sent, with how many times, and the text around the first `around` match, escaped; and the shell's prompt
 * marks (OSC 133) in the order sent, each one's data (`A`, `B;aid=x`, `D;0`), the last MAX_MARKS of them.
 */
export function paneRecord(leaf: ViewLeaf, start: boolean, around?: string) {
  const t = leaf.terminal;
  if (start && !records.has(t)) {
    const record = { text: '', since: performance.now(), exchanges: [] as string[] };
    records.set(t, record);
    const note = (dir: string, s: string) => {
      if (record.exchanges.length < 60) record.exchanges.push(`${Math.round(performance.now() - record.since)} ms ${dir} ${escape(s)}`);
    };
    // What the terminal answers (its replies go to the program as input), with when.
    t.onData((d) => { if (d.startsWith('\x1b')) note('reply', d); });
    const write = t.write.bind(t);
    t.write = (data: string | Uint8Array, callback?: () => void) => {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
      if (record.text.length < RECORD_MAX) record.text += text.slice(0, RECORD_MAX - record.text.length);
      for (const m of text.matchAll(QUERY)) note('query', m[0]);
      write(data, callback);
    };
  }
  const text = records.get(t)?.text ?? '';
  const count = (re: RegExp) => {
    const seen = new Map<string, number>();
    for (const m of text.matchAll(re)) seen.set(m[0], (seen.get(m[0]) ?? 0) + 1);
    return [...seen].sort((a, b) => b[1] - a[1]).slice(0, 80).map(([s, n]) => `${escape(s)} x${n}`);
  };
  let context: string | null = null;
  if (around) {
    const at = text.indexOf(around);
    if (at >= 0) context = escape(text.slice(Math.max(0, at - 600), at + 600));
  }
  return {
    bytes: text.length,
    sgr: count(/\x1b\[[0-9;:]*m/g),
    osc: count(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g),
    other: count(/\x1b\[[?>=<]?[0-9;]*[a-ln-zA-Z@`{|}~]/g).filter((s) => !/[HABCDGJKX]\b/.test(s)).slice(0, 40),
    context,
    marks: [...text.matchAll(/\x1b\]133;([^\x07\x1b]*)(?:\x07|\x1b\\)/g)].map((m) => m[1]).slice(-MAX_MARKS),
    exchanges: records.get(t)?.exchanges ?? [],
  };
}

/** A control character or escape shown as \xNN. */
function escape(s: string): string {
  return s.replace(/[\x00-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

/** A cell's colour as stored: default, a palette index, or a true colour. */
function colourOf(mode: 'fg' | 'bg', cell: IBufferCell): string {
  const isDefault = mode === 'fg' ? cell.isFgDefault() : cell.isBgDefault();
  if (isDefault) return 'default';
  const value = mode === 'fg' ? cell.getFgColor() : cell.getBgColor();
  const rgb = mode === 'fg' ? cell.isFgRGB() : cell.isBgRGB();
  return rgb ? `#${value.toString(16).padStart(6, '0')}` : `p${value}`;
}

/**
 * pane.cells: the screen's rows `from` to `to` (viewport rows; all of them by default) as runs of cells
 * with the same attributes: their text, foreground and background as stored, and inverse, bold, dim.
 * Rows of spaces in the default colours are left out.
 */
export function paneCells(leaf: ViewLeaf, from = 0, to?: number) {
  const t = leaf.terminal;
  const buffer = t.buffer.active;
  const rows: { row: number; runs: string[] }[] = [];
  const end = Math.min(to ?? t.rows, t.rows);
  for (let row = Math.max(0, from); row < end; row++) {
    const line = buffer.getLine(buffer.viewportY + row);
    if (!line) continue;
    const runs: string[] = [];
    let key = '';
    let textRun = '';
    let col0 = 0;
    const flush = () => {
      if (textRun && (textRun.trim() || key !== 'fg default bg default')) runs.push(`${col0}: ${JSON.stringify(textRun)} ${key}`);
    };
    for (let col = 0; col < t.cols; col++) {
      const cell = line.getCell(col);
      if (!cell) continue;
      const k = `fg ${colourOf('fg', cell)} bg ${colourOf('bg', cell)}${cell.isInverse() ? ' inverse' : ''}${cell.isBold() ? ' bold' : ''}${cell.isDim() ? ' dim' : ''}`;
      if (k !== key) {
        flush();
        key = k;
        textRun = '';
        col0 = col;
      }
      textRun += cell.getChars() || ' ';
    }
    flush();
    if (runs.length) rows.push({ row, runs });
  }
  return { rows };
}
