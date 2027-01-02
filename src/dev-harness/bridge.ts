/**
 * The page's side of the dev harness (harness/, README.md "Dev harness"), in its development build only:
 * window/harness.ts imports it behind __DEV_HARNESS__, which every other build defines false, so their bundle has
 * none of it (scripts/check-no-harness.mjs).
 *
 * src-tauri/src/dev_harness.rs sends this window's page the harness's requests for what only the page
 * knows (REQUEST_EVENT): its tabs and panes, a pane's text, input to a pane's shell, new tabs and
 * windows, the settings, what the page shows (its elements by selector, and a click on one), a pane's
 * edge handles (pane.edgeHandles), its background image to its bottom (pane.backgroundFill), its mini
 * split's drag (pane.miniSplitDrag), the title bar's buttons (titlebar.metrics), and a tab's activity
 * glyph and a pane's change time (pane.glyph), a pane split or closed as the user does (pane.split,
 * pane.close), the shells a tab or window may start (app.shells, as the shell picker lists them), a shell's
 * icon made from its name, its file and the tabs showing it (app.shellIcon), the
 * window's renderer counted (renderer.health: renderer-health.ts, for the soak test), and input to a pane's
 * pages (RFC 7.4): a key in its terminal (pane.key), the pointer over a page (pane.pointer: a click is
 * the user's own press, src/trusted.ts actAsUser), and what came of it (pane.input); a right click in a
 * pane and what it sent, the pane menu at a Shift+right click (pane.rightClick, pane.menuItem,
 * pane.menuMuted; Copy and Paste with a clipboard of the check's own or the system's), the pane's gear and the
 * Pane Settings it opens (pane.gear), a permission asked of the engine as a page would (ui.askPermission), each
 * kind of color as drawn against the color overrides (pane.colors, pane.colorState: color-probe.ts), the
 * window's background webpage and what its page said (background.state), and points where it must be drawn
 * (background.points), where the background sits on the desktop in screen space (background.screen), and a
 * link in a pane's text pressed as the user would (pane.link: pane-link.ts), a pane's text selected or not
 * (pane.select), a text field's (ui.select), the mouse onto an element or off it (ui.hover), and a clipboard of the check's own in place of the system's, what was
 * copied to it read back (app.checkClipboard), with the Mac's Edit menu's Select All as the app hears it
 * (app.editSelectAll) and its menu bar against the window's own bar (ui.appMenu), and the UI design's facts (ui-design.ts: ui.design, tab.hover, settings.search, pane.cursor, with
 * ui.focusStandIn the window's focus where no window has it; blink-trace.ts records the blink's timers).
 * The page answers each on REPLY_EVENT, and says it listens on READY_EVENT.
 * A pane is named by its tab's index (the active tab by default) and its index in that tab (the focused
 * pane by default).
 */
import { saveLookAsTheme, setPaneTheme, themeNames } from '../themes/pane-themes';
import { emit, emitTo } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import type { TabManager } from '../tab-manager';
import type { ViewLeaf } from '../split-view';
import { bufferText, pause, until } from '../harness/wait';
import { sendInput } from '../input-progress';
import { listShells, shellsChanged } from '../shell-picker';
import { getSettings, updateSettingSaved, type Settings } from '../settings';
import { log } from '../log';
import { DWELL_MS, edgeBox } from '../edge-split';
import { frameNow } from '../frame';
import { chromeGlyphColors } from '../chrome';
import { rendererHealth, type HealthPane } from '../renderer-health';
import { windowContexts } from '../terminal';
import { windowLivePages } from '../protocol/live-pages';
import { windowBlobBytes } from '../canvas/blob-cache';
import { windowFrozen } from '../canvas/frozen-budget';
import { actAsUser } from '../trusted';
import { backgroundPoints, backgroundScreen, backgroundState, backgroundStats, backgroundTrace, listenToBackground } from './background';
import { colorProbe, colorState } from './color-probe';
import { paneCells, paneRecord } from './pane-record';
import { paneLink } from './pane-link';
import { readClipboard, useClipboardForChecks } from '../clipboard';
import { invoke } from '../invoke';
import { slidIn } from '../pane-config';
import { hidePaneMenu } from '../pane-menu';
import { traceBlinks } from './blink-trace';
import { keysCapture, keyWalk, keysPress, settingsNav } from './keyboard';
import { dropPoint, tearTo } from './tab-rejoin';
import { dragTo as paneDragTo, dropPoint as paneDropPoint, paneLayout } from './pane-drag';
import { paneScreens } from './pane-screens';
import { designMetrics, fieldMenu, focusStandIn, paneCursor, paneSettingsClose, settingsSearch, settingsToc, stripView, tabDrag, tabHover, themeLook, themeOsSwitch } from './ui-design';
import { cellMetrics } from '../cell-metrics';
import { pasteWarningShown } from '../paste-warning';
import { pageClipboardForChecks } from '../page-clipboard';
import { appMenuCheck } from './app-menu-check';
import { BAR_ACCESSORY_EVENT, MENU_BAR_EVENT, SYSTEM_FULL_SCREEN_EVENT } from '../full-screen';
import { popupOpen, setPopupStandIn, type MenuItem } from '../native-menu';
import { freezesMade } from '../freeze';
import { openFind, runBlockAction } from '../split-view-keys';
import { PAGE_ROWS, tauriStoreFile } from '../scrollback-store';

/** pane.scrollback's remembered store key: a closed pane's, to see its file deleted. */
let rememberedStore: string | null = null;
import { recipeStore } from '../recipes/store';
import { fillStep } from '../recipes/recipe';
import { linesOf } from '../recipes/runner';
import { recipeNames, recipeStepsFor, refreshRecipeNames } from '../recipes/pane-recipes';

/** dev_harness.rs REQUEST_EVENT. */
const REQUEST_EVENT = 'devharness-request';
/** dev_harness.rs REPLY_EVENT. */
const REPLY_EVENT = 'devharness-reply';
/** dev_harness.rs READY_EVENT. */
const READY_EVENT = 'devharness-ready';

/** The settings whose default is the platform's (settings.ts): absent from the settings until set. */
const PLATFORM_DEFAULT_SETTINGS: readonly string[] = ['hideScrollbar', 'scrollbarWidth', 'windowChromeColor'];

/** How long pane.waitFor waits by default. */
const WAIT_MS = 10_000;

/** What the bridge uses of the tab manager. */
export type Tabs = Pick<TabManager, 'tabIds' | 'activeTab' | 'treeOf' | 'createTab' | 'closeTab' | 'switchTab' | 'createWindow' | 'enterTabFocusMode' | 'exitTabFocusMode' | 'maximizeFocusedPane'>;

/** What the bridge reaches outside the tab manager: replaced in its tests. */
export interface Outside {
  send(sessionId: string, data: Uint8Array): Promise<unknown>;
  shells(): Promise<{ name: string; path: string }[]>;
  settings(): Settings;
  setSetting(key: keyof Settings, value: unknown): Promise<void>;
  /** The window-wide renderer counts (renderer-health.ts). */
  renderer(): { webglContexts: number; livePages: number; blobBytes: number; frozenBytes: number };
}

const outside: Outside = {
  send: sendInput,
  shells: listShells,
  settings: getSettings,
  setSetting: (key, value) => updateSettingSaved(key, value as never),
  renderer: () => ({ webglContexts: windowContexts.live, livePages: windowLivePages.pages, blobBytes: windowBlobBytes(), frozenBytes: windowFrozen.bytes }),
};

type Params = Record<string, unknown>;

/** The native menu the page asked for and nobody has answered (ui.popupMenu, ui.choosePopup). */
let pendingPopup: { items: MenuItem[]; choose: (id: string | null) => void } | null = null;

/**
 * The native menus (native-menu.ts) the harness's to answer (`on`), as a real one takes the mouse, or the app's
 * own again: only while a check asks (ui.barAccessory's `standIn`), so a dev-harness build's own clicks, a hand
 * check's, open the real menu. A menu still waiting when the stand-in goes is closed with no choice.
 */
function popupStandIn(on: boolean): void {
  const pending = pendingPopup;
  pendingPopup = null;
  pending?.choose(null);
  setPopupStandIn(on ? (items) => new Promise((resolve) => { pendingPopup = { items, choose: resolve }; }) : null);
}

/** The class ui.barMarker puts on the document element, and its style's element. */
const BAR_MARKER_CLASS = 'tp-harness-bar-marker';
const BAR_MARKER_STYLE_ID = 'tp-harness-bar-marker-style';

/**
 * The bar painted the marker (`on`: solid magenta, everything on it hidden) or as it was; its rect (CSS px)
 * while painted.
 */
function barMarker(on: boolean): { on: boolean; rect: { left: number; top: number; width: number; height: number } | null } {
  const doc = document.documentElement;
  if (on && !document.getElementById(BAR_MARKER_STYLE_ID)) {
    const style = document.createElement('style');
    style.id = BAR_MARKER_STYLE_ID;
    style.textContent =
      `html.${BAR_MARKER_CLASS} #titlebar { background: rgb(255, 0, 255) !important; }\n` +
      `html.${BAR_MARKER_CLASS} #titlebar * { visibility: hidden !important; }`;
    document.head.appendChild(style);
  }
  doc.classList.toggle(BAR_MARKER_CLASS, on);
  const bar = on ? document.getElementById('titlebar')?.getBoundingClientRect() : undefined;
  return { on, rect: bar ? { left: bar.left, top: bar.top, width: bar.width, height: bar.height } : null };
}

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
function query(root: ParentNode, selector: string, rects = false, styles: readonly string[] = []) {
  const doc = root instanceof Document ? root : (root as Node).ownerDocument ?? document;
  // The page's rows above the screen's top (frame.ts `hang`: Windows' system frame, maximized).
  const hang = parseFloat(doc.documentElement.style.getPropertyValue('--tp-frame-hang')) || 0;
  return [...root.querySelectorAll<HTMLElement>(selector)].slice(0, QUERY_LIMIT).map((e) => ({
    // With `rects`, where it is in the page (CSS px), for the Rust side's hit test there, and its top against
    // the screen's top row (`screenTop`: the page's top less the rows above the screen).
    ...(rects ? { rect: (({ left, top, width, height }) => ({ left, top, width, height, screenTop: top - hang }))(e.getBoundingClientRect()) } : {}),
    tag: e.tagName.toLowerCase(),
    id: e.id || undefined,
    className: typeof e.className === 'string' && e.className ? e.className : undefined,
    text: (e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, TEXT_LIMIT),
    shown: e.getClientRects().length > 0,
    // A control's state: whether it is off, ticked, and what it holds.
    disabled: 'disabled' in e ? !!(e as HTMLButtonElement).disabled : undefined,
    checked: e instanceof HTMLInputElement && (e.type === 'checkbox' || e.type === 'radio') ? e.checked : undefined,
    value: e instanceof HTMLInputElement || e instanceof HTMLSelectElement ? e.value : undefined,
    // Its tooltip, where it has one (an arrow off says why).
    title: e.title || undefined,
    // An image's address, its start only (a shell's icon is a data: URL: its type is what tells).
    src: e instanceof HTMLImageElement ? e.getAttribute('src')?.slice(0, 40) : undefined,
    // With `styles`, those computed style properties (CSS names), as the engine resolves them.
    ...(styles.length ? { style: Object.fromEntries(styles.map((p) => [p, getComputedStyle(e).getPropertyValue(p)])) } : {}),
  }));
}

/**
 * A still (spec 2.2): `empty` where neither capture method froze it, else its picture's share of pixels that are not
 * transparent (`ink`, 0 to 1, sampled at 32 x 32).
 */
async function stillInk(el: HTMLElement): Promise<{ empty: boolean; ink: number | null }> {
  if (!(el instanceof HTMLImageElement)) return { empty: true, ink: null };
  try {
    await el.decode();
    const side = 32;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const g = canvas.getContext('2d');
    if (!g) return { empty: false, ink: null };
    g.drawImage(el, 0, 0, side, side);
    const data = g.getImageData(0, 0, side, side).data;
    let inked = 0;
    for (let k = 3; k < data.length; k += 4) if (data[k]! > 16) inked++;
    return { empty: false, ink: Math.round((inked / (side * side)) * 100) / 100 };
  } catch {
    return { empty: false, ink: null };
  }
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
function click(root: ParentNode, selector: string, text: string | undefined, atPoint = false, dry = false, point?: { x: number; y: number }, index = 0) {
  // The `index`th match (the first by default) whose text has `text`.
  const target = [...root.querySelectorAll<HTMLElement>(selector)].filter((e) => text === undefined || (e.textContent ?? '').includes(text))[index];
  if (!target) throw new Error(`nothing matches ${selector}${text === undefined ? '' : ` with "${text}"`}`);
  if (atPoint) {
    // As a pointer's click lands: on whatever is topmost at the element's middle, so one covered by
    // another element, or off the view, is not clicked (`hit` false). With `dry`, only where it would land.
    // At `point` (`x`, `y`, CSS px of the page) instead of the element's middle, where given.
    const r = target.getBoundingClientRect();
    const x = point?.x ?? r.left + r.width / 2;
    const y = point?.y ?? r.top + r.height / 2;
    const doc = target.ownerDocument;
    const there = doc.elementFromPoint(x, y);
    const hit = !!there && (there === target || target.contains(there));
    const inView = x >= 0 && y >= 0 && x < doc.documentElement.clientWidth && y < doc.documentElement.clientHeight;
    // On what is there (a button's icon is an SVG element, which has no click()), bubbling to the button.
    if (hit && !dry) there.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: doc.defaultView, clientX: x, clientY: y }));
    // `over`: what is topmost there when it is not the target, to say what covers it.
    const over = hit || !there ? null : `${there.tagName.toLowerCase()}.${String(there.className).trim().split(/\s+/).join('.')}`;
    return { clicked: hit && !dry, hit, inView, over, x: Math.round(x), y: Math.round(y) };
  }
  target.click();
  return { clicked: (target.textContent ?? '').trim().slice(0, TEXT_LIMIT) };
}

/**
 * A key pressed in pane `leaf`'s terminal, as xterm hears one (its keydown on its own textarea), though no
 * window gets the focus for it: `key` (Enter, a, ArrowUp ...), `code`, and the modifiers (`meta`: Cmd on
 * macOS). Its keyCode is given as the browser would, since xterm reads it.
 */
function paneKey(leaf: ViewLeaf, params: Params) {
  const keyName = textOf(params, 'key');
  const textarea = leaf.container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea');
  if (!textarea) throw new Error('the pane has no terminal input');
  const named: Record<string, number> = { Enter: 13, Escape: 27, Backspace: 8, Tab: 9, ' ': 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
  const keyCode = typeof params.keyCode === 'number' ? params.keyCode : named[keyName] ?? keyName.toUpperCase().charCodeAt(0);
  const init: KeyboardEventInit = {
    key: keyName, code: typeof params.code === 'string' ? params.code : '', shiftKey: params.shift === true,
    ctrlKey: params.ctrl === true, altKey: params.alt === true, metaKey: params.meta === true, bubbles: true, cancelable: true,
  };
  const event = (type: 'keydown' | 'keyup') => {
    const e = new KeyboardEvent(type, init);
    Object.defineProperty(e, 'keyCode', { get: () => keyCode });
    Object.defineProperty(e, 'which', { get: () => keyCode });
    return e;
  };
  const before = document.activeElement;
  textarea.dispatchEvent(event('keydown'));
  // The release has its keyCode too, as the browser's does (win32-input-mode sends it: keys/win32-input.ts).
  // A press that moved the keyboard (Alt+Up to the tab strip) has its release where the keyboard went, as the
  // browser's does, not in the pane, whose release would take the keyboard back.
  const after = document.activeElement;
  (after !== before ? after ?? document.body : textarea).dispatchEvent(event('keyup'));
  return { key: keyName };
}

/**
 * Wheel turns over pane `leaf`'s text, as the engine dispatches them (on its screen, so the pane's own handlers hear
 * them first): `deltas` (deltaY each, in `deltaMode`), `intervalMs` apart, with Ctrl if `ctrl`. A notch as smooth
 * scrolling or a high-resolution wheel sends it: many small turns. Answers with the pane's font size after them, what
 * the turns sent the program (`sent`: arrow keys, wheel reports or nothing) and the screen and modes they met.
 */
async function paneWheel(leaf: ViewLeaf, params: Params) {
  const deltas = Array.isArray(params.deltas) ? params.deltas.filter((d): d is number => typeof d === 'number') : [];
  if (!deltas.length || deltas.length > 500) throw new Error('deltas: 1 to 500 numbers');
  const interval = Math.min(Math.max(numberOf(params, 'intervalMs') ?? 0, 0), 1000);
  const deltaMode = numberOf(params, 'deltaMode') ?? 0;
  const screen = leaf.container.querySelector<HTMLElement>('.xterm-screen');
  if (!screen) throw new Error('the pane has no terminal screen');
  const r = screen.getBoundingClientRect();
  // What the turns sent the program (arrow keys or wheel reports), with the screen and modes they met.
  const met = { buffer: leaf.terminal.buffer.active.type, mouse: leaf.terminal.modes.mouseTrackingMode, applicationCursor: leaf.terminal.modes.applicationCursorKeysMode, bracketedPaste: leaf.terminal.modes.bracketedPasteMode };
  const sent: string[] = [];
  const listening = leaf.terminal.onData((d) => sent.push(d));
  try {
    for (const [i, deltaY] of deltas.entries()) {
      if (i && interval) await pause(interval);
      screen.dispatchEvent(new WheelEvent('wheel', {
        deltaY, deltaMode, ctrlKey: params.ctrl === true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true,
      }));
    }
  } finally {
    listening.dispose();
  }
  return { turns: deltas.length, fontSize: leaf.terminal.options.fontSize, fontOffset: leaf.fontOffset, ...met, sent: sent.join('') };
}

/** Pane `leaf`'s live pages under the harness's pointer: content (its shield) and canvas pages (their cells). */
function pageBox(leaf: ViewLeaf, params: Params): { target: HTMLElement; box: { left: number; top: number; width: number; height: number } } {
  const index = numberOf(params, 'index') ?? 0;
  if (params.page === 'canvas') {
    const router = leaf.canvas.router;
    const record = leaf.canvas.handler.host.liveRecords()[index];
    const area = record && router?.areaOf(record);
    const screen = leaf.container.querySelector<HTMLElement>('.xterm-screen');
    if (!area || !screen) throw new Error(`no canvas page ${index} on screen`);
    return { target: screen, box: { left: area.left, top: area.top, width: area.right - area.left, height: area.bottom - area.top } };
  }
  const shields = [...leaf.container.querySelectorAll<HTMLElement>('[data-termpaper-shield]')];
  const shield = shields[index];
  if (!shield) throw new Error(`no content ${index}`);
  const r = shield.getBoundingClientRect();
  return { target: shield, box: { left: r.left, top: r.top, width: r.width, height: r.height } };
}

/**
 * The pointer over one of pane `leaf`'s pages (`page`: content or canvas, `index` among them), at `at`
 * (fractions of its box; the middle by default): a click (as the user's own press, `button` 0 by default),
 * a move, or a wheel turn (`deltaY` pixels). With no window focused and no system input.
 */
function panePointer(leaf: ViewLeaf, params: Params) {
  const { target, box } = pageBox(leaf, params);
  const at = Array.isArray(params.at) ? params.at.map(Number) : [0.5, 0.5];
  const x = box.left + box.width * (at[0] ?? 0.5);
  const y = box.top + box.height * (at[1] ?? 0.5);
  const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: typeof params.button === 'number' ? params.button : 0, shiftKey: params.shift === true };
  const Pointer = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  const fire = (type: string, init: object = {}) => {
    const e = type.startsWith('pointer') ? new Pointer(type, { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...init })
      : type === 'wheel' ? new WheelEvent(type, { ...base, ...init }) : new MouseEvent(type, { ...base, ...init });
    target.dispatchEvent(actAsUser(e));
    return e.defaultPrevented;
  };
  const action = textOf(params, 'action');
  if (action === 'move') return { x, y, taken: fire('pointermove', { buttons: 0 }) };
  if (action === 'wheel') return { x, y, taken: fire('wheel', { deltaY: typeof params.deltaY === 'number' ? params.deltaY : 100, deltaMode: 0 }) };
  if (action !== 'click') throw new Error('action is click, move or wheel');
  const taken = fire('pointerdown', { buttons: 1 });
  fire('mousedown', { buttons: 1 });
  fire('pointerup', { buttons: 0 });
  fire('mouseup', { buttons: 0 });
  fire('click', { buttons: 0 });
  return { x, y, taken };
}

/** The pane menu, when it shows. */
function paneMenu(): HTMLElement | null {
  const menu = document.querySelector<HTMLElement>('.split-context-menu:not(.termpaper-field-menu)');
  return menu && menu.style.display !== 'none' ? menu : null;
}

/** A mouse report as xterm sends it to a program (SGR): its code (the button, with Shift 4, Alt 8, Ctrl 16), and press or release. */
const SGR = /\x1b\[<(\d+);\d+;\d+([Mm])/g;
/** SGR's modifier bits. */
const SGR_MODIFIERS = 4 | 8 | 16;

/**
 * A right click in the middle of pane `leaf`'s screen, or of its bar (`on: "bar"`) (with Shift, `shift`; or Shift at the press alone,
 * `shiftDown`, or at the release alone, `shiftUp`), as the page hears one: its press,
 * release and context menu event, at what is there, though no window gets the focus for it. What came of it:
 * what the terminal sent its program meanwhile (`sent`, and the right button's SGR reports in it, `reports`),
 * whether the pane menu showed (with Shift it must, at the pointer: `atPointer`, with its `items`), whether the engine's menu was kept off (`prevented`), and whether any text is
 * selected.
 */
async function paneRightClick(leaf: ViewLeaf, params: Params) {
  // On the pane's text, or with `on: "bar"` on its bar (where a Shift+right click always opens the menu), or
  // with `selector` at the middle of the `index`th element in the pane it matches (a command block's mark).
  const screen = typeof params.selector === 'string'
    ? leaf.container.querySelectorAll<HTMLElement>(params.selector)[numberOf(params, 'index') ?? 0] ?? null
    : params.on === 'bar' ? leaf.header.el : leaf.container.querySelector<HTMLElement>('.xterm-screen');
  if (!screen) throw new Error('the pane has no screen');
  const r = screen.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const target = document.elementFromPoint(x, y) ?? screen;
  const sent: string[] = [];
  const listening = leaf.terminal.onData((d) => sent.push(d));
  // Shift at the press and at the release: `shiftDown` and `shiftUp`, each `shift` by default (Windows' order:
  // the menu event after the release, with the release's Shift).
  const shift = params.shift === true;
  const at = (held: unknown) => ({ bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 2, shiftKey: typeof held === 'boolean' ? held : shift });
  let prevented = false;
  try {
    target.dispatchEvent(new MouseEvent('mousedown', { ...at(params.shiftDown), buttons: 2 }));
    target.dispatchEvent(new MouseEvent('mouseup', { ...at(params.shiftUp), buttons: 0 }));
    const menu = new MouseEvent('contextmenu', { ...at(params.shiftUp), buttons: 0 });
    target.dispatchEvent(menu);
    prevented = menu.defaultPrevented;
    await pause(typeof params.settleMs === 'number' ? params.settleMs : 200);
  } finally {
    listening.dispose();
  }
  // The right button's, whatever modifiers were held.
  const reports = [...sent.join('').matchAll(SGR)].filter((m) => (Number(m[1]) & ~SGR_MODIFIERS) === 2).map((m) => (m[2] === 'M' ? 'press' : 'release'));
  const menu = paneMenu();
  const items = menu ? [...menu.querySelectorAll<HTMLElement>('.split-menu-item')].map((i) => (i.textContent ?? '').replace(/^[\s✓]+/, '')) : [];
  // The menu at the pointer: its top left there, unless it was kept inside the window.
  const atPointer = !!menu && (Math.abs(menu.getBoundingClientRect().left - x) <= 1 || menu.getBoundingClientRect().right >= window.innerWidth - 4.5)
    && (Math.abs(menu.getBoundingClientRect().top - y) <= 1 || menu.getBoundingClientRect().bottom >= window.innerHeight - 4.5);
  return { at: target.className || target.tagName.toLowerCase(), atPointer, items, menu: !!menu, prevented, reports, selection: leaf.terminal.hasSelection(), sent: sent.join('') };
}

/** Where `el` is, rounded. */
function boxOf(el: Element) {
  const b = el.getBoundingClientRect();
  return { left: round(b.left), top: round(b.top), right: round(b.right), bottom: round(b.bottom), width: round(b.width), height: round(b.height) };
}

/**
 * Pane `leaf`'s gear pressed (a click on it, as the page hears one): the gear's box against the pane bar's and
 * the change time's (`inBar`: in the bar, after the time, at its right end), and the Pane Settings it opens
 * (`config`), whether they slid in along the pane's right side under its bar (`slidIn`, once they have: 0.2 s),
 * and whether the pane menu showed (it must not).
 */
async function paneGear(leaf: ViewLeaf) {
  const gear = leaf.header.gear;
  const g = boxOf(gear);
  const bar = boxOf(leaf.header.el);
  const time = leaf.header.time.hidden ? null : boxOf(leaf.header.time);
  gear.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
  gear.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
  // Where the pane's text is drawn, and its size in cells: an overlay moves neither (`moved`).
  const screenEl = leaf.container.querySelector<HTMLElement>('.xterm-screen');
  const at0 = screenEl?.getBoundingClientRect().left ?? 0;
  const size0 = `${leaf.terminal.cols}x${leaf.terminal.rows}`;
  let moved = false;
  const watchMove = () => {
    moved ||= Math.abs((screenEl?.getBoundingClientRect().left ?? 0) - at0) > 0.5 || leaf.container.scrollLeft !== 0 || leaf.container.scrollTop !== 0
      || `${leaf.terminal.cols}x${leaf.terminal.rows}` !== size0;
  };
  gear.click();
  watchMove();
  const panel = await until(() => leaf.container.querySelector<HTMLElement>('.pane-config'), 'the pane settings', 3000, 20).catch(() => null);
  const placed = () => { watchMove(); return !!panel && slidIn(panel.getBoundingClientRect(), leaf.container.getBoundingClientRect(), leaf.header.el.getBoundingClientRect().bottom); };
  if (panel) await until(() => placed() || null, 'the pane settings to slide in', 2000, 5).catch(() => null);
  // And on past the slide, through its transition's end.
  for (let i = 0; i < 20; i++) {
    await pause(10);
    watchMove();
  }
  const pane = boxOf(leaf.container);
  const config = panel ? boxOf(panel) : null;
  return {
    bar,
    config,
    gear: g,
    icon: !!gear.querySelector('svg'),
    inBar: g.top >= bar.top - 0.5 && g.bottom <= bar.bottom + 0.5 && bar.right - g.right <= 4 && (!time || g.left >= time.right),
    menu: !!paneMenu(),
    moved,
    pane,
    slidIn: placed(),
  };
}

/** Pane `leaf`'s menu opened as a Shift+right click in the middle of its screen opens it, if it is not open. */
function openPaneMenu(leaf: ViewLeaf): HTMLElement {
  const open = paneMenu();
  if (open) return open;
  const screen = leaf.container.querySelector<HTMLElement>('.xterm-screen') ?? leaf.container;
  const r = screen.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  (document.elementFromPoint(x, y) ?? screen).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, shiftKey: true }));
  const menu = paneMenu();
  if (!menu) throw new Error('the pane menu did not open at a Shift+right click');
  return menu;
}

/**
 * The engine's clipboard API watched while `act` runs: each call of it (Termpaper never makes one, its read asking
 * for a permission in the engine's own prompt) is counted, and refused.
 */
async function watchingWebClipboard<T>(act: () => Promise<T>): Promise<{ value: T; webApi: number }> {
  // eslint-disable-next-line no-restricted-syntax -- watched, to see it is never called
  const clipboard = navigator.clipboard as Clipboard | undefined;
  const names = ['readText', 'writeText', 'read', 'write'] as const;
  let webApi = 0;
  for (const name of names) {
    if (clipboard) Object.defineProperty(clipboard, name, { value: async () => { webApi++; throw new Error(`navigator.clipboard.${name} was called`); }, configurable: true, writable: true });
  }
  try {
    return { value: await act(), webApi };
  } finally {
    for (const name of names) if (clipboard) delete (clipboard as unknown as Record<string, unknown>)[name];
  }
}

/**
 * Item `label` of pane `leaf`'s menu chosen, the menu opened by a Shift+right click first. Copy copies the whole
 * screen (Select All first) and says how much it copied; Paste pastes `text` (as typed into the pane) and says so.
 * Select All says whether text is selected. Any other item is chosen, and the check looks for what it opens.
 * Copy and Paste use a clipboard of the check's own; with `clipboard: "system"`, the system's, through Termpaper's
 * own commands as the menu uses it: `text` is put there first, and the text it held is put back after (text only).
 * With `clipboard: "outside"`, the system's as another program left it (the harness's harness.clipboardSet put
 * `text` there; harness.clipboardGet reads what Copy put there): nothing is put there or back from here.
 * Paste then waits for `text` to show in the pane (`pasted`); Copy says whether the clipboard got the selection
 * (`same`, "system" only); and each says how often the engine's clipboard API was called (`webApi`, never).
 */
async function paneMenuItem(leaf: ViewLeaf, params: Params) {
  const label = textOf(params, 'label');
  const menu = openPaneMenu(leaf);
  const item = [...menu.querySelectorAll<HTMLElement>('.split-menu-item')].find((i) => (i.textContent ?? '').replace(/^[\s✓]+/, '') === label);
  if (!item) {
    // Closed as it fails: left open, the next check's pane.menuItem took it (an open menu is reused), with
    // this pane's items in it, though it asked another pane's (a new tab's).
    hidePaneMenu();
    throw new Error(`the pane menu has no ${label}`);
  }
  const text = typeof params.text === 'string' ? params.text : '';
  if (params.clipboard === 'system') return paneMenuItemSystem(leaf, item, label, text);
  if (params.clipboard === 'outside') return paneMenuItemOutside(leaf, item, label, text);
  const copied: string[] = [];
  useClipboardForChecks({ read: async () => text, write: async (t: string) => { copied.push(t); } });
  try {
    if (label === 'Copy') leaf.terminal.selectAll();
    item.click();
    await pause(200);
    if (label === 'Copy') return { label, copied: copied.join('').length, menu: !!paneMenu() };
    if (label === 'Select All') return { label, selected: leaf.terminal.hasSelection(), menu: !!paneMenu() };
    return { label, menu: !!paneMenu() };
  } finally {
    useClipboardForChecks(null);
    leaf.terminal.clearSelection();
  }
}

/** `paneMenuItem`'s Copy or Paste with the system's clipboard as another program left it. */
async function paneMenuItemOutside(leaf: ViewLeaf, item: HTMLElement, label: string, text: string) {
  if (label !== 'Copy' && label !== 'Paste') throw new Error(`clipboard "outside" is for Copy and Paste, not ${label}`);
  if (label === 'Paste' && !text) throw new Error('clipboard "outside" needs the text to look for');
  try {
    const { value, webApi } = await watchingWebClipboard(async () => {
      if (label === 'Copy') {
        leaf.terminal.selectAll();
        const selection = leaf.terminal.getSelection();
        item.click();
        await pause(500);
        return { selected: selection.length };
      }
      item.click();
      const pasted = await until(() => bufferText(leaf.terminal).includes(text), `${JSON.stringify(text)} in the pane`, 5000, 50).catch(() => false);
      return { pasted };
    });
    return { label, ...value, webApi, menu: !!paneMenu() };
  } finally {
    leaf.terminal.clearSelection();
  }
}

/** `paneMenuItem`'s Copy or Paste with the system's clipboard. */
async function paneMenuItemSystem(leaf: ViewLeaf, item: HTMLElement, label: string, text: string) {
  if (label !== 'Copy' && label !== 'Paste') throw new Error(`clipboard "system" is for Copy and Paste, not ${label}`);
  if (!text) throw new Error('clipboard "system" needs a text');
  const before = await readClipboard();
  await invoke('clipboard_write_text', { text });
  try {
    const { value, webApi } = await watchingWebClipboard(async () => {
      if (label === 'Copy') {
        leaf.terminal.selectAll();
        const selection = leaf.terminal.getSelection();
        item.click();
        const copied = await until(async () => { const now = await readClipboard(); return now !== null && now !== text ? now : null; }, 'Copy to reach the clipboard', 5000, 50).catch(() => null);
        return { copied: copied?.length ?? 0, same: copied === selection };
      }
      item.click();
      const pasted = await until(() => bufferText(leaf.terminal).includes(text), `${JSON.stringify(text)} in the pane`, 5000, 50).catch(() => false);
      return { pasted };
    });
    return { label, ...value, webApi, menu: !!paneMenu() };
  } finally {
    leaf.terminal.clearSelection();
    if (before !== null) await invoke('clipboard_write_text', { text: before });
  }
}

/** The check's own clipboard (`app.checkClipboard`): its text, and what was copied to it and to the primary selection. */
let checkClipboard: { text: string | null; copies: string[]; primary: string[] } | null = null;

/**
 * A clipboard of the check's own in place of the system's (`text`, which Paste reads and Copy replaces), so the
 * copy and paste keys and OSC 52 can be checked where the system's cannot be read unfocused (Wayland, a Mac that
 * asks): with `read`, what it holds now (`holds`) and what was copied to it (`copies`) and to the primary selection
 * (`primary`), each in order, since it was put in place; with `off`, the system's again.
 */
function useCheckClipboard(params: Params) {
  if (params.off === true) {
    checkClipboard = null;
    useClipboardForChecks(null);
    pageClipboardForChecks(false);
    return { off: true };
  }
  if (params.read === true) {
    if (!checkClipboard) throw new Error('no check clipboard: app.checkClipboard with a text first');
    return { copies: checkClipboard.copies, holds: checkClipboard.text, primary: checkClipboard.primary };
  }
  // A page's copy and paste keys are made up in a check: taken as the user's own presses (page-clipboard.ts).
  pageClipboardForChecks(params.pagesPressKeys === true);
  const own = { text: typeof params.text === 'string' ? params.text : null, copies: [] as string[], primary: [] as string[] };
  checkClipboard = own;
  useClipboardForChecks({
    read: async () => own.text,
    write: async (text) => { own.text = text; own.copies.push(text); },
    writePrimary: async (text) => { own.primary.push(text); },
  });
  return { holds: own.text };
}

/**
 * A left drag over pane `leaf`'s screen, as the page hears one: pressed on the first text matching `text`, moved
 * `cells` to the right, and released there, with `shift` or `alt` (Option) held. What came of it: the selection
 * left (`selected`), and the left button's mouse reports the terminal sent its program meanwhile (`reports`).
 */
async function paneDrag(leaf: ViewLeaf, params: Params) {
  const t = leaf.terminal;
  const screenEl = leaf.container.querySelector<HTMLElement>('.xterm-screen');
  if (!screenEl) throw new Error('the pane has no screen');
  const re = new RegExp(textOf(params, 'text'));
  const b = t.buffer.active;
  let at: { row: number; col: number } | null = null;
  for (let row = 0; row < t.rows && !at; row++) {
    const m = re.exec(b.getLine(b.viewportY + row)?.translateToString(true) ?? '');
    if (m) at = { row, col: m.index };
  }
  if (!at) throw new Error(`/${re.source}/ is not on the pane's screen`);
  const box = screenEl.getBoundingClientRect();
  // The cell as xterm measures it (the screen's box may be taller than its rows).
  const cell = cellMetrics(t) ?? { width: box.width / t.cols, height: box.height / t.rows };
  const cw = cell.width;
  const ch = cell.height;
  const x = box.left + (at.col + 0.5) * cw;
  const y = box.top + (at.row + 0.5) * ch;
  const cells = typeof params.cells === 'number' ? params.cells : 5;
  // One click's press (`detail` 1): xterm starts a selection only from a click it can count.
  const base = { bubbles: true, cancelable: true, composed: true, clientY: y, button: 0, detail: 1, shiftKey: params.shift === true, altKey: params.alt === true };
  const sent: string[] = [];
  const listening = t.onData((d) => sent.push(d));
  try {
    t.clearSelection();
    const target = document.elementFromPoint(x, y) ?? screenEl;
    target.dispatchEvent(actAsUser(new MouseEvent('mousedown', { ...base, clientX: x, buttons: 1 })));
    for (let i = 1; i <= cells; i++) document.dispatchEvent(new MouseEvent('mousemove', { ...base, clientX: x + i * cw, buttons: 1 }));
    document.dispatchEvent(new MouseEvent('mouseup', { ...base, clientX: x + cells * cw, buttons: 0 }));
    await pause(200);
  } finally {
    listening.dispose();
  }
  const reports = [...sent.join('').matchAll(SGR)].filter((m) => (Number(m[1]) & ~(SGR_MODIFIERS | 32)) === 0).length;
  return { selected: t.getSelection(), reports };
}

/**
 * Where text `text` (a regular expression) is on pane `leaf`'s screen, CSS px: the box of its first match's cells,
 * for os.mouse to press on it through the system (dev_harness.rs).
 */
function paneTextBox(leaf: ViewLeaf, params: Params) {
  const t = leaf.terminal;
  const screenEl = leaf.container.querySelector<HTMLElement>('.xterm-screen');
  if (!screenEl) throw new Error('the pane has no screen');
  const re = new RegExp(textOf(params, 'text'));
  const b = t.buffer.active;
  for (let row = 0; row < t.rows; row++) {
    const m = re.exec(b.getLine(b.viewportY + row)?.translateToString(true) ?? '');
    if (!m) continue;
    const box = screenEl.getBoundingClientRect();
    const cell = cellMetrics(t) ?? { width: box.width / t.cols, height: box.height / t.rows };
    return { left: box.left + m.index * cell.width, top: box.top + row * cell.height, width: Math.max(1, m[0].length) * cell.width, height: cell.height, cellWidth: cell.width };
  }
  throw new Error(`/${re.source}/ is not on the pane's screen`);
}

/** Pane `leaf`'s text selected (`all`, the whole buffer) or not (`clear`); says how much is selected. */
function paneSelect(leaf: ViewLeaf, params: Params) {
  if (params.all === true) leaf.terminal.selectAll();
  else if (params.clear === true) leaf.terminal.clearSelection();
  else throw new Error('pane.select: all or clear');
  return { selected: leaf.terminal.getSelection().length };
}

/** The text of field `selector` selected, all of it, and the keyboard given to it (in the page: no window takes the focus). */
function selectField(root: ParentNode, selector: string) {
  const field = first(root, selector, undefined);
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw new Error(`${selector} is not a text field`);
  field.focus();
  field.select();
  return { value: field.value, selected: (field.selectionEnd ?? 0) - (field.selectionStart ?? 0) };
}

/** How long a permission request may take to be answered: the engine's own answer comes at once. */
const PERMISSION_WAIT_MS = 5000;

/**
 * Asks the engine, from this window's page, for permission `kind` (`notifications` or `geolocation`), as a page
 * would: what came of it (`denied`, `granted`, `default`, `unsupported` where the engine has no such API, or `no
 * answer` within PERMISSION_WAIT_MS, which a prompt waiting on the user would give). The app refuses every
 * permission (src-tauri/src/engine.rs), so the engine shows no prompt.
 */
async function askPermission(params: Params) {
  const kind = textOf(params, 'kind');
  const late = new Promise<string>((done) => setTimeout(() => done('no answer'), PERMISSION_WAIT_MS));
  let asked: Promise<string>;
  if (kind === 'notifications') {
    asked = typeof Notification === 'undefined' ? Promise.resolve('unsupported') : Notification.requestPermission().then(String, (e: unknown) => `error ${String(e)}`);
  } else if (kind === 'geolocation') {
    const geo = navigator.geolocation as Geolocation | undefined;
    asked = !geo
      ? Promise.resolve('unsupported')
      : new Promise<string>((done) => geo.getCurrentPosition(
        () => done('granted'),
        (e) => done(e.code === e.PERMISSION_DENIED ? 'denied' : `error ${e.code}`),
        { timeout: PERMISSION_WAIT_MS - 1000 },
      ));
  } else {
    throw new Error(`no permission ${kind} to ask for`);
  }
  return { kind, outcome: await Promise.race([asked, late]) };
}

/** The audio item's state in pane `leaf`'s menu (opened by a Shift+right click, then closed): ticked or not. */
function paneMenuMuted(leaf: ViewLeaf) {
  const item = openPaneMenu(leaf).querySelector<HTMLElement>('[role="menuitemcheckbox"]');
  const muted = item?.getAttribute('aria-checked') === 'true';
  const ready = item?.getAttribute('aria-disabled') !== 'true';
  document.body.click();
  return { muted, ready };
}

/** The page's device pixel ratio as it loaded: the engine's own zoom (Ctrl+= in the browser) would change it. */
const LOADED_RATIO = typeof window === 'undefined' ? 1 : window.devicePixelRatio;

/**
 * Pane `leaf`'s input to its pages (RFC 7.4): its scroll position (and whether it is scrolled back), what has the keyboard (its terminal, or
 * content `n`'s frame), and each content item's state: the key page's outline, its shield shown, its frame
 * focused. A canvas page that is the key page outlines the pane's screen (`canvasKeyPage`).
 */

function inputState(leaf: ViewLeaf) {
  const b = leaf.terminal.buffer.active;
  const frames = [...leaf.container.querySelectorAll<HTMLElement>('.termpaper-content-item')];
  const active = document.activeElement;
  const has = frames.findIndex((w) => !!active && w.contains(active));
  return {
    viewportY: b.viewportY,
    baseY: b.baseY,
    scrolledBack: b.viewportY < b.baseY,
    keyboard: has >= 0 ? `content ${has}` : leaf.container.contains(active) ? 'terminal' : 'elsewhere',
    contents: frames.map((w) => ({
      keyPage: w.classList.contains('termpaper-key-page'),
      shield: (w.querySelector<HTMLElement>('[data-termpaper-shield]')?.style.display ?? 'none') !== 'none',
      live: !!w.querySelector('iframe'),
    })),
    canvasKeyPage: !!leaf.container.querySelector('.termpaper-key-page-box'),
    // The keyboard modes its program asked for (keys/modes.ts).
    keyModes: { win32: leaf.keyModes.win32, kitty: leaf.keyModes.kitty, modifyOtherKeys: leaf.keyModes.modifyOtherKeys },
    // Its font: the size drawn, and its zoom (points from the Settings size: Ctrl+wheel, the font size keys).
    fontSize: leaf.terminal.options.fontSize,
    fontOffset: leaf.fontOffset,
    // Whether its program asked for bracketed paste (DECSET 2004), whether text is selected, and whether the
    // question before a multi-line paste shows (paste-warning.ts).
    bracketedPaste: leaf.terminal.modes.bracketedPasteMode,
    selection: leaf.terminal.hasSelection(),
    pasteWarning: pasteWarningShown(),
    // Whether the engine zoomed the page (its device pixel ratio moved from the page's load: a real Ctrl+= the
    // engine took, os.key), which the font size keys must never do.
    pageZoomed: window.devicePixelRatio !== LOADED_RATIO,
  };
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
    await pause(FADE_MS);
    const h = shown(edge);
    return h ? round(Number(getComputedStyle(h).opacity)) : 0;
  };
  const measure = async (edge: 'top' | 'right', near: { x: number; y: number }, gap: { x: number; y: number } | null, inside: { x: number; y: number }) => {
    moveTo(middle.x, middle.y);
    await pause(FADE_MS);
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

/**
 * The title bar's buttons: the gear's gap to the strip's right end (the room the frame keeps there aside),
 * and Termpaper's window buttons' icon centers, from the window's right (`closeIcon`) and from each other
 * (`maxToClose`, `minToMax`), as Termpaper's frame lays them (a copy measured off screen where the system's
 * frame hides them). `gearGapOk`: the gap, measured from the gear's right to the window buttons' left, is one
 * button's width (the gear's own, 28 px), beside Termpaper's window buttons or DWM's alike, else 4 px at most
 * (macOS and Linux in the system's frame). `buttonsOk`: each button
 * 28 px wide, their edges touching, the close icon 23 px from the right as 46 px buttons had it, and the
 * close button's right 9 px from the window's (the user's, hand check 6).
 */
function titlebarMetrics() {
  const f = frameNow();
  const gear = document.getElementById('titlebar-settings')!.getBoundingClientRect();
  const bar = document.getElementById('titlebar')!.getBoundingClientRect();
  const controls = document.getElementById('titlebar-controls')!;
  // One button's width, as the gear is drawn (28 px), whatever the CSS calls it.
  const buttonWidth = Math.round(gear.width * 10) / 10;
  const shown = controls.getClientRects().length > 0 ? controls.getBoundingClientRect().width : 0;
  const gearGap = Math.round((bar.right - (f.mode === 'system' ? f.right : 0) - shown - gear.right) * 10) / 10;
  const kept = f.mode === 'termpaper' || f.platform === 'windows';
  // The buttons as laid: these, or a copy at the right of an off-screen strip.
  let group = controls;
  let holder: HTMLElement | null = null;
  if (!shown) {
    holder = document.createElement('div');
    holder.style.cssText = 'position:fixed;left:0;top:-200px;width:400px;height:36px;display:flex;justify-content:flex-end;visibility:hidden';
    group = controls.cloneNode(true) as HTMLElement;
    group.removeAttribute('id');
    group.style.cssText = 'display:flex;align-items:stretch;height:100%';
    for (const b of group.querySelectorAll('[id]')) b.removeAttribute('id');
    holder.appendChild(group);
    const edge = document.getElementById('titlebar-edge')!.cloneNode() as HTMLElement;
    edge.removeAttribute('id');
    edge.style.cssText = 'flex:none;width:9px;height:100%';
    holder.appendChild(edge);
    document.getElementById('titlebar')!.appendChild(holder);
  }
  const right = holder ? holder.getBoundingClientRect().right : bar.right;
  const center = (i: number) => {
    const r = group.children[i]?.querySelector('svg')?.getBoundingClientRect();
    return r ? r.left + r.width / 2 : NaN;
  };
  const rects = [...group.children].map((b) => b.getBoundingClientRect());
  const widths = rects.map((r) => Math.round(r.width * 10) / 10);
  const touching = rects.every((r, i) => i === 0 || Math.abs(r.left - rects[i - 1]!.right) < 0.6);
  const closeToEdge = Math.round((right - (rects[2]?.right ?? NaN)) * 10) / 10;
  const [min, max, close] = [center(0), center(1), center(2)];
  holder?.remove();
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const icons = { closeIcon: r1(right - close), maxToClose: r1(close - max), minToMax: r1(max - min) };
  return {
    frame: `${f.mode} ${f.platform}`,
    gearGap,
    buttonWidth,
    widths,
    touching,
    closeToEdge,
    ...icons,
    gearGapOk: kept ? Math.abs(gearGap - buttonWidth) < 0.6 : gearGap <= 4.5,
    buttonsOk: widths.length === 3 && widths.every((w) => Math.abs(w - 28) < 0.6) && touching
      && Math.abs(icons.closeIcon - 23) < 0.6 && Math.abs(closeToEdge - 9) < 0.6,
  };
}

/**
 * Whether the pane's background image is what is drawn along its bottom: at points in its last 2 px rows,
 * the first of the elements there (top first) that paints anything paints the image, the terminal's own
 * canvases (drawn transparent over an image) aside. Waits for the image on the pane first.
 */
async function backgroundFill(leaf: ViewLeaf) {
  const pane = leaf.container;
  await until(() => pane.style.backgroundImage.includes('url(') || null, 'the background image on the pane', WAIT_MS);
  await pause(300);
  const r = pane.getBoundingClientRect();
  const screen = pane.querySelector('.xterm-screen')?.getBoundingClientRect();
  const y = r.bottom - 1.5;
  const painters: string[] = [];
  let drawn = 0;
  const xs = [0.3, 0.5, 0.7].map((f) => r.left + r.width * f);
  for (const x of xs) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el instanceof HTMLCanvasElement) continue;
      const s = getComputedStyle(el);
      const image = s.backgroundImage.includes('url(');
      const color = s.backgroundColor !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(s.backgroundColor);
      if (!image && !color) continue;
      painters.push(`${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/)[0] ?? ''}`);
      if (image) drawn++;
      break;
    }
  }
  return {
    paneBottom: Math.round(r.bottom * 10) / 10,
    rowsBottom: screen ? Math.round(screen.bottom * 10) / 10 : null,
    painters,
    toBottom: drawn === xs.length,
  };
}

/**
 * A pane's mini split dragged by its top edge (mini-split.ts), with the page's own mouse: scrolled back,
 * the strip at the setting's rows; dragged to the pane's top, at most its rows less 2 (the setting too);
 * dragged to its bottom, off (the setting 0, the strip gone); off, the strip 1 row high while the mouse is
 * over the last row and gone when it leaves; dragged up 4 rows from there, 4 rows. The setting and the
 * pane's view are put back after.
 *
 * Each sub-check says what it saw (`seen`: the strip open or not, its rows, the setting, whether the strip
 * had the mouse over the last row), and the system's own mouse events over the pane meanwhile are counted
 * (`systemMoves`), which the strip would follow too. On WSL a different sub-check failed each run (hand
 * check 5): the setting read back from this window's own older save (settings.ts reloadSettings).
 */
async function miniSplitDrag(leaf: ViewLeaf, out: Outside) {
  const before = out.settings().miniSplitRows;
  const t = leaf.terminal;
  const pane = leaf.container;
  const mini = leaf.miniSplit;
  const result: Record<string, unknown> = { paneRows: t.rows };
  const seen: Record<string, string> = {};
  const look = (name: string) => {
    seen[name] = `${mini.isOpen ? `open, ${mini.rowsShown} rows` : 'closed'}; setting ${out.settings().miniSplitRows}; over the last row ${mini.hovered}`;
  };
  const screen = () => pane.querySelector('.xterm-screen')!.getBoundingClientRect();
  const cell = () => screen().height / t.rows;
  const grip = () => pane.querySelector<HTMLElement>('.mini-split-grip');
  const fire = (target: EventTarget, type: string, x: number, y: number, buttons: number) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons }));
  // Pressed where a person would: on the line drawn above the strip (its middle row), at whatever is
  // there, which must be the grip, with the row-resize cursor (hand check 7: the line was not grabbable).
  const dragTo = async (y: number) => {
    const box = pane.querySelector<HTMLElement>('.mini-split');
    if (!box || !grip()) throw new Error('no mini split to drag');
    const b = box.getBoundingClientRect();
    const x = b.left + b.width / 2;
    const lineY = b.top - 1;
    const target = document.elementFromPoint(x, lineY);
    if (!target?.classList.contains('mini-split-grip')) {
      throw new Error(`the mini split's line at (${Math.round(x)}, ${Math.round(lineY)}) is ${target ? `${target.tagName.toLowerCase()}.${String(target.className).trim().split(/\s+/).join('.')}` : 'nothing'}, not its grip`);
    }
    if (getComputedStyle(target).cursor !== 'row-resize') throw new Error(`the grip's cursor is ${getComputedStyle(target).cursor}`);
    fire(target, 'mousedown', x, lineY, 1);
    for (let i = 1; i <= 4; i++) fire(document, 'mousemove', x, lineY + (y - lineY) * i / 4, 1);
    fire(document, 'mouseup', x, y, 0);
    await pause(100);
  };
  // The system's mouse over the pane meanwhile (the check's own events are untrusted).
  const moves: string[] = [];
  const count = (e: MouseEvent) => {
    if (!e.isTrusted || !(e.target instanceof Node) || !pane.contains(e.target)) return;
    moves.push(moves.length < 8 ? `${e.type} ${Math.round(e.clientX)},${Math.round(e.clientY)}` : '');
  };
  const kinds = ['mousemove', 'mouseover', 'mouseleave', 'mouseout', 'mouseenter'] as const;
  for (const type of kinds) window.addEventListener(type, count, true);
  try {
    if (before <= 0) await out.setSetting('miniSplitRows', 6);
    const setting = out.settings().miniSplitRows;
    t.scrollToBottom();
    t.scrollLines(-Math.max(5, t.rows));
    await until(() => (mini.isOpen ? true : null), 'the mini split, the pane scrolled back', WAIT_MS);
    look('opened');
    result.opened = mini.rowsShown === Math.min(Math.max(2, setting), t.rows - 2);
    await dragTo(screen().top - 50);
    look('tallest');
    result.tallest = mini.rowsShown;
    result.tallestOk = mini.rowsShown === t.rows - 2 && out.settings().miniSplitRows === t.rows - 2;
    await dragTo(screen().bottom + 50);
    look('off');
    result.offOk = !mini.isOpen && out.settings().miniSplitRows === 0;
    // Off: the strip 1 row high under the mouse over the last row, gone when it leaves.
    const last = { x: screen().left + screen().width / 2, y: screen().bottom - cell() / 2 };
    fire(document.elementFromPoint(last.x, last.y) ?? pane, 'mousemove', last.x, last.y, 0);
    await pause(100);
    look('hover');
    result.hoverOk = mini.isOpen && mini.rowsShown === 1;
    // The strip's top 4 rows up, a little past (a row is taken at its nearest).
    await dragTo(screen().bottom - 4 * cell() - 2);
    look('draggedOpen');
    result.draggedOpen = out.settings().miniSplitRows;
    result.draggedOpenOk = out.settings().miniSplitRows === 4 && mini.rowsShown === 4;
    await out.setSetting('miniSplitRows', 0);
    await pause(50);
    const middle = { x: last.x, y: screen().top + screen().height / 2 };
    fire(document.elementFromPoint(middle.x, middle.y) ?? pane, 'mousemove', middle.x, middle.y, 0);
    await pause(100);
    look('hoverGone');
    result.hoverGoneOk = !mini.isOpen;
  } finally {
    for (const type of kinds) window.removeEventListener(type, count, true);
    await out.setSetting('miniSplitRows', before);
    t.scrollToBottom();
  }
  result.seen = seen;
  result.systemMoves = { count: moves.length, first: moves.filter(Boolean) };
  result.ok = ['opened', 'tallestOk', 'offOk', 'hoverOk', 'draggedOpenOk', 'hoverGoneOk'].every((k) => result[k] === true);
  return result;
}

/**
 * A tab's activity glyph (activity-glyph.ts, over all its panes: the active tab's, where the pane is) as
 * its code point and color ("none", "other", "yellow" or "red", by the colors it is drawn in), and the
 * pane's change time on its bar: its text and whether it is shown (Settings' Pane shows change time).
 */
function paneGlyph(tabs: Tabs, leaf: ViewLeaf) {
  const kind = (el: HTMLElement | null, colors: Record<string, string>) => {
    const color = el?.style.color ?? '';
    const probe = document.createElement('span');
    const norm = (c: string) => {
      probe.style.color = c;
      return probe.style.color;
    };
    return Object.keys(colors).find((k) => norm(colors[k]!) === color) ?? color;
  };
  const tabEl = tabs.treeOf(tabOf(tabs, {}))?.getAllLeaves().includes(leaf)
    ? document.querySelector<HTMLElement>('.titlebar-tab.active .tab-activity')
    : null;
  const time = leaf.header.time;
  return {
    tab: { code: tabEl?.textContent?.codePointAt(0) ?? 0, color: kind(tabEl, chromeGlyphColors()) },
    time: { text: time.textContent ?? '', shown: !time.hidden && time.getClientRects().length > 0 },
  };
}

/**
 * Where the pane bar's text is drawn against the bar (pane-header.ts): the bar's box (its border aside),
 * the title's font, its baseline (a zero-size mark at the text's baseline), and from the font's metrics
 * (a canvas measures them) the ink of a capital H and of the title itself. `capOffset`: the capital's ink
 * center less the bar's center, in px (negative: too high); `centered`: within 1 px.
 */
function paneHeaderText(leaf: ViewLeaf) {
  return textOffset(leaf.header.el, leaf.header.title);
}

/**
 * The same for any text (`ui.textOffset`): the first element `selector` matches, against its closest
 * `box` (itself by default), to say whether the pane bar's text alone sits high or all text does.
 */
function textOffsetOf(root: ParentNode, params: Params) {
  const text = first(root, textOf(params, 'selector'), undefined);
  const box = typeof params.box === 'string' ? text.closest<HTMLElement>(params.box) ?? text : text;
  return textOffset(box, text);
}

function textOffset(bar: HTMLElement, title: HTMLElement) {
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const box = bar.getBoundingClientRect();
  const cs = getComputedStyle(bar);
  // Measured against its own line: where the line is, before a centering move of the text (text-center.ts).
  const moved = bar === title && cs.position === 'relative' ? parseFloat(cs.top) || 0 : 0;
  const inner = { top: box.top - moved + parseFloat(cs.borderTopWidth), bottom: box.bottom - moved - parseFloat(cs.borderBottomWidth) };
  const center = (inner.top + inner.bottom) / 2;
  const ts = getComputedStyle(title);
  const mark = document.createElement('span');
  mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
  const text = title.textContent ?? '';
  title.appendChild(mark);
  const baseline = mark.getBoundingClientRect().bottom;
  mark.remove();
  const g = document.createElement('canvas').getContext('2d')!;
  g.font = `${ts.fontStyle} ${ts.fontWeight} ${ts.fontSize} ${ts.fontFamily}`;
  const cap = g.measureText('H');
  const ink = g.measureText(text || 'H');
  const capTop = baseline - cap.actualBoundingBoxAscent;
  const capBottom = baseline + cap.actualBoundingBoxDescent;
  const capOffset = r1((capTop + capBottom) / 2 - center);
  const inkTop = baseline - ink.actualBoundingBoxAscent;
  const inkBottom = baseline + ink.actualBoundingBoxDescent;
  const probe = g.measureText(PROBE_TEXT);
  const probeTop = baseline - probe.actualBoundingBoxAscent;
  const probeBottom = baseline + probe.actualBoundingBoxDescent;
  // The bar's box (its moved box, where the bar is the text), cut by every box that clips the text.
  const clip = clipBox(title, bar === title ? { top: -Infinity, bottom: Infinity } : inner);
  return {
    bar: { top: r1(inner.top), bottom: r1(inner.bottom), center: r1(center) },
    font: `${ts.fontSize} ${ts.fontFamily}`,
    lineHeight: ts.lineHeight,
    baseline: r1(baseline),
    fontAscent: r1(cap.fontBoundingBoxAscent), fontDescent: r1(cap.fontBoundingBoxDescent),
    cap: { top: r1(capTop), bottom: r1(capBottom) },
    ink: { text: text.slice(0, 40), top: r1(inkTop), bottom: r1(inkBottom) },
    capOffset,
    centered: Math.abs(capOffset) <= 1,
    // Where the ink may be drawn: the bar's box, and every box that clips the text.
    clip: { top: r1(clip.top), bottom: r1(clip.bottom) },
    probe: { text: PROBE_TEXT, top: r1(probeTop), bottom: r1(probeBottom) },
    // No glyph cut: the text's ink, and accented capitals' and descenders' (PROBE_TEXT), within it.
    inside: [inkTop, probeTop].every((t) => t >= clip.top - 0.5) && [inkBottom, probeBottom].every((b) => b <= clip.bottom + 0.5),
  };
}

/** Text whose ink reaches about as high and as low as a title's can: accented capitals and descenders. */
const PROBE_TEXT = 'ÀÉÎ gjpqy';

/** The box `title`'s ink is drawn within: `start`, cut by every box from `title` up to the page's that clips. */
function clipBox(title: HTMLElement, start: { top: number; bottom: number }) {
  let { top, bottom } = start;
  for (let el: HTMLElement | null = title; el; el = el.parentElement) {
    const cs = getComputedStyle(el);
    if (cs.overflowY === 'visible') continue;
    const r = el.getBoundingClientRect();
    top = Math.max(top, r.top + parseFloat(cs.borderTopWidth));
    bottom = Math.min(bottom, r.bottom - parseFloat(cs.borderBottomWidth));
  }
  return { top, bottom };
}

const encoder = new TextEncoder();

async function send(tabs: Tabs, params: Params, text: string, out: Outside) {
  const leaf = leafOf(tabs, params);
  const data = encoder.encode(text);
  await out.send(leaf.sessionId, data);
  return { sessionId: leaf.sessionId, bytes: data.length };
}

/** Every pane of the window, in every tab, as renderer-health.ts counts them. */
function healthPanes(tabs: Tabs): HealthPane[] {
  const panes: HealthPane[] = [];
  for (const id of tabs.tabIds()) {
    for (const leaf of tabs.treeOf(id)?.getAllLeaves() ?? []) {
      const handler = (leaf as Partial<ViewLeaf>).canvas?.handler;
      panes.push({ terminal: leaf.terminal, textures: handler?.registry.size, canvases: handler?.host.canvases });
    }
  }
  return panes;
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
      return query(root, textOf(params, 'selector'), params.rects === true, Array.isArray(params.styles) ? params.styles.filter((p): p is string => typeof p === 'string') : []);
    case 'ui.scrollTo': {
      // An element scrolled into the middle of the view (a Settings row below the fold, for a shot).
      const el = root.querySelector<HTMLElement>(textOf(params, 'selector'));
      if (!el) throw new Error(`nothing matches ${textOf(params, 'selector')}`);
      el.scrollIntoView({ block: 'center' });
      return query(root, textOf(params, 'selector'));
    }
    case 'ui.click':
      return click(root, textOf(params, 'selector'), typeof params.text === 'string' ? params.text : undefined, params.atPoint === true, params.dry === true,
        typeof params.x === 'number' && typeof params.y === 'number' ? { x: params.x, y: params.y } : undefined, numberOf(params, 'index') ?? 0);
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
    case 'pane.key':
      return paneKey(leafOf(tabs, params), params);
    case 'pane.pointer':
      return panePointer(leafOf(tabs, params), params);
    case 'pane.link': {
      // A link in the pane's text pressed as the user would, with Ctrl (Cmd on the Mac): pane-link.ts.
      const leaf = leafOf(tabs, params);
      return paneLink(leaf.terminal, leaf.container, params, () => leaf.selectionCursor.getRectText());
    }
    case 'pane.wheel':
      return paneWheel(leafOf(tabs, params), params);
    case 'ui.keyWalk':
      return keyWalk(params);
    case 'keys.capture':
      return keysCapture(params);
    case 'keys.press':
      return keysPress(params);
    case 'keys.settingsNav':
      return settingsNav(params);
    case 'pane.pageContent': {
      // Allow Page Content in a pane: its content items, the consent bar, its strip's notice, its consent.
      const leaf = leafOf(tabs, params);
      const notice = leaf.container.querySelector<HTMLElement>('.pane-top-bar.content-ignored .pane-top-bar-text');
      // The bar at the top of the pane (the consent bar, or Ignore's notice): right under the pane bar, and
      // over none of the terminal's screen.
      const bar = leaf.container.querySelector<HTMLElement>(':scope > .pane-top-bar');
      const screen = leaf.container.querySelector<HTMLElement>('.xterm-screen')?.getBoundingClientRect();
      const box = bar?.getBoundingClientRect();
      const top = bar ? {
        afterHeader: !!bar.previousElementSibling?.classList.contains('pane-header'),
        coversText: !!box && !!screen && box.bottom > screen.top + 0.5 && box.top < screen.bottom,
        kind: bar.classList.contains('consent-bar') ? 'consent' : 'ignored',
      } : null;
      return {
        bar: top,
        consent: leaf.protocol.scopes.consent,
        consentBar: !!leaf.container.querySelector('.consent-bar'),
        contents: leaf.container.querySelectorAll('.termpaper-content-item').length,
        notice: notice?.textContent ?? null,
      };
    }
    case 'pane.placement': {
      // Line feed content's places (RFC 8.2 to 8.4): each item's box against the pane's screen, in CSS px and
      // in cells, under the text or over it; the pane's default background transparent or not (content under
      // its text makes it so); and the cells the renderer is told content covers (masked under the text, nf).
      const leaf = leafOf(tabs, params);
      const screen = leaf.container.querySelector<HTMLElement>('.xterm-screen');
      const at = screen?.getBoundingClientRect();
      const cell = { width: leaf.terminal.cols ? (at?.width ?? 0) / leaf.terminal.cols : 0, height: leaf.terminal.rows ? (at?.height ?? 0) / leaf.terminal.rows : 0 };
      const round = (n: number) => Math.round(n * 10) / 10;
      const items = [...leaf.container.querySelectorAll<HTMLElement>('.termpaper-content-item')].map((el) => {
        const r = el.getBoundingClientRect();
        const shown = el.style.display !== 'none';
        return {
          shown,
          under: el.classList.contains('termpaper-content-under'),
          still: !el.querySelector('iframe'),
          row: shown && cell.height ? round((r.top - (at?.top ?? 0)) / cell.height) : null,
          col: shown && cell.width ? round((r.left - (at?.left ?? 0)) / cell.width) : null,
          rows: shown && cell.height ? round(r.height / cell.height) : null,
          cols: shown && cell.width ? round(r.width / cell.width) : null,
        };
      });
      const cover = leaf.segmentManager.contentLayers().cover();
      let masked = 0;
      let hidden = 0;
      for (let k = 0; cover && k < cover.mask.length; k++) {
        if (cover.mask[k]! >= 0) masked++;
        if (cover.noFg[k]) hidden++;
      }
      // Tinted items (RFC 8.4, `tn`): each one's cells drawn as its tint, and the snapshots of its page so far.
      const tints = cover ? [...cover.textures.entries()].map(([handle, texture]) => {
        let cells = 0;
        for (let k = 0; k < cover.tint.length; k += 3) if (cover.tint[k] === handle) cells++;
        return { cells, snapshots: texture.canvas.frame };
      }) : [];
      // The stills (spec 2.2): each one empty (neither method froze it) or a picture, with how much of it is not
      // transparent; and the window's freezes by the method that made them (Frozen Content Capture).
      const stills = await Promise.all([...leaf.container.querySelectorAll<HTMLElement>('.termpaper-still, .termpaper-still-empty')].map(stillInk));
      return { items, transparent: leaf.renderer.transparentBackground, masked, hidden, rows: leaf.terminal.rows, cols: leaf.terminal.cols, placements: leaf.segmentManager.placements(), tints, stills, freezes: { ...freezesMade } };
    }
    case 'pane.textBox':
      return paneTextBox(leafOf(tabs, params), params);
    case 'pane.pageBox':
      // One of a pane's pages' box (content or canvas, `index`), CSS px, for os.mouse (dev_harness.rs).
      return pageBox(leafOf(tabs, params), params).box;
    case 'pane.input':
      return inputState(leafOf(tabs, params));
    case 'pane.rightClick':
      return paneRightClick(leafOf(tabs, params), params);
    case 'pane.gear':
      return paneGear(leafOf(tabs, params));
    case 'pane.menuItem':
      return paneMenuItem(leafOf(tabs, params), params);
    case 'pane.select':
      return paneSelect(leafOf(tabs, params), params);
    case 'pane.drag':
      return paneDrag(leafOf(tabs, params), params);
    case 'ui.hover': {
      // The mouse onto the first element `selector` matches, or with `leave` off it, as the engine tells it.
      const el = first(root, textOf(params, 'selector'), undefined);
      const leave = params.leave === true;
      el.dispatchEvent(new MouseEvent(leave ? 'mouseleave' : 'mouseenter'));
      el.dispatchEvent(new MouseEvent(leave ? 'mouseout' : 'mouseover', { bubbles: true }));
      return { over: !leave };
    }
    case 'ui.select':
      return selectField(root, textOf(params, 'selector'));
    case 'ui.systemFullScreen': {
      // The window taken for in macOS's full screen (or out of it), as window/chrome.ts would learn it (full-screen.ts).
      const on = params.on === true;
      document.dispatchEvent(new CustomEvent(SYSTEM_FULL_SCREEN_EVENT, { detail: on }));
      return { on };
    }
    case 'ui.systemMenuBar': {
      // macOS's menu bar come down over the window's top (`top` CSS px from the page's top to its bottom) or
      // gone up, as window/chrome.ts would learn it from the app (menu_bar.rs): an automatic run cannot move the mouse
      // to the screen's top.
      const down = params.down === true;
      const top = down && typeof params.top === 'number' ? params.top : 0;
      document.dispatchEvent(new CustomEvent(MENU_BAR_EVENT, { detail: { down, top } }));
      return { down, top };
    }
    case 'ui.barAccessory': {
      // The bar taken for in the full screen title bar's window (or out of it), as window/chrome.ts would learn it from
      // the app (full_screen_bar.rs): its + and [+] lists are native menus there.
      // `standIn`: its native menus answered by ui.popupMenu and ui.choosePopup until it goes off (or is told
      // again without), never shown.
      const on = params.on === true;
      const standIn = on && params.standIn === true;
      popupStandIn(standIn);
      document.dispatchEvent(new CustomEvent(BAR_ACCESSORY_EVENT, { detail: on }));
      return { on, standIn };
    }
    case 'ui.barMarker':
      // The bar painted one solid marker color (magenta) with nothing on it, or as it was: what the app's
      // window.barCover (src-tauri/src/bar_cover.rs) looks for in the screen's pixels where the bar is.
      return barMarker(params.on === true);
    case 'ui.popupMenu':
      // The native menu the page asked for and nobody has chosen from.
      return { open: popupOpen() && pendingPopup !== null, items: pendingPopup?.items ?? [] };
    case 'ui.choosePopup': {
      // The native menu answered with item `id`, or closed with no choice (null).
      const pending = pendingPopup;
      if (!pending) throw new Error('no native menu is open');
      pendingPopup = null;
      // `first`: the first item that has an id, so a check need not know the machine's shells.
      const id = params.first === true ? (pending.items.find((i) => i.id)?.id ?? null) : typeof params.id === 'string' ? params.id : null;
      pending.choose(id);
      return { id };
    }
    case 'ui.appMenu':
      // The Mac's menu bar as the app made it, against this window's own bar (app-menu-check.ts).
      return appMenuCheck(document);
    case 'app.checkClipboard':
      return useCheckClipboard(params);
    case 'app.editSelectAll':
      // The Mac's Edit menu's Select All, as the app tells the focused window (src-tauri/src/edit_menu.rs).
      await emitTo(label, 'edit-select-all');
      await pause(200);
      return { selection: leafOf(tabs, params).terminal.hasSelection() };
    case 'ui.askPermission':
      return askPermission(params);
    case 'pane.menuMuted':
      return paneMenuMuted(leafOf(tabs, params));
    case 'pane.edgeHandles':
      return edgeHandles(leafOf(tabs, params));
    case 'pane.backgroundFill':
      return backgroundFill(leafOf(tabs, params));
    case 'pane.miniSplitDrag':
      return miniSplitDrag(leafOf(tabs, params), out);
    case 'titlebar.metrics':
      return titlebarMetrics();
    case 'ui.design':
      // The UI design's measurable facts (ui-design.ts): buttons, tabs, pane bar, Settings' pane bar rows.
      return designMetrics();
    case 'ui.theme':
      // Settings' Theme as the window shows it (ui-design.ts).
      return themeLook();
    case 'ui.themeOsSwitch':
      return themeOsSwitch();
    case 'tab.hover':
      return tabHover(params, (i) => (tabs.treeOf(tabs.tabIds()[i] ?? '')?.getAllLeaves() ?? []).map((l) => l.terminal));
    case 'ui.fieldMenu':
      return fieldMenu(root, params);
    case 'pane.settingsClose':
      return paneSettingsClose(params);
    case 'tab.drag':
      return tabDrag(params);
    case 'tab.dropPoint':
      return dropPoint(params);
    case 'pane.dragTo':
      return paneDragTo(tabs, params);
    case 'pane.dropPoint':
      return paneDropPoint(tabs, params);
    case 'pane.layout':
      return paneLayout(tabs, params);
    case 'pane.screens':
      return paneScreens(tabs);
    case 'tab.tearTo':
      return tearTo(params);
    case 'tab.keySelect': {
      // Tabs chosen from the keyboard, as tab focus mode does it (Alt+Left and Alt+Right): `steps` to the
      // right, or to the left where negative. The strip as it shows then (ui-design.ts stripView).
      const steps = typeof params.steps === 'number' ? params.steps : -1;
      tabs.enterTabFocusMode();
      for (let i = 0; i < Math.abs(steps); i++) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: steps < 0 ? 'ArrowLeft' : 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
      }
      tabs.exitTabFocusMode();
      await pause(100);
      return { active: tabs.tabIds().indexOf(tabs.activeTab ?? ''), ...stripView() };
    }
    case 'settings.search':
      return settingsSearch(params);
    case 'settings.toc':
      return settingsToc(params);
    case 'ui.focusStandIn':
      return focusStandIn(params);
    case 'pane.cursor':
      return paneCursor(leafOf(tabs, params).terminal, params);
    case 'ui.textOffset':
      return textOffsetOf(root, params);
    case 'pane.scrollback': {
      // A pane's scrollback: the rows in memory, those put back from its store on disk, the store's rows
      // (as counted, and on disk), the view's place and the buffer's first row. With `scroll` ("top" or
      // "bottom"), the view moved there first, and the rows it puts back waited for; with `remember`, the
      // pane's store key kept for `remembered`, which reads that store's rows on disk alone (the pane closed).
      if (params.remembered) return { disk: rememberedStore ? await tauriStoreFile.len(rememberedStore) : -1 };
      const leaf = leafOf(tabs, params);
      const terminal = leaf.terminal;
      const store = leaf.scrollbackStore;
      if (params.scroll === 'top') {
        terminal.scrollToTop();
        // Each page put back moves the top further up: scrolled to it again until no more come.
        let before = -1;
        while (terminal.prependedScrollback !== before) {
          before = terminal.prependedScrollback;
          await store?.putBack(PAGE_ROWS);
          terminal.scrollToTop();
        }
      } else if (params.scroll === 'bottom') {
        terminal.scrollToBottom();
      }
      await store?.settled();
      if (params.remember && store) rememberedStore = store.key;
      const buffer = terminal.buffer.normal;
      return {
        memory: terminal.options.scrollback, rows: buffer.length - terminal.rows, prepended: terminal.prependedScrollback,
        stored: store?.length ?? 0, disk: store ? await tauriStoreFile.len(store.key) : 0, unseen: store?.unseen ?? 0,
        viewportY: buffer.viewportY, baseY: buffer.baseY, first: buffer.getLine(0)?.translateToString(true) ?? '',
      };
    }
    case 'pane.find': {
      // Find in a pane (find-bar.ts) as its key opens it: `query` found, `steps` more matches gone to
      // (older; negative newer): the bar's status, the selection, and the view's place.
      const leaf = leafOf(tabs, params);
      openFind(leaf);
      const bar = leaf.findBar!;
      bar.element.querySelector<HTMLInputElement>('input')!.value = textOf(params, 'query');
      await bar.search();
      const steps = typeof params.steps === 'number' ? params.steps : 0;
      for (let i = 0; i < Math.abs(steps); i++) await bar.step(steps > 0 ? 1 : -1);
      const result = {
        status: bar.element.querySelector('.find-bar-status')?.textContent ?? '', selection: leaf.terminal.getSelection(),
        open: bar.isOpen, viewportY: leaf.terminal.buffer.normal.viewportY,
      };
      if (params.close) bar.close();
      return result;
    }
    case 'pane.commandHistory':
      // What the pane keeps for Previous Commands, and what its next layout save would write of it.
      return { commands: [...leafOf(tabs, params).commandHistory.commands] };
    case 'pane.commandBlocks': {
      // The pane's command blocks (experimental: command-block-view.ts); null while the flag is off.
      const view = leafOf(tabs, params).commandBlocks;
      if (!view) return { blocks: null };
      return {
        blocks: view.blocks.blocks.map((b) => ({
          command: b.command, exit: b.exit, folded: b.folded, row: b.head.line,
          output: view.blocks.outputText(b), marked: !!b.end,
        })),
        marks: leafOf(tabs, params).container.querySelectorAll('.command-block-mark').length,
      };
    }
    case 'recipes.list': {
      // Every recipe's name, those the pane's menu lists (`shown`: with steps for its program), and the rest (`hidden`).
      await refreshRecipeNames();
      const names = await recipeStore().names();
      const shown = recipeNames(leafOf(tabs, params));
      return { names, shown, hidden: names.filter((n) => !shown.includes(n)) };
    }
    case 'recipes.save': {
      const name = await recipeStore().save(textOf(params, 'title'), textOf(params, 'text'));
      // Listed for the next pane menu, as Save as Recipe does.
      await refreshRecipeNames();
      return { name };
    }
    case 'pane.runRecipe': {
      // A recipe run as its form's Run runs it (recipes/pane-recipes.ts), its values given.
      const leaf = leafOf(tabs, params);
      if (!leaf.recipes) throw new Error('no recipes in this pane');
      const recipe = await recipeStore().read(textOf(params, 'name'));
      if (!recipe) throw new Error('no such recipe');
      const values = (params.values ?? {}) as Record<string, string>;
      await refreshRecipeNames();
      const steps = recipeStepsFor(leaf, recipe);
      return leaf.recipes.run(linesOf(steps.map((s) => fillStep(s.text, values))));
    }
    case 'themes.save': {
      // The window's look saved as a theme (Settings > Themes' Save), `look` over it (a check's own values).
      const look = (params.look ?? {}) as Partial<Settings>;
      const name = await saveLookAsTheme(textOf(params, 'name'), { ...getSettings(), ...look });
      return { name, themes: [...themeNames()] };
    }
    case 'pane.setTheme': {
      // A pane's theme chosen as its menu's Pane Theme does (null: the window's settings); what it draws with.
      const leaf = leafOf(tabs, params);
      setPaneTheme(leaf, typeof params.name === 'string' ? params.name : null);
      await pause(100);
      return { theme: leaf.theme ?? null, fontSize: leaf.terminal.options.fontSize ?? null };
    }
    case 'pane.hints': {
      // Hints (experimental: hints/): `enter` labels what is shown (as their key does); `choose` acts on a
      // label (as typing it does, Shift with `copy`); either way the labels shown come back.
      const hints = leafOf(tabs, params).hints;
      if (!hints) throw new Error('no hints in this pane');
      if (params.enter === true) hints.enter();
      const shown = hints.shown();
      const chosen = typeof params.choose === 'string' ? hints.choose(params.choose, params.copy === true) : null;
      // `pressFor`: the label of the match with that text typed as keys, through the pane's own key path.
      if (typeof params.pressFor === 'string') {
        const label = shown.find((s) => s.text === params.pressFor)?.label;
        if (!label) throw new Error(`no hint for ${params.pressFor}`);
        const leaf = leafOf(tabs, params);
        for (const key of label) paneKey(leaf, { key, shift: params.copy === true });
        await pause(100);
        return { active: hints.active, pressed: label };
      }
      return { active: hints.active, chosen: chosen?.text ?? null, shown };
    }
    case 'pane.blockAction': {
      const view = leafOf(tabs, params).commandBlocks;
      if (!view) throw new Error('no command blocks in this pane');
      runBlockAction(view, textOf(params, 'action') as Parameters<typeof runBlockAction>[1]);
      return { viewportY: leafOf(tabs, params).terminal.buffer.active.viewportY };
    }
    case 'pane.headerText':
      return paneHeaderText(leafOf(tabs, params));
    case 'pane.glyph':
      return paneGlyph(tabs, leafOf(tabs, params));
    case 'tab.new': {
      const shell = typeof params.shell === 'string' ? params.shell : null;
      await tabs.createTab(shell, shell ?? 'Terminal');
      // The new tab is the active one: its index, for the commands that name it after.
      return { tabs: tabs.tabIds().length, index: tabs.tabIds().indexOf(tabs.activeTab ?? '') };
    }
    case 'pane.split': {
      // The pane split as the menu's split does once a shell is chosen: the pane's own shell, or `shell`.
      const tab = tabOf(tabs, params);
      const tree = tabs.treeOf(tab);
      const leaf = leafOf(tabs, params);
      const direction = params.direction === 'horizontal' ? 'horizontal' : params.direction === 'vertical' || params.direction === undefined ? 'vertical' : null;
      if (!tree || !direction) throw new Error(direction ? 'the tab has no panes' : 'direction is horizontal or vertical');
      const made = await tree.split(leaf, direction, typeof params.shell === 'string' ? params.shell : leaf.shellPath);
      return { panes: tree.getAllLeaves().length, index: tree.getAllLeaves().indexOf(made) };
    }
    case 'pane.close': {
      // As Shift+Alt+Delete: the pane goes, or its tab with its last pane.
      const tree = tabs.treeOf(tabOf(tabs, params));
      if (!tree) throw new Error('the tab has no panes');
      tree.closePane(leafOf(tabs, params));
      return { tabs: tabs.tabIds().length };
    }
    case 'pane.colors':
      // Each kind of color drawn in the pane (with `write`, written first), against the overrides.
      return colorProbe(leafOf(tabs, params), out.settings(), params.write === true, params.scrollBack === true);
    case 'pane.record':
      // What the program writes to the pane, from `start` on, summed up (pane-record.ts).
      return paneRecord(leafOf(tabs, params), params.start === true, typeof params.around === 'string' ? params.around : undefined);
    case 'pane.cells':
      // The screen's cells as runs of the same attributes (pane-record.ts).
      return paneCells(leafOf(tabs, params), numberOf(params, 'from') ?? 0, numberOf(params, 'to'));
    case 'pane.colorState':
      // Every pane's theme (hidden tabs and mini split strips too), against the overrides.
      return colorState(tabs.tabIds().flatMap((id, tab) => (tabs.treeOf(id)?.getAllLeaves() ?? []).map((leaf, pane) => ({ tab, pane, leaf }))), out.settings());
    case 'app.shells':
      return out.shells();
    case 'app.shellIcon':
      // A shell's icon made from its name (shell_icon.rs): its file, the icon listed and the tab's.
      return shellIconFacts(params);
    case 'renderer.health':
      return rendererHealth(healthPanes(tabs), out.renderer());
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
    case 'background.state':
      return backgroundState(() => tabs.treeOf(tabOf(tabs, params))?.getAllLeaves() ?? [], params);
    case 'background.points':
      return backgroundPoints(() => tabs.treeOf(tabOf(tabs, params))?.getAllLeaves() ?? [], params);
    case 'background.trace':
      return backgroundTrace(params);
    case 'background.stats':
      return backgroundStats(params);
    case 'background.screen':
      return backgroundScreen(() => tabs.treeOf(tabOf(tabs, params))?.getAllLeaves() ?? [], params);
    case 'settings.get':
      return out.settings();
    case 'settings.set': {
      const key = textOf(params, 'key');
      // The settings with the platform's default are absent until set; null unsets one again.
      if (!(key in out.settings()) && !PLATFORM_DEFAULT_SETTINGS.includes(key)) throw new Error(`no setting ${key}`);
      // Answered once settings.json is written: a Termpaper stopped right after (the soak's setup, which
      // starts it again to take them) must find them there. Answered before, a run on WSL lost a
      // consent setting so, and every program waited on its consent prompt.
      await out.setSetting(key as keyof Settings, params.value === null ? undefined : params.value);
      return out.settings()[key as keyof Settings] ?? null;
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
  traceBlinks();
  listenToBackground();
  await win.listen<Request>(REQUEST_EVENT, ({ payload }) => {
    const { id, method } = payload;
    answer(tabs, win.label, method, payload.params ?? {})
      .then((result) => emit(REPLY_EVENT, { id, result: result ?? null }))
      .catch((e: unknown) => emit(REPLY_EVENT, { id, error: e instanceof Error ? e.message : String(e) }))
      .catch((e) => log.warn('dev-harness', 'Could not answer the harness:', e));
  });
  await emit(READY_EVENT, { label: win.label });
}

/**
 * app.shellIcon: the icon the app made for the shell named `name` (shell_icon.rs) in the config folder's
 * `shell-icons/<file>`: whether the file is there and an SVG, whether the shell's listed icon is that file,
 * and whether every pane of that shell shows it on its bar. With `remove`, the file is deleted first and the shells
 * listed again, so it is made again.
 */
async function shellIconFacts(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const name = typeof params.name === 'string' ? params.name : '';
  const file = typeof params.file === 'string' ? params.file : '';
  if (!name || !/^[a-z0-9-]+\.svg$/.test(file)) throw new Error('app.shellIcon needs a name and a file (name.svg)');
  const path = `shell-icons/${file}`;
  let removed = false;
  if (params.remove === true) {
    await invoke('delete_config', { path });
    removed = (await invoke<string | null>('read_config', { path })) === null;
    shellsChanged();
  }
  const shell = (await listShells()).find((s) => s.name === name);
  // The panes' bar icons follow the list a moment later (tab-manager.ts showShells).
  await pause(300);
  const svg = await invoke<string | null>('read_config', { path });
  const prefix = 'data:image/svg+xml;base64,';
  const url = typeof shell?.iconUrl === 'string' ? shell.iconUrl : null;
  const listed = url?.startsWith(prefix) ? new TextDecoder().decode(Uint8Array.from(atob(url.slice(prefix.length)), (c) => c.charCodeAt(0))) : null;
  // The panes of that shell, by their bars' icons (the tab shows its layout icon since 2027-01-02).
  const tabs = [...document.querySelectorAll<HTMLImageElement>('.pane-header-shell-icon')].filter((i) => i.dataset.shell === name);
  return {
    listedShell: !!shell,
    removed,
    exists: svg !== null,
    svg: !!svg && svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') && svg.trimEnd().endsWith('</svg>'),
    listedIsFile: svg !== null && listed === svg,
    tabs: tabs.length,
    tabShows: tabs.length > 0 && !!url && tabs.every((i) => i.getAttribute('src') === url),
  };
}
