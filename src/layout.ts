/**
 * The saved shape of windows, tabs and panes: what `session/<window>.json`
 * and `presets/<name>.json` hold. Pure data and functions, so the files can
 * be checked and round-tripped without a window.
 */

import { parsePageOptionsMap, type PageOptions } from './background-options';
import { hasControls, withoutControls, withoutFormat } from './plain-text';

export interface PaneLayout {
  type: 'pane';
  /** Stable across restarts; the shell sees it as TERMPAPER_PANE_ID. */
  id: string;
  /** Shell program, or null for the default shell. */
  shell: string | null;
  /** Folder the pane is configured to start in, or null for the default. */
  startCwd: string | null;
  /** Folder the shell last reported; a restore starts here when known. */
  cwd: string | null;
  /** Command typed into the shell once it starts, or null. */
  command: string | null;
  /** The last command sent from the shell's prompt (last-command.ts): typed, never run, when the pane is restored. */
  lastCommand?: string | null;
  /** The pane's previous commands, the newest first (command-history.ts): offered in its menu, never run. */
  history?: string[];
  /** The pane's own background (Pane Settings' Background): each field set is the pane's, the rest the window's. */
  background?: PaneBackground;
  /** When the pane last received bytes (ms since the epoch): its bar's change time once restored. */
  changedAt?: number;
  /** The pane's own theme's name (experimental `themes`): a file in themes/. */
  theme?: string;
}

/**
 * A pane's own background, over the window's (Settings'): each field it has is the pane's; one it does not
 * have is the window's ("Use the window's"). `type` may also be `none`: the background color alone.
 */
export interface PaneBackground {
  type?: 'image' | 'webpage' | 'none';
  /** An image file's full path. */
  imagePath?: string;
  /** A webpage: a full path, `~/...`, a `file:` or an `http(s)` address. */
  pageUrl?: string;
  pageNetwork?: boolean;
  /** How much of the image or the page shows through the background color, 0 to 100. */
  opacity?: number;
  screenSpace?: boolean;
  /** The pane's own options of background webpages, by address, over the window's (background-options.ts). */
  pageOptions?: Record<string, PageOptions>;
}

export interface SplitLayout {
  type: 'split';
  direction: 'horizontal' | 'vertical';
  /** Fractions of the container, one per child, summing to 1. */
  sizes: number[];
  children: LayoutNode[];
}

export type LayoutNode = PaneLayout | SplitLayout;

export interface TabLayout {
  shellName: string;
  /** The tab's label when saved, shown when choosing windows to restore. */
  title?: string;
  focusedPane: string | null;
  root: LayoutNode;
  /** Settings' This Tab: Maximize Focused Pane, saved only while on. */
  maximizeFocusedPane?: true;
}

/** Logical pixels, as the window API reports them after scaling. */
export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
  /** False where the window's place was never known (Wayland, KWin not read): x and y mean nothing. */
  placed?: false;
}

export interface WindowLayout {
  version: 1;
  /** Stable window id; the session file is named after it. */
  id: string;
  bounds: WindowBounds | null;
  activeTab: number;
  tabs: TabLayout[];
  /**
   * Maximize Focused Pane as a window saved it before it was each tab's: read (parseWindowLayout turns it on
   * in each of the window's tabs), never written. Kept for a parked window, whose tabs carry no flag of their own.
   */
  maximizeFocusedPane?: true;
}

/**
 * JSON with object keys sorted at every level, two-space indent and a final
 * newline, so the same state always produces the same bytes and files diff
 * and merge cleanly.
 */
export function stableStringify(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as object).sort()) {
        const child = (v as Record<string, unknown>)[key];
        if (child !== undefined) out[key] = sort(child);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value), null, 2) + '\n';
}

/** `sizes` made valid for `n` children: positive, rounded, summing to 1; equal if unusable. */
export function normalizeSizes(sizes: unknown, n: number): number[] {
  const nums = Array.isArray(sizes) && sizes.length === n
    && sizes.every((s) => typeof s === 'number' && Number.isFinite(s) && s > 0)
    ? (sizes as number[]) : Array(n).fill(1);
  const total = nums.reduce((a, b) => a + b, 0);
  return nums.map((s) => Math.round((s / total) * 10000) / 10000);
}

/**
 * The saved files are read carefully (they may come from elsewhere: a window set picked with Load..., a
 * file edited by hand, a later build's): only the keys this code knows are read, the rest ignored; each
 * value read is checked for its type and size, and what the app itself might make is clamped rather
 * than refused. A command, a last command and a title lose their control and format characters
 * (plain-text.ts); one too long is not used (never run or typed cut short). A path with such a
 * character is not used (the pane starts in the default folder or shell). A pane without a usable id is
 * left out, and a split keeps its other children. A file of a later version is not read at all.
 */
const LIMITS = { id: 128, path: 4096, command: 4096, title: 1024, shellName: 256, children: 64, depth: 32, tabs: 256, history: 16 } as const;

/** The version of the saved files this code reads and writes. */
const VERSION = 1;

/** An object's own fields, or null if it is not a plain object. */
function fields(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

/** A path: a string of at most LIMITS.path with no control or format character, else null. */
function path(v: unknown): string | null {
  return typeof v === 'string' && v && v.length <= LIMITS.path && !hasControls(v) ? v : null;
}

/** A command to run or type: plain (plain-text.ts), and null if it is too long to keep whole. */
function command(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > LIMITS.command) return null;
  return withoutControls(v) || null;
}

/**
 * A pane's own background read from a file: its fields of the right type and size (a path or an address
 * plain, the opacity clamped), the others left out; null with none.
 * @internal Exported for its tests.
 */
export function parsePaneBackground(raw: unknown): PaneBackground | null {
  const r = fields(raw);
  if (!r) return null;
  const out: PaneBackground = {};
  if (r.type === 'image' || r.type === 'webpage' || r.type === 'none') out.type = r.type;
  const imagePath = path(r.imagePath);
  if (imagePath) out.imagePath = imagePath;
  const pageUrl = typeof r.pageUrl === 'string' ? path(r.pageUrl.trim()) : null;
  if (pageUrl) out.pageUrl = pageUrl;
  if (typeof r.pageNetwork === 'boolean') out.pageNetwork = r.pageNetwork;
  if (typeof r.opacity === 'number' && Number.isFinite(r.opacity)) out.opacity = Math.round(Math.max(0, Math.min(100, r.opacity)));
  if (typeof r.screenSpace === 'boolean') out.screenSpace = r.screenSpace;
  const pageOptions = parsePageOptionsMap(r.pageOptions);
  if (Object.keys(pageOptions).length) out.pageOptions = pageOptions;
  return Object.keys(out).length > 0 ? out : null;
}

/** A pane's previous commands: each a command (`command`), once, at most LIMITS.history; [] if none is. */
function commands(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const kept: string[] = [];
  for (const c of v.slice(0, LIMITS.history)) {
    const text = command(c)?.trim();
    if (text && !kept.includes(text)) kept.push(text);
  }
  return kept;
}

/** A label shown (a tab's title, its shell's name): plain, and cut to `max`. */
function label(v: unknown, max: number): string | null {
  return typeof v === 'string' ? withoutControls(v).slice(0, max) || null : null;
}

/** An id: letters, digits, `-` and `_`; null if not one. */
function id(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v) && v.length <= LIMITS.id ? v : null;
}

/** Whether a saved file says it is of a later version than this code reads (it is kept, not read). */
export function isLaterVersion(raw: unknown): boolean {
  const v = fields(raw)?.version;
  return typeof v === 'number' && v > VERSION;
}

/** A layout node read from a file, or null if it can't be used; bad children are dropped. */
function parseLayoutNode(raw: unknown, depth = 0): LayoutNode | null {
  const r = fields(raw);
  if (!r || depth > LIMITS.depth) return null;
  if (r.type === 'pane') {
    const paneId = id(r.id);
    if (!paneId) return null;
    const lastCommand = command(r.lastCommand);
    const history = commands(r.history);
    const background = parsePaneBackground(r.background);
    const changedAt = positive(r.changedAt) ?? undefined;
    const theme = typeof r.theme === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(r.theme) ? r.theme : null;
    return {
      type: 'pane', id: paneId, shell: path(r.shell), startCwd: path(r.startCwd), cwd: path(r.cwd), command: command(r.command),
      ...(lastCommand ? { lastCommand } : {}),
      ...(history.length > 0 ? { history } : {}),
      ...(background ? { background } : {}),
      ...(changedAt !== undefined ? { changedAt } : {}),
      ...(theme ? { theme } : {}),
    };
  }
  if (r.type === 'split' && (r.direction === 'horizontal' || r.direction === 'vertical') && Array.isArray(r.children)) {
    const kept: { node: LayoutNode; size: unknown }[] = [];
    r.children.slice(0, LIMITS.children).forEach((c, i) => {
      const node = parseLayoutNode(c, depth + 1);
      if (node) kept.push({ node, size: Array.isArray(r.sizes) ? r.sizes[i] : undefined });
    });
    const [only, ...others] = kept;
    if (!only) return null;
    if (others.length === 0) return only.node;
    const sizes = kept.map((k) => k.size);
    return { type: 'split', direction: r.direction, sizes: normalizeSizes(sizes, kept.length), children: kept.map((k) => k.node) };
  }
  return null;
}

function parseBounds(raw: unknown): WindowBounds | null {
  const r = fields(raw);
  if (!r) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const [x, y, width, height] = [num(r.x), num(r.y), num(r.width), num(r.height)];
  if (x === null || y === null || width === null || height === null || width < 100 || height < 80) return null;
  return { x, y, width, height, maximized: r.maximized === true, ...(r.placed === false ? { placed: false as const } : {}) };
}

/** A tab read from a file, or null if it can't be used. */
function parseTab(raw: unknown): TabLayout | null {
  const tr = fields(raw);
  const root = tr && parseLayoutNode(tr.root);
  if (!tr || !root) return null;
  const ids = paneLayouts(root).map((p) => p.id);
  const focused = id(tr.focusedPane);
  const title = label(tr.title, LIMITS.title);
  return {
    shellName: label(tr.shellName, LIMITS.shellName) ?? 'Terminal',
    ...(title ? { title } : {}),
    focusedPane: focused && ids.includes(focused) ? focused : null,
    root,
    ...(tr.maximizeFocusedPane === true ? { maximizeFocusedPane: true as const } : {}),
  };
}

/** A window layout read from a file, or null if it holds no usable tab or is of a later version. */
export function parseWindowLayout(raw: unknown): WindowLayout | null {
  const r = fields(raw);
  if (!r || isLaterVersion(r) || !Array.isArray(r.tabs)) return null;
  const legacyMaximize = r.maximizeFocusedPane === true;
  const tabs = r.tabs.slice(0, LIMITS.tabs).map(parseTab).filter((t): t is TabLayout => t !== null)
    // Saved before Maximize Focused Pane was each tab's: on in every tab of the window.
    .map((t) => (legacyMaximize ? { ...t, maximizeFocusedPane: true as const } : t));
  if (tabs.length === 0) return null;
  const active = typeof r.activeTab === 'number' && Number.isInteger(r.activeTab) ? r.activeTab : 0;
  return {
    version: 1,
    id: id(r.id) ?? '',
    bounds: parseBounds(r.bounds),
    activeTab: Math.max(0, Math.min(active, tabs.length - 1)),
    tabs,
    ...(legacyMaximize ? { maximizeFocusedPane: true as const } : {}),
  };
}

/** A pane's saved history is at most this long (its 1,000 rows, with colors, are far less). */
const MAX_HISTORY_CHARS = 8 * 1024 * 1024;

/**
 * Panes' history read from a file (by pane id): an entry whose key is not an id or whose value is not a
 * string of at most MAX_HISTORY_CHARS is left out; the rest lose their format characters (plain-text.ts),
 * so no file's history shows reordered or hidden text in a pane.
 */
export function parseScrollback(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (id(k) && typeof v === 'string' && v.length <= MAX_HISTORY_CHARS) out[k] = withoutFormat(v);
  }
  return out;
}

/** Every pane in the layout, in order. */
export function paneLayouts(node: LayoutNode): PaneLayout[] {
  return node.type === 'pane' ? [node] : node.children.flatMap(paneLayouts);
}

/**
 * Where a pane's shell starts, at every start (a restore, a preset, a shell switched or restarted): its
 * starting folder (Pane settings) when it has one; the folder it was last in only when it has none.
 */
export function spawnCwd(pane: Pick<PaneLayout, 'cwd' | 'startCwd'>): string | null {
  return pane.startCwd ?? pane.cwd;
}

/** A copy of the layout with fresh pane ids from `newId`; `focusedPane` follows. */
export function withFreshIds(tabs: TabLayout[], newId: () => string): TabLayout[] {
  return tabs.map((tab) => {
    const ids = new Map<string, string>();
    const copy = (node: LayoutNode): LayoutNode => {
      if (node.type === 'split') return { ...node, sizes: [...node.sizes], children: node.children.map(copy) };
      const id = newId();
      ids.set(node.id, id);
      return { ...node, id };
    };
    const root = copy(tab.root);
    return { ...tab, root, focusedPane: tab.focusedPane ? ids.get(tab.focusedPane) ?? null : null };
  });
}

/**
 * The layout as a preset keeps it: each pane starts where it is now unless it
 * has its own starting folder, and the transient last-folder, last command and
 * previous commands are dropped.
 */
export function asPreset(tabs: TabLayout[]): TabLayout[] {
  const strip = (node: LayoutNode): LayoutNode => {
    if (node.type === 'split') return { ...node, children: node.children.map(strip) };
    const { lastCommand: _lastCommand, history: _history, ...pane } = node;
    return { ...pane, startCwd: node.startCwd ?? node.cwd, cwd: null };
  };
  return tabs.map(({ title: _title, ...tab }) => ({ ...tab, root: strip(tab.root) }));
}

/**
 * When a saved window was last in use: when it closed, or, if it never
 * closed cleanly (a crash), when it was last saved. 0 if neither is known.
 */
export function lastActive(raw: unknown): number {
  const r = fields(raw);
  return r ? Math.max(positive(r.savedAt) ?? 0, positive(r.closedAt) ?? 0) : 0;
}

/** A time or an id that is a positive finite number, else null. */
function positive(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/** When a saved window was closed (ms since the epoch); null if it was open when the app ended. */
export function closedAt(raw: unknown): number | null {
  return positive(fields(raw)?.closedAt);
}

/** Windows closed within this long of the last one closed went as the app quit. */
const CLOSED_TOGETHER_MS = 10_000;

/** The run (app start time, ms) that last saved a window; 0 if unknown (saved before runs were). */
export function runIdOf(raw: unknown): number {
  return positive(fields(raw)?.runId) ?? 0;
}

/**
 * The saved windows to keep at start: the last state, the windows of the
 * newest run (the last time the app ran). If they all closed, the app quit,
 * and those closed within CLOSED_TOGETHER_MS of the last one went with it; if
 * any did not (a crash, or killed), the ones still open come back and the
 * ones closed while the app ran on do not. Windows of earlier runs (the run
 * after them started with a new window, or a window set, instead) are not the
 * last state, and go.
 */
export function keptAtStart<T>(saved: T[], of: (w: T) => { runId: number; closedAt: number | null }): { keep: T[]; drop: T[] } {
  const newestRun = Math.max(0, ...saved.map((w) => of(w).runId));
  const run = saved.filter((w) => of(w).runId === newestRun);
  const times = run.map((w) => of(w).closedAt);
  const crashed = times.some((t) => t === null);
  const lastClosed = Math.max(0, ...times.map((t) => t ?? 0));
  const keep: T[] = [];
  const drop: T[] = [];
  for (const w of saved) {
    const { runId, closedAt } = of(w);
    const kept = runId === newestRun
      && (crashed ? closedAt === null : closedAt !== null && closedAt >= lastClosed - CLOSED_TOGETHER_MS);
    (kept ? keep : drop).push(w);
  }
  return { keep, drop };
}

/** "just now", "5 minutes ago", "2 days ago": how long before `now` a time was. */
export function timeAgo(then: number, now: number): string {
  if (then <= 0) return 'some time ago';
  const s = Math.max(0, Math.floor((now - then) / 1000));
  if (s < 60) return 'just now';
  const units: [number, string][] = [[60 * 60 * 24 * 365, 'year'], [60 * 60 * 24 * 30, 'month'], [60 * 60 * 24 * 7, 'week'], [60 * 60 * 24, 'day'], [60 * 60, 'hour'], [60, 'minute']];
  for (const [size, name] of units) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

/**
 * A tab template read from a file (`{version, name, tab}`), as a tab layout
 * with the same pane ids as the file, or null if it holds no usable tab.
 */
export function parseTemplate(raw: unknown): TabLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  if (isLaterVersion(raw)) return null;
  return parseWindowLayout({ tabs: [(raw as Record<string, unknown>).tab] })?.tabs[0] ?? null;
}

/** Names a preset or template may have; the name is also its file name. */
export function isValidPresetName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/.test(name) && !name.endsWith(' ');
}

/** Settings' Pane bar text size, in pt: its range and its default. */
export const PANE_BAR_TEXT_MIN_PT = 5;
export const PANE_BAR_TEXT_MAX_PT = 24;
export const PANE_BAR_TEXT_DEFAULT_PT = 9;
/** A point in CSS px. */
const PT_PX = 4 / 3;
/**
 * The bar's text for its height, as it was when Settings set the height (the font 0.68 of it): the height
 * is now the text's over that, so 9 pt (12 px) is the 18 px bar the default height was.
 */
const TEXT_OF_HEIGHT = 0.68;

/**
 * The pane bar for Settings' Pane bar text size `textPt` (within its range): its font in px, and its height,
 * the font's over TEXT_OF_HEIGHT to a whole pixel (5 pt: 10 px, 9 pt: 18 px, 24 pt: 47 px).
 */
export function paneHeaderMetrics(textPt: number): { height: number; fontSize: number } {
  const pt = Number.isFinite(textPt) ? Math.max(PANE_BAR_TEXT_MIN_PT, Math.min(PANE_BAR_TEXT_MAX_PT, textPt)) : PANE_BAR_TEXT_DEFAULT_PT;
  const fontSize = pt * PT_PX;
  return { height: Math.round(fontSize / TEXT_OF_HEIGHT), fontSize };
}
