/**
 * The app suite's scene API, used from the main window: windows (this one or
 * others, read through their probe), panes, commands typed into shells, and
 * checks that make a scene's result.
 *
 *   const w = ctx.main;                 // or await openWindow('w2', ...)
 *   await w.input.key('Ctrl+A');        // trusted DevTools input (src/harness/input.ts)
 *   await w.run(0, 'echo hi');          // types a command into pane 0 and presses Enter
 *   await w.waitForBuffer(0, /^hi$/m);  // waits for the pane's buffer to match
 *   await waitForLog(/reloaded/);       // waits for an app log line
 */
import { invoke } from '../invoke';
import { WebviewWindow, getAllWebviewWindows } from '@tauri-apps/api/webviewWindow';
import { primaryMonitor } from '@tauri-apps/api/window';
import type { TabManager } from '../tab-manager';
import { newWindowOptions } from '../window-options';
import { evalIn, Input } from '../harness/input';
import { pause, until } from '../harness/wait';
import type { SceneResult } from '../harness/runner';
import type { PaneInfo, Probe, TabInfo } from './probe';
import { nth } from '../bounds';

const CMD = 'C:\\Windows\\System32\\cmd.exe';

let repositoryRoot: string | null = null;

/** The repository the run tests (TERMPAPER_SELFTEST_ROOT, which scripts/self-test.ps1 sets); set at the run's start. */
export function setRepositoryRoot(root: string | null): void {
  repositoryRoot = root && root.trim() ? root.trim() : null;
}

/**
 * The examples folder, as an absolute path: shells do not get the run's own variables, and start in the
 * home folder, so scenes name it themselves. Without the repository's root a scene that needs it fails,
 * saying why, rather than look for the examples wherever its shell happens to be.
 */
export function examples(): string {
  if (!repositoryRoot) throw new Error('TERMPAPER_SELFTEST_ROOT is not set: run the app suite through scripts/self-test.ps1');
  return `${repositoryRoot}\\examples`;
}

/** Where the main window sits for the run (logical pixels): clear of the windows scenes open to its right. */
export const MAIN_BOUNDS = { x: 40, y: 40, width: 1100, height: 720 };

/** Where scenes open a second window (logical pixels): to the right of the main one. */
export const SIDE = { x: 1180, y: 40, width: 700, height: 500 };

/** A point on the screen clear of both windows, where a dragged tab tears off into a window of its own. */
export const TEAR_OFF_DROP = { x: 440, y: 910 };

/** Gap between the windows and the edges of the screen, and between the two windows (logical pixels). */
const SCREEN_MARGIN = 20;
const WINDOW_GAP = 40;
/** How far from the main window a tab is dropped to tear off. */
const DROP_DISTANCE = 150;

/**
 * Lays the run's windows out in the lower right of the primary screen's work area, out of the way:
 * the side window in the corner, the main window to its left, both resting on the bottom edge.
 * Without a monitor to read, the windows keep the upper-left layout above.
 */
export async function layoutWindows(): Promise<void> {
  const monitor = await primaryMonitor().catch(() => null);
  if (!monitor) return;
  const s = monitor.scaleFactor;
  const left = monitor.workArea.position.x / s;
  const top = monitor.workArea.position.y / s;
  const right = left + monitor.workArea.size.width / s - SCREEN_MARGIN;
  const bottom = top + monitor.workArea.size.height / s - SCREEN_MARGIN;
  SIDE.x = Math.round(Math.max(left, right - SIDE.width));
  SIDE.y = Math.round(Math.max(top, bottom - SIDE.height));
  MAIN_BOUNDS.x = Math.round(Math.max(left, SIDE.x - WINDOW_GAP - MAIN_BOUNDS.width));
  MAIN_BOUNDS.y = Math.round(Math.max(top, bottom - MAIN_BOUNDS.height));
  // Above the main window when there is room, below it otherwise.
  const above = MAIN_BOUNDS.y - DROP_DISTANCE;
  TEAR_OFF_DROP.x = MAIN_BOUNDS.x + 400;
  TEAR_OFF_DROP.y = above >= top + SCREEN_MARGIN ? above : MAIN_BOUNDS.y + MAIN_BOUNDS.height + DROP_DISTANCE;
}

/** The end of a cmd.exe buffer at its prompt ("C:\some\folder>"). */
const AT_PROMPT = /[A-Za-z]:\\[^\n]*>\s*$/;

/** A window of the app: this one (label null) or another, read and driven through its probe. */
export class Win {
  readonly input: Input;

  constructor(readonly label: string | null, private local: Probe | null = null) {
    this.input = new Input(label);
  }

  /** A probe method's result, in this window or over DevTools in another. */
  async call<T>(method: keyof Probe, ...args: unknown[]): Promise<T> {
    if (this.local) return await (this.local[method] as (...a: unknown[]) => T)(...args);
    const list = args.map((a) => JSON.stringify(a)).join(', ');
    return evalIn<T>(this.label, `window.__termpaperTest.${String(method)}(${list})`);
  }

  tabs(): Promise<TabInfo[]> {
    return this.call('tabs');
  }

  panes(tab?: number): Promise<PaneInfo[]> {
    return tab === undefined ? this.call('panes') : this.call('panes', tab);
  }

  text(pane = 0, tab?: number): Promise<string> {
    return tab === undefined ? this.call('text', pane) : this.call('text', pane, tab);
  }

  async focus(pane = 0): Promise<void> {
    if (!(await this.call<boolean>('focus', pane))) throw new Error(`pane ${pane} of ${this.name} did not take the keyboard`);
  }

  get name(): string {
    return this.label ?? 'main';
  }

  /** Waits for pane `pane`'s buffer (wrapped rows joined) to match; the match. */
  waitForBuffer(pane: number, re: RegExp, ms = 15000, what = `${re} in ${this.name} pane ${pane}`): Promise<RegExpMatchArray> {
    return this.withTail(pane, until(async () => (await this.text(pane)).match(re), what, ms, 50));
  }

  /** Like waitForBuffer, but only in what follows the last line that is exactly `marker`. */
  waitForBufferAfter(pane: number, marker: string, re: RegExp, ms = 15000): Promise<RegExpMatchArray> {
    return this.withTail(pane, until(async () => {
      const text = await this.text(pane);
      const at = text.lastIndexOf(`\n${marker}\n`);
      return at < 0 ? null : text.slice(at + marker.length + 2).match(re);
    }, `${re} after ${marker} in ${this.name} pane ${pane}`, ms, 50));
  }

  /** Waits for pane `pane`'s shell to be at its prompt. */
  prompt(pane = 0, ms = 15000): Promise<RegExpMatchArray> {
    return this.withTail(pane, until(async () => (await this.text(pane)).trimEnd().match(AT_PROMPT), `the prompt in ${this.name} pane ${pane}`, ms, 50));
  }

  /** A wait on a pane that, timed out, says what the pane showed last. */
  private async withTail<T>(pane: number, wait: Promise<T>): Promise<T> {
    try {
      return await wait;
    } catch (e) {
      const lines = (await this.text(pane).catch(() => '')).split('\n').filter((l) => l.trim());
      const tail = lines.slice(-4).join(' | ').slice(-400);
      throw new Error(`${e instanceof Error ? e.message : String(e)}; the pane ends: ${JSON.stringify(tail)}`);
    }
  }

  /**
   * Runs `echo <word>` in cmd.exe and checks the screen shows it as a shell
   * draws it: the prompt and the command on one row, the word alone on the
   * next, one prompt after. Throws, with the screen, if not (the terminal and
   * the pseudo console disagree about what is on which row).
   */
  async echoLandsCleanly(pane: number, word: string): Promise<void> {
    const before = await this.call<{ rows: string[]; cursor: [number, number] }>('screen', pane);
    await this.run(pane, `echo ${word}`);
    await this.waitForBuffer(pane, new RegExp(`^${word}$`, 'm'), 10000);
    await this.prompt(pane, 10000);
    const { rows } = await this.call<{ rows: string[] }>('screen', pane);
    const at = rows.lastIndexOf(word);
    const prompts = rows.slice(at + 1).filter((r) => /^[A-Za-z]:\\[^\n]*>$/.test(r)).length;
    const clean = at > 0 && new RegExp(`^[A-Za-z]:\\\\[^>]*>echo ${word}$`).test(nth(rows, at - 1)) && prompts === 1;
    if (!clean) {
      const shown = (r: string[]) => JSON.stringify(r.slice(0, Math.max(...r.map((x, i) => (x ? i + 1 : 0)))));
      throw new Error(`the screen is not as the shell drew it: ${shown(rows)}; before the command ${shown(before.rows)}, cursor ${before.cursor}`);
    }
  }

  /** Types `command` into pane `pane` of the active tab and presses Enter. */
  async run(pane: number, command: string): Promise<void> {
    await this.focus(pane);
    await this.input.text(command);
    await this.input.key('Enter');
  }
}

/** Waits for the app log to have a line matching `re` after byte `from` (`logMark()` gives the end now). */
export async function waitForLog(re: RegExp, from = 0, ms = 15000): Promise<string> {
  return until(async () => {
    const { text } = await invoke<{ text: string; next: number }>('selftest_log', { from });
    return text.split('\n').find((line) => re.test(line)) ?? null;
  }, `a log line ${re}`, ms, 100);
}

/** Where the app log ends now. */
export async function logMark(): Promise<number> {
  return (await invoke<{ next: number }>('selftest_log', { from: 1e15 })).next;
}

export interface Ctx {
  tm: TabManager;
  main: Win;
  /** The profile's files folder, where `writeFile` puts files for programs to read. */
  files: string;
}

/** Writes a file for a scene's program to read (into the profile); its path. */
export function writeFile(name: string, data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return invoke<string>('selftest_write_file', { name, base64: toBase64(bytes) });
}

/** `bytes` as Base64, in chunks (a spread of millions of arguments overflows the stack). */
export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Opens a tab in the main window with `shell` (cmd.exe), at its prompt; its index in the tab bar. */
export async function newTab(ctx: Ctx, shell = CMD): Promise<number> {
  await ctx.tm.createTab(shell, 'cmd');
  await ctx.main.prompt(0);
  return ctx.tm.tabIds().indexOf(ctx.tm.activeTab!);
}

/** Splits pane `pane` of the main window's active tab; the new pane's index, once at its prompt. */
export async function split(ctx: Ctx, pane: number, direction: 'horizontal' | 'vertical', shell = CMD): Promise<number> {
  const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
  const leaf = nth(tree.getAllLeaves(), pane);
  const made = await tree.split(leaf, direction, shell);
  const index = tree.getAllLeaves().indexOf(made);
  await ctx.main.prompt(index);
  return index;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Opens a window (unfocused, as every window of a self-test run), and waits for its probe and its first prompt. */
export async function openWindow(label: string, bounds: Bounds, query = ''): Promise<Win> {
  new WebviewWindow(label, newWindowOptions({ url: `index.html${query}`, title: 'Termpaper', decorations: false, ...bounds }));
  const w = new Win(label);
  await until(() => evalIn<boolean>(label, '!!window.__termpaperTest').catch(() => false), `window ${label} to load`, 20000, 100);
  if (!query) await w.prompt(0, 20000);
  return w;
}

export async function windowLabels(): Promise<string[]> {
  return (await getAllWebviewWindows()).map((w) => w.label);
}

/** Closes window `label` as its close button would (its sessions end), and waits for it to go. */
export async function closeWindow(label: string): Promise<void> {
  const w = await WebviewWindow.getByLabel(label);
  if (!w) return;
  await w.close();
  await until(async () => !(await windowLabels()).includes(label), `window ${label} to close`, 10000, 100);
}

/** Back to one tab, one fresh pane, one window, between scenes. */
export async function resetApp(ctx: Ctx): Promise<void> {
  for (const w of await getAllWebviewWindows()) if (w.label !== 'main') await w.destroy().catch(() => {});
  const keep = ctx.tm.tabIds();
  await ctx.tm.createTab(CMD, 'cmd');
  for (const id of keep) await ctx.tm.closeTab(id);
  await ctx.main.prompt(0).catch(() => {});
}

/** Collects a scene's checks and notes into its result. */
export class Checks {
  private failures: string[] = [];
  private notes: string[] = [];

  constructor(private name: string) {}

  /** Records `what` as failed unless `ok`. */
  ok(ok: boolean, what: string): boolean {
    if (!ok) this.failures.push(what);
    return ok;
  }

  note(text: string): void {
    this.notes.push(text);
  }

  /** Runs a step; a throw is a failure, and the scene goes on. */
  async step<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      this.failures.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  }

  result(): SceneResult {
    const parts = [...this.notes];
    if (this.failures.length) parts.unshift(`FAILED: ${this.failures.join('; ')}`);
    return { name: this.name, passed: this.failures.length === 0, detail: parts.join('; ') };
  }

  skip(why: string): SceneResult {
    return { name: this.name, passed: true, skipped: true, detail: `skipped: ${why}` };
  }
}

/** A fixed wait (see SETTLE for when one is right). */
export const sleep = pause;

/**
 * The fixed waits a scene may use: only for something that must NOT happen, where no event says it did not,
 * and for a user's pause. Every other wait is on a condition (`until`).
 */
export const SETTLE = {
  /** A context menu shows at once, or not at all. */
  menu: 200,
  /** A right click routed to a page has reached it. */
  pageEvent: 300,
  /** A key the terminal would send for a chord has been sent. */
  key: 100,
  /** A reload, a zoom, a window or a tab change would have begun. */
  nothingHappens: 500,
  /** A user's pause after Ctrl+A: past the 100 ms after which a lone SOH is a key (RFC 2.7). */
  loneSoh: 400,
  /** Output held behind the consent bar, more than Rust's high water of it, would have shown were it not held. */
  heldOutput: 4000,
} as const;
