/**
 * What hints find on screen (experimental flag `hints`): URLs, paths (absolute, `~`, or relative to the
 * pane's folder), `file:line[:col]`, git hashes, IP addresses and email addresses, and the user's own
 * patterns (Settings' `hintPatterns`), each with what choosing it does. Found row by row in the rows shown;
 * where two overlap, the one found first in this order wins.
 */

export type HintAction = 'open' | 'copy' | 'editor' | 'preview';
export type HintKind = 'url' | 'fileLine' | 'path' | 'hash' | 'ip' | 'email' | 'user';

export interface HintMatch {
  /** Its row in the view (0 at the top) and its first column; `length` columns long. */
  row: number;
  col: number;
  length: number;
  text: string;
  kind: HintKind;
  action: HintAction;
  /** For `fileLine`: the path, line and column. */
  file?: { path: string; line: number; col: number | null };
}

export interface UserPattern {
  pattern: string;
  action: HintAction;
}

const ACTIONS: readonly HintAction[] = ['open', 'copy', 'editor', 'preview'];

/** A user pattern's regular expression is at most this long, and finds at most this many matches a row. */
const MAX_PATTERN_CHARS = 500;
const MAX_PER_ROW = 50;

/** Settings' hintPatterns as read: those with a pattern that compiles and a known action, at most 32. */
export function parseHintPatterns(raw: unknown): UserPattern[] {
  if (!Array.isArray(raw)) return [];
  const out: UserPattern[] = [];
  for (const item of raw.slice(0, 32)) {
    if (!item || typeof item !== 'object') continue;
    const { pattern, action } = item as { pattern?: unknown; action?: unknown };
    if (typeof pattern !== 'string' || !pattern || pattern.length > MAX_PATTERN_CHARS) continue;
    if (!ACTIONS.includes(action as HintAction)) continue;
    try { new RegExp(pattern, 'g'); } catch { continue; }
    out.push({ pattern, action: action as HintAction });
  }
  return out;
}

const BUILT_IN: { kind: HintKind; re: RegExp; action: HintAction }[] = [
  { kind: 'url', re: /\b(?:https?|ftp|file):\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}]|\bmailto:[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}]/g, action: 'open' },
  { kind: 'email', re: /\b[\w.+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, action: 'open' },
  { kind: 'ip', re: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5})?\b/g, action: 'copy' },
  // file:line[:col]: a path with an extension, then :line, and maybe :col.
  // A drive is one letter standing alone before :/ or :\ (not the x of Fux:/mnt).
  { kind: 'fileLine', re: /(?:(?<![\w.@+:-])[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|[\\/])?(?:[\w.@+-]+[\\/])*[\w.@+-]+\.[A-Za-z0-9]{1,10}:\d+(?::\d+)?\b/g, action: 'editor' },
  // Paths: absolute (/x, C:\x), from home (~/x), or relative with a separator (./x, a/b.c).
  { kind: 'path', re: /(?:(?<![\w.@+:-])[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|\/)(?:[\w.@+-]+[\\/]?)+|\b(?:[\w.@+-]+[\\/])+[\w.@+-]+\.[A-Za-z0-9]{1,10}\b/g, action: 'open' },
  { kind: 'hash', re: /\b[0-9a-f]{7,40}\b/g, action: 'copy' },
];

/** Whether a hash candidate looks like one: letters and digits both (not a plain number or word). */
const hashLike = (s: string) => /[a-f]/.test(s) && /\d/.test(s);

/** The matches in `rows` (the text of each row shown, top first): the user's patterns first, then the built-in ones. */
export function findHints(rows: readonly string[], user: readonly UserPattern[] = [], layout?: RowLayout): HintMatch[] {
  if (layout) return findInLines(rows, user, layout);
  const out: HintMatch[] = [];
  const patterns = [
    ...user.map((u) => ({ kind: 'user' as HintKind, re: new RegExp(u.pattern, 'g'), action: u.action })),
    ...BUILT_IN,
  ];
  rows.forEach((text, row) => {
    const taken: [number, number][] = [];
    const free = (a: number, b: number) => taken.every(([x, y]) => b <= x || a >= y);
    for (const p of patterns) {
      p.re.lastIndex = 0;
      let n = 0;
      for (const m of text.matchAll(p.re)) {
        if (++n > MAX_PER_ROW) break;
        const found = m[0];
        if (!found) continue;
        const col = m.index!;
        if (!free(col, col + found.length)) continue;
        if (p.kind === 'hash' && !hashLike(found)) continue;
        if (p.kind === 'path' && found.length < 3) continue;
        taken.push([col, col + found.length]);
        const match: HintMatch = { row, col, length: found.length, text: found, kind: p.kind, action: p.action };
        if (p.kind === 'fileLine') {
          const fl = /^(.*?):(\d+)(?::(\d+))?$/.exec(found)!;
          match.file = { path: fl[1]!, line: Number(fl[2]), col: fl[3] ? Number(fl[3]) : null };
        }
        out.push(match);
      }
    }
  });
  return out.sort((a, b) => a.row - b.row || a.col - b.col);
}

/** How the rows lie: `wrapped[i]` when row i goes on from row i-1 (the terminal wrapped it), `cols` the
 * view's width. A wrapped row's predecessor is given at its full width. */
interface RowLayout {
  wrapped: readonly boolean[];
  cols: number;
}

/** findHints over the lines the wrapped rows make, each match put back at the row and column it starts. */
function findInLines(rows: readonly string[], user: readonly UserPattern[], { wrapped, cols }: RowLayout): HintMatch[] {
  const lines: { row: number; text: string }[] = [];
  rows.forEach((text, row) => {
    const last = lines[lines.length - 1];
    if (wrapped[row] && last) last.text += text;
    else lines.push({ row, text });
  });
  const out: HintMatch[] = [];
  for (const line of lines) {
    for (const m of findHints([line.text], user)) {
      out.push({ ...m, row: line.row + Math.floor(m.col / cols), col: m.col % cols });
    }
  }
  return out.sort((a, b) => a.row - b.row || a.col - b.col);
}

/** The letters labels are made of: the home row first. */
const LETTERS = 'asdfjklghqwertyuiopzxcvbnm';

/** A label for each of `count` matches: one letter while they fit, else two for every one (so none is another's prefix). */
export function hintLabels(count: number): string[] {
  if (count <= LETTERS.length) return [...LETTERS.slice(0, count)];
  const out: string[] = [];
  for (const a of LETTERS) for (const b of LETTERS) { if (out.length < count) out.push(a + b); }
  return out;
}

/** Joins `path` to `cwd` the way the pane's shell would read it; `home` for `~`. Null when it cannot be told. */
export function resolvePath(path: string, cwd: string | null, home: string | null): string | null {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\\\')) return path;
  if (/^~[\\/]/.test(path)) return home ? `${home.replace(/[\\/]+$/, '')}${path.slice(1)}` : null;
  if (!cwd) return null;
  const sep = cwd.includes('\\') && !cwd.includes('/') ? '\\' : '/';
  return `${cwd.replace(/[\\/]+$/, '')}${sep}${path.replace(/^\.[\\/]/, '')}`;
}

/** `path` (absolute) as a file: URL. */
export function fileUrl(path: string): string {
  const slashed = path.replace(/\\/g, '/');
  const withRoot = /^[A-Za-z]:\//.test(slashed) ? `/${slashed}` : slashed;
  return `file://${encodeURI(withRoot).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
}

/** What a preview can show of `path`, by its extension: an image, text, or nothing. */
export function previewKind(path: string): 'image' | 'text' | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'].includes(ext)) return 'image';
  if (['md', 'markdown', 'txt', 'log', 'json', 'toml', 'yaml', 'yml', 'csv', 'ini', 'cfg', 'conf'].includes(ext)) return 'text';
  return null;
}

/** The editor URL Settings' `hintsEditorUrl` makes for a file and line: its {file}, {line} and {col} filled. */
export function editorUrl(template: string, file: string, line: number, col: number | null): string {
  return template
    .replace(/\{file\}/g, file.replace(/\\/g, '/'))
    .replace(/\{line\}/g, String(line))
    .replace(/\{col\}/g, String(col ?? 1));
}
