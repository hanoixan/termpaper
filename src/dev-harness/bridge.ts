/**
 * The page's side of the dev harness (harness/, README.md "Dev harness"), in its development build only:
 * main.ts imports it behind __DEV_HARNESS__, which every other build defines false, so their bundle has
 * none of it (scripts/check-no-harness.mjs).
 *
 * src-tauri/src/dev_harness.rs sends this window's page the harness's requests for what only the page
 * knows (REQUEST_EVENT): its tabs and panes, a pane's text, input to a pane's shell, new tabs and
 * windows, the settings, what the page shows (its elements by selector, and a click on one), and a pane's
 * edge handles (pane.edgeHandles). The page answers each on REPLY_EVENT, and says it listens on READY_EVENT.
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
import { DWELL_MS, edgeBox } from '../edge-split';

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

/** The first pane, in tab order, whose text matches `params.match` (a regular expression), and its tab. */
function matching(tabs: Tabs, params: Params): { tab: string; leaf: ViewLeaf } | null {
  if (typeof params.match !== 'string') return null;
  const re = new RegExp(params.match, 'm');
  for (const tab of tabs.tabIds()) {
    const leaf = tabs.treeOf(tab)?.getAllLeaves().find((l) => re.test(bufferText(l.terminal)));
    if (leaf) return { tab, leaf };
  }
  throw new Error(`no pane shows /${params.match}/`);
}

/** The id of the tab of the pane `params.match` finds, of tab `params.tab` (an index), or of the active tab. */
function tabOf(tabs: Tabs, params: Params): string {
  const found = matching(tabs, params);
  if (found) return found.tab;
  const index = numberOf(params, 'tab');
  const id = index === undefined ? tabs.activeTab : tabs.tabIds()[index];
  if (!id) throw new Error(index === undefined ? 'no active tab' : `no tab ${index}`);
  return id;
}

/** The pane `params.match` finds, pane `params.pane` (an index) of the tab `params` names, or its focused pane. */
function leafOf(tabs: Tabs, params: Params): ViewLeaf {
  const found = matching(tabs, params);
  if (found) return found.leaf;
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
    // A control's state: whether it is off, ticked, and what it holds.
    disabled: 'disabled' in e ? !!(e as HTMLButtonElement).disabled : undefined,
    checked: e instanceof HTMLInputElement && (e.type === 'checkbox' || e.type === 'radio') ? e.checked : undefined,
    value: e instanceof HTMLInputElement || e instanceof HTMLSelectElement ? e.value : undefined,
  }));
}

/** The first element `selector` matches whose text has `text` (any, without it). */
function first(root: ParentNode, selector: string, text: string | undefined): HTMLElement {
  const target = [...root.querySelectorAll<HTMLElement>(selector)].find((e) => text === undefined || (e.textContent ?? '').includes(text));
  if (!target) throw new Error(`nothing matches ${selector}${text === undefined ? '' : ` with "${text}"`}`);
  return target;
}

/** The element focused now: the body when none is. */
function focused(root: ParentNode): Element {
  const doc = root instanceof Document ? root : (root as Node).ownerDocument ?? document;
  return doc.activeElement ?? doc.body;
}

/**
 * Key `key` (a KeyboardEvent key: Escape, Enter, Tab...) pressed and let go at element `selector`, or at
 * whatever has the keyboard: as the page hears a key, though no window gets the focus for it. Enter or
 * Space on a button no handler took presses it, as the browser does.
 */
function key(root: ParentNode, params: Params) {
  const target = typeof params.selector === 'string' ? first(root, params.selector, undefined) : focused(root);
  const init = { key: textOf(params, 'key'), shiftKey: params.shift === true, ctrlKey: params.ctrl === true, bubbles: true, cancelable: true };
  const heard = target.dispatchEvent(new KeyboardEvent('keydown', init));
  // The browser's own default for a key nobody took: Enter (and Space) press a button. A key made
  // here has no default of its own, so it is done here.
  const presses = (init.key === 'Enter' || init.key === ' ') && target instanceof HTMLButtonElement && !target.disabled;
  if (heard && presses) target.click();
  target.dispatchEvent(new KeyboardEvent('keyup', init));
  return { at: target.tagName.toLowerCase(), prevented: !heard };
}

/** Text `text` typed into field `selector`, in place of what it held, as a person's typing tells it. */
function type(root: ParentNode, selector: string, text: string) {
  const field = first(root, selector, undefined);
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw new Error(`${selector} is not a text field`);
  field.focus();
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return { value: field.value };
}

/** Control `selector` set to `value`: a box ticked or not, a list's choice, a field's text; then changed. */
function set(root: ParentNode, selector: string, value: unknown) {
  const control = first(root, selector, undefined);
  if (control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')) {
    control.checked = value === true;
  } else if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) {
    control.value = String(value);
    if (control instanceof HTMLSelectElement && control.value !== String(value)) throw new Error(`${selector} has no choice ${String(value)}`);
  } else {
    throw new Error(`${selector} is not a control`);
  }
  control.dispatchEvent(new Event('input', { bubbles: true }));
  control.dispatchEvent(new Event('change', { bubbles: true }));
  return { value: control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked : control.value };
}

/** A double click on the first element `selector` matches whose text has `text`. */
function doubleClick(root: ParentNode, selector: string, text: string | undefined) {
  const target = first(root, selector, text);
  target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
  return { clicked: (target.textContent ?? '').trim().slice(0, TEXT_LIMIT) };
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

/** How long a handle's fade takes at most (panes.css .edge-pull), and a margin. */
const FADE_MS = 400;

/** A mouse move at (x, y), to what is there, as edge-split.ts hears it. */
function moveTo(x: number, y: number) {
  const target = document.elementFromPoint(x, y) ?? document.body;
  target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 0 }));
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * A pane's top and right edge handles (edge-split.ts), shown by moves of the page's own: where each is
 * drawn against the pane's bar and its scroll bar, and its opacity with the mouse beyond it (over the bar,
 * over the scroll bar), over it, and inside the pane past it. A pane with no bar or no scroll bar shown
 * says so for that edge (`bar`/`scrollBar` false), and its handle is measured from the pane's edge.
 */
async function edgeHandles(leaf: ViewLeaf) {
  const pane = leaf.container;
  const r = pane.getBoundingClientRect();
  const middle = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  const shown = (edge: string) => pane.querySelector<HTMLElement>(`.edge-pull.${edge}.edge-pull-shown`);
  const opacity = async (x: number, y: number, edge: string) => {
    moveTo(x, y);
    await new Promise((done) => setTimeout(done, FADE_MS));
    const h = shown(edge);
    return h ? round(Number(getComputedStyle(h).opacity)) : 0;
  };
  const measure = async (edge: 'top' | 'right', near: { x: number; y: number }, gap: { x: number; y: number } | null, inside: { x: number; y: number }) => {
    moveTo(middle.x, middle.y);
    await new Promise((done) => setTimeout(done, FADE_MS));
    moveTo(near.x, near.y);
    // Not shown: what was under the mouse, and the pane's box, say why.
    const under = document.elementFromPoint(near.x, near.y);
    const why = `under (${Math.round(near.x)}, ${Math.round(near.y)}): ${under ? `${under.tagName.toLowerCase()}.${String(under.className).trim().replace(/\s+/g, '.')}` : 'nothing'}; pane ${JSON.stringify(edgeBox(pane))}`;
    const h = await until(() => shown(edge), `the ${edge} edge handle (${why})`, DWELL_MS + 3000, 10);
    const at = h.getBoundingClientRect();
    const over = await opacity(near.x, near.y, edge);
    const beyond = gap ? await opacity(gap.x, gap.y, edge) : null;
    // Back over the handle, then into the pane past it.
    await opacity(near.x, near.y, edge);
    const past = await opacity(inside.x, inside.y, edge);
    return { at: { left: round(at.left), top: round(at.top), right: round(at.right), bottom: round(at.bottom) }, over, beyond, past };
  };
  const box = edgeBox(pane);
  const header = pane.querySelector<HTMLElement>(':scope > .pane-header');
  const h = header && header.getClientRects().length > 0 ? header.getBoundingClientRect() : null;
  const bar = !!h && h.height > 0 && getComputedStyle(header!).position !== 'absolute';
  const scroll = pane.querySelector<HTMLElement>('.pane-scroll-bar');
  const s = scroll && scroll.getClientRects().length > 0 ? scroll.getBoundingClientRect() : null;
  const x = r.left + r.width / 3;
  const top = await measure('top', { x, y: box.top + 2 }, bar ? { x, y: h!.top + h!.height / 2 } : null, { x, y: box.top + 20 });
  const y = s ? s.top + s.height / 2 : middle.y;
  const right = await measure('right', { x: box.right - 2, y }, s ? { x: s.left + s.width / 2, y } : null, { x: box.right - 20, y });
  moveTo(middle.x, middle.y);
  const near = (a: number, b: number) => Math.abs(a - b) < 0.6;
  return {
    pane: { top: round(r.top), right: round(r.right) },
    bar: bar ? { bottom: round(h!.bottom) } : false,
    scrollBar: s ? { left: round(s.left) } : false,
    top,
    right,
    // The verdicts the check list asks for.
    topAtBar: near(top.at.top, bar ? h!.bottom : r.top),
    rightAtScrollBar: near(right.at.right, s ? s.left : r.right),
    width: near(top.at.bottom - top.at.top, 6) && near(right.at.right - right.at.left, 6),
    opacities: top.over === 1 && right.over === 1 && top.past === 0 && right.past === 0
      && (top.beyond === null || top.beyond === 0.5) && (right.beyond === null || right.beyond === 0.5),
  };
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
    case 'ui.waitFor': {
      // An element `selector` matches (with `text`, when given), or none with `gone`.
      const selector = textOf(params, 'selector');
      const text = typeof params.text === 'string' ? params.text : undefined;
      const ms = typeof params.timeoutMs === 'number' ? params.timeoutMs : WAIT_MS;
      const there = () => [...root.querySelectorAll<HTMLElement>(selector)].some((e) => text === undefined || (e.textContent ?? '').includes(text));
      await until(() => (params.gone === true ? !there() : there()) || null, `${selector}${params.gone === true ? ' gone' : ''}`, ms);
      return query(root, selector);
    }
    case 'ui.dblclick':
      return doubleClick(root, textOf(params, 'selector'), typeof params.text === 'string' ? params.text : undefined);
    case 'ui.key':
      return key(root, params);
    case 'ui.type':
      return type(root, textOf(params, 'selector'), textOf(params, 'text'));
    case 'ui.set':
      return set(root, textOf(params, 'selector'), params.value);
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
    case 'pane.edgeHandles':
      return edgeHandles(leafOf(tabs, params));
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
