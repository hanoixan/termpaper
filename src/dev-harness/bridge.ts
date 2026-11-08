/**
 * The page's side of the dev harness (harness/, README.md "Dev harness"), in its development build only:
 * main.ts imports it behind __DEV_HARNESS__, which every other build defines false, so their bundle has
 * none of it (scripts/check-no-harness.mjs).
 *
 * src-tauri/src/dev_harness.rs sends this window's page the harness's requests for what only the page
 * knows (REQUEST_EVENT): its tabs and panes, a pane's text, input to a pane's shell, new tabs and
 * windows, the settings, and what the page shows (its elements by selector, and a click on one). The page answers each on REPLY_EVENT, and says it listens on READY_EVENT.
 * A pane is named by its tab's index (the active tab by default) and its index in that tab (the focused
 * pane by default).
 */
import { emit } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import type { TabManager } from '../tab-manager';
import type { ViewLeaf } from '../split-view';
import { bufferText, until } from '../harness/wait';
import { sendInput } from '../input-progress';
import { listShells } from '../shell-picker';
import { getSettings, updateSetting, type Settings } from '../settings';
import { log } from '../log';

/** dev_harness.rs REQUEST_EVENT. */
const REQUEST_EVENT = 'devharness-request';
/** dev_harness.rs REPLY_EVENT. */
const REPLY_EVENT = 'devharness-reply';
/** dev_harness.rs READY_EVENT. */
const READY_EVENT = 'devharness-ready';

/** How long pane.waitFor waits by default. */
const WAIT_MS = 10_000;

/** What the bridge uses of the tab manager. */
export type Tabs = Pick<TabManager, 'tabIds' | 'activeTab' | 'treeOf' | 'createTab' | 'closeTab' | 'switchTab' | 'createWindow'>;

/** What the bridge reaches outside the tab manager: replaced in its tests. */
export interface Outside {
  send(sessionId: string, data: Uint8Array): Promise<unknown>;
  shells(): Promise<{ name: string; path: string }[]>;
  settings(): Settings;
  setSetting(key: keyof Settings, value: unknown): void;
}

const outside: Outside = {
  send: sendInput,
  shells: listShells,
  settings: getSettings,
  setSetting: (key, value) => updateSetting(key, value as never),
};

type Params = Record<string, unknown>;

function numberOf(params: Params, key: string): number | undefined {
  const value = params[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new Error(`${key} is not an index`);
  return value;
}

function textOf(params: Params, key: string): string {
  const value = params[key];
  if (typeof value !== 'string') throw new Error(`${key} is not a string`);
  return value;
}

/** The id of tab `params.tab` (an index), or of the active tab. */
function tabOf(tabs: Tabs, params: Params): string {
  const index = numberOf(params, 'tab');
  const id = index === undefined ? tabs.activeTab : tabs.tabIds()[index];
  if (!id) throw new Error(index === undefined ? 'no active tab' : `no tab ${index}`);
  return id;
}

/** Pane `params.pane` (an index) of the tab `params` names, or its focused pane. */
function leafOf(tabs: Tabs, params: Params): ViewLeaf {
  const tree = tabs.treeOf(tabOf(tabs, params));
  const leaves = tree?.getAllLeaves() ?? [];
  const index = numberOf(params, 'pane');
  const leaf = index === undefined ? (tree?.focusedLeaf ?? leaves[0]) : leaves[index];
  if (!leaf) throw new Error(index === undefined ? 'the tab has no pane' : `no pane ${index}`);
  return leaf;
}

/** This window's tabs and their panes. */
function state(tabs: Tabs, label: string) {
  const active = tabs.activeTab;
  return {
    label,
    tabs: tabs.tabIds().map((id, index) => {
      const tree = tabs.treeOf(id);
      const focused = tree?.focusedLeaf ?? null;
      return {
        index,
        id,
        active: id === active,
        panes: (tree?.getAllLeaves() ?? []).map((leaf, pane) => ({
          index: pane,
          paneId: leaf.paneId,
          sessionId: leaf.sessionId,
          focused: leaf === focused,
          rows: leaf.terminal.rows,
          cols: leaf.terminal.cols,
          title: leaf.windowTitle ?? leaf.tabTitle,
          cwd: leaf.cwd,
        })),
      };
    }),
  };
}

/** The most elements ui.query tells, and the most of each one's text. */
const QUERY_LIMIT = 50;
const TEXT_LIMIT = 200;

/** The page's elements `selector` matches: their tag, id, class, text and whether they show. */
function query(root: ParentNode, selector: string) {
  return [...root.querySelectorAll<HTMLElement>(selector)].slice(0, QUERY_LIMIT).map((e) => ({
    tag: e.tagName.toLowerCase(),
    id: e.id || undefined,
    className: typeof e.className === 'string' && e.className ? e.className : undefined,
    text: (e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, TEXT_LIMIT),
    shown: e.getClientRects().length > 0,
  }));
}

/** Clicks the first element `selector` matches whose text has `text` (any, without it). */
function click(root: ParentNode, selector: string, text: string | undefined) {
  const target = [...root.querySelectorAll<HTMLElement>(selector)].find((e) => text === undefined || (e.textContent ?? '').includes(text));
  if (!target) throw new Error(`nothing matches ${selector}${text === undefined ? '' : ` with "${text}"`}`);
  target.click();
  return { clicked: (target.textContent ?? '').trim().slice(0, TEXT_LIMIT) };
}

/** A pane's screen as shown: each viewport row, and the cursor. */
function screen(leaf: ViewLeaf) {
  const t = leaf.terminal;
  const b = t.buffer.active;
  const rows = Array.from({ length: t.rows }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? '');
  return { rows, cursor: [b.cursorX, b.cursorY] };
}

const encoder = new TextEncoder();

async function send(tabs: Tabs, params: Params, text: string, out: Outside) {
  const leaf = leafOf(tabs, params);
  const data = encoder.encode(text);
  await out.send(leaf.sessionId, data);
  return { sessionId: leaf.sessionId, bytes: data.length };
}

/**
 * What a request asks of this page, answered; throws with what went wrong.
 * @internal Exported for its tests.
 */
export async function answer(tabs: Tabs, label: string, method: string, params: Params, out: Outside = outside, root: ParentNode = document): Promise<unknown> {
  switch (method) {
    case 'ui.state':
      return state(tabs, label);
    case 'ui.query':
      return query(root, textOf(params, 'selector'));
    case 'ui.click':
      return click(root, textOf(params, 'selector'), typeof params.text === 'string' ? params.text : undefined);
    case 'pane.text': {
      const leaf = leafOf(tabs, params);
      return params.screen ? screen(leaf) : { text: bufferText(leaf.terminal) };
    }
    case 'pane.send':
      return send(tabs, params, textOf(params, 'text'), out);
    case 'pane.run':
      // A command line, then Enter (a carriage return, as a key press sends).
      return send(tabs, params, `${textOf(params, 'command')}\r`, out);
    case 'pane.waitFor': {
      const re = new RegExp(textOf(params, 'pattern'), typeof params.flags === 'string' ? params.flags : 'm');
      const ms = typeof params.timeoutMs === 'number' ? params.timeoutMs : WAIT_MS;
      // The pane too may still be on its way (the window's first tab).
      const text = () => {
        try {
          return bufferText(leafOf(tabs, params).terminal);
        } catch {
          return '';
        }
      };
      const found = await until(() => text().match(re), `/${re.source}/ in the pane`, ms);
      return { match: found[0], groups: found.slice(1) };
    }
    case 'tab.new': {
      const shell = typeof params.shell === 'string' ? params.shell : null;
      await tabs.createTab(shell, shell ?? 'Terminal');
      return { tabs: tabs.tabIds().length };
    }
    case 'tab.close':
      await tabs.closeTab(tabOf(tabs, params));
      return { tabs: tabs.tabIds().length };
    case 'tab.select':
      tabs.switchTab(tabOf(tabs, params));
      return { active: tabs.tabIds().indexOf(tabs.activeTab ?? '') };
    case 'window.new': {
      const shells = await out.shells();
      const shell = typeof params.shell === 'string' ? shells.find((s) => s.path === params.shell || s.name === params.shell) : shells[0];
      if (!shell) throw new Error(typeof params.shell === 'string' ? `no shell ${params.shell}` : 'no shell');
      await tabs.createWindow(shell.path, shell.name);
      return { shell: shell.name };
    }
    case 'settings.get':
      return out.settings();
    case 'settings.set': {
      const key = textOf(params, 'key');
      if (!(key in out.settings())) throw new Error(`no setting ${key}`);
      out.setSetting(key as keyof Settings, params.value);
      return out.settings()[key as keyof Settings];
    }
    default:
      throw new Error(`no method ${method}`);
  }
}

interface Request {
  id: number;
  method: string;
  params?: Params | null;
}

/** Listens for the harness's requests to this window, then says so. */
export async function startDevHarness(tabs: TabManager): Promise<void> {
  const win = getCurrentWebviewWindow();
  await win.listen<Request>(REQUEST_EVENT, ({ payload }) => {
    const { id, method } = payload;
    answer(tabs, win.label, method, payload.params ?? {})
      .then((result) => emit(REPLY_EVENT, { id, result: result ?? null }))
      .catch((e: unknown) => emit(REPLY_EVENT, { id, error: e instanceof Error ? e.message : String(e) }))
      .catch((e) => log.warn('dev-harness', 'Could not answer the harness:', e));
  });
  await emit(READY_EVENT, { label: win.label });
}
