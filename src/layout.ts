/**
 * The saved shape of windows, tabs and panes: what `session/<window>.json`
 * and `presets/<name>.json` hold. Pure data and functions, so the files can
 * be checked and round-tripped without a window.
 */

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
}

/** Logical pixels, as the window API reports them after scaling. */
export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface WindowLayout {
  version: 1;
  /** Stable window id; the session file is named after it. */
  id: string;
  bounds: WindowBounds | null;
  activeTab: number;
  tabs: TabLayout[];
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
 * The saved files are read strictly (they may come from elsewhere: a window set picked with Load...,
 * a file edited by hand): each object has only the keys of its kind, each value its type, each string
 * a bounded length. A node that breaks a rule is not used (a split keeps its other children); a window
 * with a key it should not have is not used at all. A command or last command is kept without its
 * control characters, so no file can make a pane press Enter, or any other key, it did not type.
 */
const LIMITS = { id: 128, path: 4096, command: 4096, title: 1024, shellName: 256, children: 16, depth: 16, tabs: 64 } as const;

/** The keys a window layout may have, by the file it is read from. */
export const WINDOW_KEYS = {
  /** A window's session file (window-session.ts). */
  session: ['version', 'id', 'bounds', 'activeTab', 'tabs', 'runId', 'savedAt', 'closedAt', 'set'],
  /** A preset's file. */
  preset: ['version', 'name', 'size', 'activeTab', 'tabs'],
  /** A window of a window set's file, and a layout made in the app (a template's tab, a carried tab). */
  layout: ['version', 'id', 'bounds', 'activeTab', 'tabs'],
} as const;

const PANE_KEYS = new Set(['type', 'id', 'shell', 'startCwd', 'cwd', 'command', 'lastCommand']);
const SPLIT_KEYS = new Set(['type', 'direction', 'sizes', 'children']);
const TAB_KEYS = new Set(['shellName', 'title', 'focusedPane', 'root']);
const BOUNDS_KEYS = new Set(['x', 'y', 'width', 'height', 'maximized']);

/** A plain object whose keys are all in `keys`, or null. */
function record(raw: unknown, keys: ReadonlySet<string>): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return Object.keys(raw).every((k) => keys.has(k)) ? (raw as Record<string, unknown>) : null;
}

/** Thrown inside a parse: the value breaks a rule, and what holds it is not used. */
class Invalid extends Error {}

/** An optional string of at most `max` characters: null for absent, null or empty. A control character is refused, or with `strip`, taken out. */
function optional(v: unknown, max: number, controls: 'refuse' | 'strip' = 'refuse'): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > max) throw new Invalid();
  if (controls === 'strip') return v.replace(/[\x00-\x1f\x7f-\x9f]/g, '') || null;
  if (/[\x00-\x1f\x7f-\x9f]/.test(v)) throw new Invalid();
  return v;
}

/** An id: letters, digits, `-` and `_`. */
function id(v: unknown): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]+$/.test(v) || v.length > LIMITS.id) throw new Invalid();
  return v;
}

/** A layout node read from a file, or null if it can't be used; bad children are dropped. */
function parseLayoutNode(raw: unknown, depth = 0): LayoutNode | null {
  if (depth > LIMITS.depth) return null;
  try {
    const pane = record(raw, PANE_KEYS);
    if (pane?.type === 'pane') {
      const lastCommand = optional(pane.lastCommand, LIMITS.command, 'strip');
      return {
        type: 'pane', id: id(pane.id), shell: optional(pane.shell, LIMITS.path), startCwd: optional(pane.startCwd, LIMITS.path),
        cwd: optional(pane.cwd, LIMITS.path), command: optional(pane.command, LIMITS.command, 'strip'),
        ...(lastCommand ? { lastCommand } : {}),
      };
    }
  } catch (e) {
    if (e instanceof Invalid) return null;
    throw e;
  }
  const r = record(raw, SPLIT_KEYS);
  if (r?.type === 'split' && (r.direction === 'horizontal' || r.direction === 'vertical') && Array.isArray(r.children)
    && r.children.length <= LIMITS.children && (r.sizes === undefined || Array.isArray(r.sizes))) {
    const kept: { node: LayoutNode; size: unknown }[] = [];
    r.children.forEach((c, i) => {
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
  const r = record(raw, BOUNDS_KEYS);
  if (!r) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const [x, y, width, height] = [num(r.x), num(r.y), num(r.width), num(r.height)];
  if (x === null || y === null || width === null || height === null || width < 100 || height < 80) return null;
  return { x, y, width, height, maximized: r.maximized === true };
}

/** A tab read from a file, or null if it can't be used. */
function parseTab(raw: unknown): TabLayout | null {
  const tr = record(raw, TAB_KEYS);
  if (!tr) return null;
  const root = parseLayoutNode(tr.root);
  if (!root) return null;
  try {
    const ids = paneLayouts(root).map((p) => p.id);
    const focused = optional(tr.focusedPane, LIMITS.id);
    const title = optional(tr.title, LIMITS.title, 'strip');
    return {
      shellName: optional(tr.shellName, LIMITS.shellName, 'strip') ?? 'Terminal',
      ...(title ? { title } : {}),
      focusedPane: focused && ids.includes(focused) ? focused : null,
      root,
    };
  } catch (e) {
    if (e instanceof Invalid) return null;
    throw e;
  }
}

/**
 * A window layout read from a file, or null if it holds no usable tab, has a key not in `keys` (the
 * file's kind: WINDOW_KEYS), or a version other than 1.
 */
export function parseWindowLayout(raw: unknown, keys: readonly string[] = WINDOW_KEYS.layout): WindowLayout | null {
  const r = record(raw, new Set(keys));
  if (!r || (r.version !== undefined && r.version !== 1) || (r.tabs !== undefined && !Array.isArray(r.tabs))) return null;
  const rawTabs = (r.tabs ?? []) as unknown[];
  if (rawTabs.length > LIMITS.tabs) return null;
  let windowId = '';
  try {
    windowId = r.id === undefined || r.id === null || r.id === '' ? '' : id(r.id);
  } catch {
    return null;
  }
  const tabs = rawTabs.map(parseTab).filter((t): t is TabLayout => t !== null);
  if (tabs.length === 0) return null;
  const active = typeof r.activeTab === 'number' && Number.isInteger(r.activeTab) ? r.activeTab : 0;
  return {
    version: 1,
    id: windowId,
    bounds: parseBounds(r.bounds),
    activeTab: Math.max(0, Math.min(active, tabs.length - 1)),
    tabs,
  };
}

/** A pane's saved history is at most this long (its 1,000 rows, with colours, are far less). */
const MAX_HISTORY_CHARS = 8 * 1024 * 1024;

/**
 * Panes' history read from a file (by pane id), strictly: an entry whose key is not an id or whose value
 * is not a string of at most MAX_HISTORY_CHARS is left out.
 */
export function parseScrollback(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (/^[A-Za-z0-9_-]{1,128}$/.test(k) && typeof v === 'string' && v.length <= MAX_HISTORY_CHARS) out[k] = v;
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
 * has its own starting folder, and the transient last-folder and last command
 * are dropped.
 */
export function asPreset(tabs: TabLayout[]): TabLayout[] {
  const strip = (node: LayoutNode): LayoutNode => {
    if (node.type === 'split') return { ...node, children: node.children.map(strip) };
    const { lastCommand: _lastCommand, ...pane } = node;
    return { ...pane, startCwd: node.startCwd ?? node.cwd, cwd: null };
  };
  return tabs.map(({ title: _title, ...tab }) => ({ ...tab, root: strip(tab.root) }));
}

/**
 * When a saved window was last in use: when it closed, or, if it never
 * closed cleanly (a crash), when it was last saved. 0 if neither is known.
 */
export function lastActive(raw: unknown): number {
  if (!raw || typeof raw !== 'object') return 0;
  const r = raw as Record<string, unknown>;
  const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  return Math.max(time(r.savedAt), time(r.closedAt));
}

/** When a saved window was closed (ms since the epoch); null if it was open when the app ended. */
export function closedAt(raw: unknown): number | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = (raw as Record<string, unknown>).closedAt;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/** Windows closed within this long of the last one closed went as the app quit. */
const CLOSED_TOGETHER_MS = 10_000;

/** The run (app start time, ms) that last saved a window; 0 if unknown (saved before runs were). */
export function runIdOf(raw: unknown): number {
  if (!raw || typeof raw !== 'object') return 0;
  const v = (raw as Record<string, unknown>).runId;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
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
  const r = raw as Record<string, unknown>;
  if (!Object.keys(r).every((k) => k === 'version' || k === 'name' || k === 'tab') || (r.version !== undefined && r.version !== 1)) return null;
  return parseWindowLayout({ tabs: [r.tab] })?.tabs[0] ?? null;
}

/** Names a preset or template may have; the name is also its file name. */
export function isValidPresetName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/.test(name) && !name.endsWith(' ');
}

/** Pane header height in px is at least 1. Text shows only where it fits, in a font scaled to the height. */
export function paneHeaderMetrics(height: number): { height: number; fontSize: number; showText: boolean } {
  const h = Math.max(1, Math.min(48, Math.round(Number.isFinite(height) ? height : 1)));
  const fontSize = Math.round(h * 0.68);
  return { height: h, fontSize, showText: fontSize >= 7 };
}
