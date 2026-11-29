/**
 * uiSnapshots: the app's own surfaces, screenshot by screenshot, against
 * baselines taken before (pixel for pixel), with the computed styles of
 * every element of the chrome alongside. It guards a change that must not
 * change what the app looks like (styles moved between files, the UI code
 * reorganised): any pixel or style that differs fails the scene, and its
 * picture and a map of what differs are kept to look at.
 *
 * Opt-in: scripts/self-test.ps1 -Scenes uiSnapshots -Snapshots <folder>. The folder's baseline/ holds
 * the screenshots compared against; a missing one fails the scene, unless the run takes baselines
 * (-UpdateSnapshots), which writes those missing. current/ gets this run's, diff/ the differences.
 * Without a folder the scene is skipped. It is the suite's first scene, so it starts from the same
 * state whether it runs alone or with the others. Baselines are the machine's own: its fonts, its
 * scale, its Windows build (cmd.exe's banner). The system frame's (`system-*`) are its Windows build's in
 * one more way: its Settings panel offers Mica only on Windows 11 22H2 and later.
 *
 * Deterministic: a fixed window size, the shells' own output (cmd.exe at its prompt), no animation,
 * transition or text caret, the title bar row's colour (the platform's otherwise: the machine's theme
 * and accent) and the activity glyphs (a pattern of the screen's text, fading) pinned; the
 * mouse moves only where a hover is shot; menus and keys go to the app's own listeners as untrusted
 * events, so nothing takes the focus and no engine behaviour runs.
 */
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import { cdp } from '../../harness/input';
import type { Point } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, examples, newTab, sleep, split, Win } from '../app';
import { cellMetrics } from '../../cell-metrics';
import { chordEvents } from '../../harness/events';
import { frameEval, frameKeys } from '../frames';
import { ICON_FULL_MS, SpeakerIcon } from '../../audio/speaker';
import { hidePaneMenu } from '../../pane-menu';
import { showConsentBar } from '../../consent-prompt';
import { InputStrip } from '../../input-progress';
import { chooseLaunch } from '../../launch-popup';
import { WindowSetManager } from '../../window-set-manager';
import { promptPresetName } from '../../preset-ui';
import type { Terminal } from '@xterm/xterm';
import { nth } from '../../bounds';
import { edgeBox } from '../../edge-split';
import { glyphsSettled } from '../../activity-glyph';
import { warnWith } from '../../log';
import { getSettings, updateSetting } from '../../settings';
import { applyChrome, pinPlatformChrome, setWindowActive, windowActiveNow } from '../../chrome';
import { systemFrame } from '../../frame';

type Folder = 'baseline' | 'current' | 'diff';

const snapshotFile = (action: 'read' | 'write' | 'remove', folder: Folder, name: string, bytes?: Uint8Array) =>
  invoke<string | null>('selftest_snapshot', { action, folder, name, base64: bytes ? toBase64(bytes) : null });

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromBase64(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** The style that holds still what would move between two screenshots. */
const PINS = `
*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }
.tab-activity { color: rgb(127, 127, 150) !important; opacity: 1 !important; }
`;

/** The platform's chrome colour the screenshots are taken in: Windows 11's dark title bar (chrome.rs). */
const SNAPSHOT_CHROME = '#202020';

/** What the activity glyphs show while pinned (a pattern of the screen's text, which varies with timing). */
const PINNED_GLYPH = '\u28ff';
/** What the panes' change times show while pinned (the time of day varies). */
const PINNED_TIME = '3:07pm';

/** The computed properties compared, for every element of the chrome. */
const PROPERTIES = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'box-sizing', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius', 'outline', 'outline-offset', 'box-shadow',
  'color', 'background-color', 'background-image', 'opacity', 'visibility', 'filter', 'accent-color',
  'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align', 'text-overflow', 'white-space', 'direction',
  'overflow-x', 'overflow-y', 'flex-grow', 'flex-shrink', 'flex-basis', 'flex-direction', 'align-items', 'justify-content', 'gap',
  'z-index', 'transform', 'cursor', 'pointer-events', 'user-select', 'float',
  'transition-property', 'transition-duration', 'transition-timing-function', 'animation-name', 'animation-duration', 'animation-fill-mode',
];

/**
 * The computed styles of every element of the document's body, by its place: of the chrome (`inside`
 * false, a terminal's own parts aside: xterm's styles), or of what Termpaper puts in the terminals
 * (`inside`: each terminal's screen, and the content items, overlays and outlines on it).
 */
function computedStyles(pins: HTMLStyleElement, inside = false): Record<string, string> {
  const out: Record<string, string> = {};
  // Read without the pins: the transitions and animations are the app's. A tab's activity glyph has a
  // colour from its screen, set on it, pinned while read.
  const glyphs = Array.from(document.querySelectorAll<HTMLElement>('.tab-activity')).map((el) => [el, el.style.color] as const);
  for (const [el] of glyphs) el.style.color = 'rgb(127, 127, 150)';
  pins.sheet!.disabled = true;
  try {
    const walk = (el: Element, path: string, skip: (child: Element) => boolean) => {
      const cs = getComputedStyle(el);
      out[path] = PROPERTIES.map((p) => cs.getPropertyValue(p)).join('|');
      Array.from(el.children).forEach((child, i) => {
        if (!skip(child)) walk(child, `${path}>${child.tagName.toLowerCase()}${child.id ? `#${child.id}` : ''}:${i}`, skip);
      });
    };
    if (!inside) {
      walk(document.body, 'body', (child) => !!child.parentElement?.classList.contains('xterm'));
    } else {
      // xterm's own layers (its canvases, rows, decorations) are xterm's.
      const xterms = (child: Element) => child instanceof HTMLCanvasElement || /(^|\s)xterm/.test(child.getAttribute('class') ?? '');
      document.querySelectorAll('.xterm-screen').forEach((screen, k) => walk(screen, `screen:${k}`, xterms));
    }
  } finally {
    pins.sheet!.disabled = false;
    for (const [el, color] of glyphs) el.style.color = color;
  }
  return out;
}

/** What differs between two style maps: up to `max` elements, with each property that differs. */
function styleDifferences(was: Record<string, string>, now: Record<string, string>, max = 6): string[] {
  const found: string[] = [];
  for (const path of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (was[path] === now[path]) continue;
    if (was[path] === undefined || now[path] === undefined) {
      found.push(`${path} ${was[path] === undefined ? 'is new' : 'is gone'}`);
    } else {
      const a = was[path].split('|');
      const b = now[path].split('|');
      const props = PROPERTIES.filter((_, i) => a[i] !== b[i]).map((p) => `${p} ${a[PROPERTIES.indexOf(p)]} -> ${b[PROPERTIES.indexOf(p)]}`);
      found.push(`${path}: ${props.join(', ')}`);
    }
    if (found.length >= max) break;
  }
  return found;
}

async function decode(png: Uint8Array): Promise<ImageData> {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0);
  return g.getImageData(0, 0, bitmap.width, bitmap.height);
}

/** Where two pictures differ: none (null), or how many pixels and where, with a picture of it (red where they differ). */
async function pixelDifference(was: Uint8Array, now: Uint8Array): Promise<{ detail: string; picture: Uint8Array | null } | null> {
  const a = await decode(was);
  const b = await decode(now);
  if (a.width !== b.width || a.height !== b.height) {
    return { detail: `the size differs: ${a.width}x${a.height} then, ${b.width}x${b.height} now (device pixel ratio ${window.devicePixelRatio})`, picture: null };
  }
  const out = new ImageData(a.width, a.height);
  let count = 0;
  let x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
  for (let i = 0; i < a.data.length; i += 4) {
    const same = a.data[i] === b.data[i] && a.data[i + 1] === b.data[i + 1] && a.data[i + 2] === b.data[i + 2] && a.data[i + 3] === b.data[i + 3];
    if (same) {
      // The picture as it is, faint.
      const [r = 0, g = 0, bl = 0] = b.data.subarray(i, i + 3);
      out.data[i] = out.data[i + 1] = out.data[i + 2] = (r + g + bl) / 12;
      out.data[i + 3] = 255;
      continue;
    }
    count++;
    const p = i / 4;
    const x = p % a.width;
    const y = Math.floor(p / a.width);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    out.data[i] = 255; out.data[i + 1] = 0; out.data[i + 2] = 0; out.data[i + 3] = 255;
  }
  if (count === 0) return null;
  const canvas = new OffscreenCanvas(a.width, a.height);
  canvas.getContext('2d')!.putImageData(out, 0, 0);
  const picture = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  return { detail: `${count} pixels differ, within (${x0},${y0})-(${x1},${y1}) of ${a.width}x${a.height}`, picture };
}

async function screenshot(): Promise<string> {
  return (await cdp<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data;
}

/** A screenshot once two in a row, 100 ms apart, are the same: what is drawn has settled. */
async function settledScreenshot(): Promise<string> {
  let last = await screenshot();
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    const next = await screenshot();
    if (next === last) return next;
    last = next;
  }
  throw new Error('the window kept changing for 5 s');
}

/**
 * Moves pane 0's shell into `folder` behind a fixed prompt ("C:\>") on a cleared screen, so what the
 * screenshots show does not depend on where the repository is checked out.
 */
async function atFixedPrompt(w: Win, folder: string): Promise<void> {
  await w.run(0, `cd /d "${folder}" & prompt C:\\$G & cls`);
  await w.prompt(0);
}

/** Resolves once none of `terminals` has parsed output for `ms`. */
function quiet(terminals: Terminal[], ms: number): Promise<void> {
  return new Promise((resolve) => {
    let timer = setTimeout(done, ms);
    const subs = terminals.map((t) => t.onWriteParsed(() => {
      clearTimeout(timer);
      timer = setTimeout(done, ms);
    }));
    function done(): void {
      for (const s of subs) s.dispose();
      resolve();
    }
  });
}

const center = (el: Element): Point => {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
};

/** A key as the app's own listeners hear it (untrusted: nothing of the engine's runs). */
function key(target: EventTarget, key: string, altKey = false): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, altKey, bubbles: true, cancelable: true }));
}

/** A right click's context menu event (with Shift, `shift`: a pane's menu). */
function rightClick(target: Element, at: Point, shift = false): void {
  target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 2, shiftKey: shift }));
}

const frames = (n: number) => new Promise<void>((resolve) => {
  const step = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
  step(n);
});

/**
 * Whatever the scene left open when it stopped (a wait that timed out): tab focus mode, the Settings
 * panel, menus, dialogs and the name box, each closed as the user would, so later scenes start clean
 * (resetApp replaces only tabs and windows).
 */
function closeEverything(ctx: Ctx): void {
  ctx.tm.exitTabFocusMode();
  if (document.querySelector('.settings-panel-open')) document.getElementById('titlebar-settings')?.click();
  hidePaneMenu();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  document.getElementById('titlebar-new-dropdown')?.classList.remove('open');
  const escape = (el: Element | null | undefined) => el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  escape(document.querySelector('.preset-name-box input'));
  escape(document.querySelector('.shell-picker'));
  escape(document.querySelector('.pane-config'));
  // The launch window closed as Escape closes it (its title bar buttons back), then anything left.
  escape(document.querySelector('.launch-overlay'));
  for (const overlay of document.querySelectorAll('.launch-overlay, .launch-confirm, .wsm-overlay')) overlay.remove();
}

export async function uiSnapshots(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('uiSnapshots');
  const folder = await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_SNAPSHOTS' });
  if (!folder?.trim()) return c.skip('no snapshot folder (scripts/self-test.ps1 -Snapshots <folder>)');
  /** Missing baselines are written (-UpdateSnapshots), not failed. */
  const taking = (await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_SNAPSHOTS_WRITE' })) === '1';
  const w = ctx.main;
  const pins = document.createElement('style');
  pins.id = 'termpaper-snapshot-pins';
  pins.textContent = PINS;
  document.head.appendChild(pins);
  // The panes' scroll bars shown at rest, whatever the machine's own setting (scroll-bar.ts).
  const hideScrollbar = getSettings().hideScrollbar;
  updateSetting('hideScrollbar', false);
  // The title bar row in Windows 11's dark title bar colour, whatever the machine's theme and accent
  // (chrome.ts), pinned against the platform's changes during the run, and not a colour of the user's:
  // the scratch profile has none.
  // As the active window's (its text not dimmed), though the test window is never focused.
  const chrome = { set: getSettings().windowChromeColor, active: windowActiveNow() };
  pinPlatformChrome(SNAPSHOT_CHROME);
  setWindowActive(true);
  if (chrome.set !== undefined) updateSetting('windowChromeColor', undefined);
  applyChrome(getSettings());

  let shots = 0;
  let written = 0;
  let compared = 0;
  const missing: string[] = [];
  const differing: string[] = [];
  // The system's frame (a run of its own, self-test.ps1 -WindowFrame system) has baselines of its own.
  const prefix = systemFrame() ? 'system-' : '';
  /** Shoots the window as it is now, and compares the picture and the styles with the baseline's. */
  const shot = async (shotName: string) => {
    const name = `${prefix}${shotName}`;
    // The glyphs are computed a quarter second after output: pinned once none is still to come.
    await until(() => glyphsSettled() || null, 'the activity glyphs to settle', 5000, 20);
    for (const glyph of document.querySelectorAll('.tab-activity')) glyph.textContent = PINNED_GLYPH;
    // The panes' change times (the clock's): one time for every shot.
    for (const time of document.querySelectorAll('.pane-header-time')) time.textContent = PINNED_TIME;
    await frames(2);
    const png = fromBase64(await settledScreenshot());
    const styles = new TextEncoder().encode(JSON.stringify(computedStyles(pins), null, 1));
    const inside = new TextEncoder().encode(JSON.stringify(computedStyles(pins, true), null, 1));
    shots++;
    for (const [file, now] of [[`${name}.png`, png], [`${name}.styles.json`, styles], [`${name}.inside.json`, inside]] as const) {
      await snapshotFile('write', 'current', file, now);
      const was = await snapshotFile('read', 'baseline', file);
      if (was === null) {
        if (taking) {
          await snapshotFile('write', 'baseline', file, now);
          written++;
        } else {
          missing.push(file);
        }
        continue;
      }
      compared++;
      const wasBytes = fromBase64(was);
      let problem: string | null = null;
      let picture: Uint8Array | null = null;
      if (file.endsWith('.png')) {
        if (toBase64(wasBytes) !== toBase64(now)) {
          const diff = await pixelDifference(wasBytes, now);
          if (diff) ({ detail: problem, picture } = diff);
        }
      } else {
        const found = styleDifferences(JSON.parse(new TextDecoder().decode(wasBytes)), JSON.parse(new TextDecoder().decode(now)));
        if (found.length) problem = found.join('; ');
      }
      const diffName = file.endsWith('.png') ? file : file.replace(/\.json$/, '.txt');
      if (problem) {
        differing.push(file);
        c.ok(false, `${file}: ${problem}`);
        await snapshotFile('write', 'diff', diffName, picture ?? new TextEncoder().encode(problem));
      } else {
        await snapshotFile('remove', 'diff', diffName);
      }
    }
  };
  const tabBar = document.getElementById('titlebar-tabs')!;
  const neutral = document.getElementById('titlebar-spacer')!;
  /** The mouse over `el`, once the page has it there (a move it missed is made again, from a pixel off). */
  const hover = async (el: Element) => {
    const at = center(el);
    for (let i = 0; i < 5; i++) {
      await w.input.moveTo(i === 0 ? at : { x: at.x + 1, y: at.y }, false);
      if (i > 0) await w.input.moveTo(at, false);
      await frames(1);
      if (el.matches(':hover')) return;
    }
    throw new Error(`the mouse did not get over ${el.tagName.toLowerCase()}.${el.className}`);
  };

  try {
    // Two tabs; the second split in three (a vertical divider and a horizontal one).
    await newTab(ctx);
    const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
    await split(ctx, 0, 'vertical');
    await split(ctx, 1, 'horizontal');
    const leaves = tree.getAllLeaves();
    const all = () => ctx.tm.tabIds().flatMap((id) => ctx.tm.treeOf(id)!.getAllLeaves().map((l) => l.terminal));
    await quiet(all(), 1000);
    await w.focus(0);
    await hover(neutral);
    await shot('main');

    // A bell in the active tab: its icon, held as it rings (the fade is pinned off), then gone.
    const bell = tabBar.querySelector<HTMLElement>('.titlebar-tab.active .tab-bell')!;
    nth(leaves, 0).terminal.write('\x07');
    await until(() => bell.querySelector('svg'), 'the tab bell', 5000, 50);
    await shot('tab-bell');
    bell.dispatchEvent(new Event('animationend'));

    // Hovers: a divider, a tab (its tooltip, and its panes shown on hover), the active tab's close button, the window's close button.
    await hover(document.querySelector('.split-divider.vertical')!);
    await shot('divider-hover');
    // A pane's edge handle, beside the divider, once the mouse has stayed near the edge (edge-split.ts).
    // Its right edge is the scroll bar's inner edge (edgeBox).
    const edge = edgeBox(nth(leaves, 0).container);
    const nearEdge = { x: Math.round(edge.right - 4), y: Math.round(edge.top + (edge.bottom - edge.top) / 2) };
    const edgeHandle = () => document.querySelector('.edge-pull.edge-pull-shown');
    for (let i = 0; !edgeHandle(); i++) {
      // A move the page missed is made again, from a pixel off.
      await w.input.moveTo(i === 0 ? nearEdge : { x: nearEdge.x - 1, y: nearEdge.y }, false);
      if (i > 0) await w.input.moveTo(nearEdge, false);
      await until(edgeHandle, 'the edge handle', 2000, 50).catch((e) => { if (i === 2) throw e; });
    }
    await shot('edge-pull');
    await hover(neutral);
    await until(() => !document.querySelector('.edge-pull'), 'the edge handle to go', 2000, 50);
    const tabs = tabBar.querySelectorAll<HTMLElement>('.titlebar-tab');
    const tooltip = () => document.querySelector<HTMLElement>('.tab-tooltip:not([hidden])');
    // A tab's tooltip, once it shows: the mouse moved onto the tab again if it did not (a move the page missed).
    const hoverForTooltip = async (el: Element) => {
      for (let i = 0; ; i++) {
        await hover(el);
        try {
          return await until(tooltip, 'the tab tooltip', 2000, 50);
        } catch (e) {
          if (i === 2) throw e;
          await hover(neutral);
          await until(() => !tooltip(), 'the tooltip to go', 2000, 50);
        }
      }
    };
    await hoverForTooltip(nth(tabs, 0));
    await shot('tab-hover-tooltip');
    await hover(neutral);
    await until(() => !tooltip(), 'the tooltip to go', 2000, 50);
    await hoverForTooltip(nth(tabs, 1).querySelector('.tab-close')!);
    await shot('tab-close-hover');
    // The system's frame has the system's window buttons, which a page screenshot does not show.
    if (!systemFrame()) {
      await hover(document.getElementById('btn-close')!);
      await until(() => !tooltip(), 'the tooltip to go', 5000, 50);
      await shot('close-button-hover');
      await hover(neutral);
    }

    // Tab focus mode: the tab, the + and [+] buttons, the shell dropdown of each.
    ctx.tm.enterTabFocusMode();
    await shot('tab-focus');
    key(document, 'ArrowRight', true);
    await shot('tab-focus-new-tab');
    key(document, 'Enter');
    await shot('new-tab-dropdown');
    key(document, 'Escape');
    key(document, 'ArrowRight', true);
    key(document, 'Enter');
    await shot('new-window-dropdown');
    key(document, 'ArrowDown');
    await shot('new-window-dropdown-next');
    key(document, 'Escape');
    key(document, 'ArrowLeft', true);
    key(document, 'ArrowLeft', true);
    key(document, 'ArrowDown', true);
    await w.focus(0);

    // The pane's gear hovered. The pane menu (Shift+right click), an item hovered, then its Pane Settings.
    await hover(nth(leaves, 0).header.gear);
    await shot('pane-gear-hover');
    await hover(neutral);
    const at = { x: Math.round(nth(leaves, 0).container.getBoundingClientRect().left + 60), y: Math.round(nth(leaves, 0).container.getBoundingClientRect().top + 80) };
    rightClick(nth(leaves, 0).container, at, true);
    await frames(2);
    await shot('pane-menu');
    const items = document.querySelectorAll<HTMLElement>('.split-context-menu:not(.termpaper-field-menu) .split-menu-item');
    await hover(nth(items, 1));
    await shot('pane-menu-hover');
    await hover(neutral);
    // Near the window's bottom right: kept inside it.
    const corner = nth(leaves, 2).container.getBoundingClientRect();
    rightClick(nth(leaves, 2).container, { x: Math.round(corner.right - 10), y: Math.round(corner.bottom - 10) }, true);
    await frames(2);
    await shot('pane-menu-clamped');
    Array.from(document.querySelectorAll<HTMLElement>('.split-context-menu:not(.termpaper-field-menu) .split-menu-item'))
      .find((item) => item.textContent === 'Pane Settings\u2026')!.click();
    const config = await until(() => document.querySelector<HTMLElement>('.pane-config'), 'the pane settings', 5000, 50);
    await shot('pane-config');
    // Its shell list, and the warning before the shell is switched (cancelled).
    config.querySelector<HTMLElement>('.pane-config-shell')!.click();
    const shellList = await until(() => config.querySelector<HTMLElement>('.shell-picker'), 'the pane\'s shell list', 5000, 50);
    await shot('pane-config-shells');
    key(shellList, 'ArrowDown');
    key(shellList, 'Enter');
    const warning = await until(() => config.querySelector<HTMLElement>('.pane-config-confirm'), 'the warning', 5000, 50);
    await shot('pane-config-confirm');
    key(warning, 'Escape');
    key(config, 'Escape');
    await w.focus(0);

    // The shell picker of a new split, dismissed.
    tree.requestSplit(nth(leaves, 0), 'vertical').catch(warnWith('self-test', 'the split failed:'));
    const picker = await until(() => document.querySelector<HTMLElement>('.shell-picker'), 'the shell picker', 5000, 50);
    await shot('shell-picker');
    key(picker, 'Escape');
    await w.focus(0);

    // The consent bar, and the input strip's progress and error.
    const removeBar = showConsentBar(nth(leaves, 1).container, () => {});
    await shot('consent-bar');
    removeBar();
    const strip = new InputStrip(nth(leaves, 2).container);
    strip.progress(1572864, 8388608);
    await shot('input-progress');
    strip.error(new Error("the pane's process has exited"));
    await shot('input-progress-error');
    strip.hide();

    // The selection cursor (Alt+`), then a rectangle selection (Ctrl+drag), cleared after.
    const cursor = nth(leaves, 0).selectionCursor;
    cursor.enter();
    await shot('selection-cursor');
    cursor.exit();
    cursor.startMouseRect(2, 0);
    cursor.updateMouseRect(12, 2);
    await shot('rect-selection');
    cursor.finishMouseRect();
    cursor.enter();
    cursor.exit();
    await w.focus(0);

    // The launch window (resolved by nobody: removed): nine sets, so a second column, and one with none.
    const launchShells = [
      { name: 'Command Prompt', path: 'C:\\Windows\\System32\\cmd.exe' },
      { name: 'PowerShell', path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' },
      { name: 'Windows PowerShell', path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' },
      { name: 'WSL', path: 'C:\\Windows\\System32\\wsl.exe' },
    ];
    const launch = (sets: string[], lastState: number) => {
      chooseLaunch({
        shells: launchShells, defaultShell: launchShells[1]!, sets, lastState, showAtStart: true, onShowAtStart: () => {}, pickSet: async () => null,
      }).catch(warnWith('self-test', 'the launch window failed:'));
    };
    launch(['casement 3', 'build and test', 'logs', 'vista 1', 'docs', 'release', 'pane 2', 'servers', 'portal 1'], 3);
    await shot('launch');
    key(document.querySelector('.launch-overlay')!, 'Escape');
    launch([], 0);
    await shot('launch-empty');
    key(document.querySelector('.launch-overlay')!, 'Escape');
    await w.focus(0);

    // The window set manager, with sets of its own (nothing is saved): its list, a set's X under the
    // mouse, the question before a deletion, and New.
    const day = 24 * 60 * 60 * 1000;
    const manager = new WindowSetManager({
      list: async () => [
        { name: 'casement 3', lastLoaded: Date.now() - 2 * day, autoUpdate: true, windows: [['build', 'C:\\Users'], ['logs']] },
        { name: 'servers', lastLoaded: Date.now() - 9 * day, autoUpdate: false, windows: [['web'], ['db'], ['cache']] },
        { name: 'docs', lastLoaded: 0, autoUpdate: true, windows: [['docs']] },
      ],
      currentSet: () => 'casement 3',
      windows: async () => [
        { label: 'main', set: null, titles: ['cmd', 'build'] },
        { label: 'w2', set: { name: 'servers', member: 'm1' }, titles: ['web'] },
      ],
      taken: async () => [],
      thisWindow: 'main',
      create: async () => {},
      update: async () => {},
      setAutoUpdate: async () => {},
      remove: async () => {},
      load: async () => {},
    });
    await manager.open();
    await shot('window-sets');
    const second = document.querySelectorAll<HTMLElement>('.wsm-row')[1]!;
    await hover(second);
    await shot('window-sets-hover');
    second.querySelector<HTMLElement>('.wsm-delete')!.click();
    await hover(neutral);
    await shot('window-sets-delete');
    key(document.querySelector('.wsm-dialog')!, 'Escape');
    await until(() => document.querySelector('.wsm-list'), 'the list again', 5000, 50);
    document.querySelector<HTMLElement>('.wsm-actions .wsm-button')!.click();
    const nameField = await until(() => document.querySelector<HTMLInputElement>('.wsm-name-input'), 'New', 5000, 50);
    // Its name is random: a fixed one is shot.
    nameField.value = 'casement 4';
    await shot('window-sets-new');
    manager.close();
    await w.focus(0);

    // The preset name box, its error, and Termpaper's menu for its text field.
    const asked = promptPresetName(240, 160, async () => false);
    const box = document.querySelector<HTMLElement>('.preset-name-box')!;
    const input = box.querySelector('input')!;
    await shot('preset-name');
    input.value = 'not/valid';
    key(input, 'Enter');
    await until(() => box.classList.contains('preset-name-error'), 'the name refused', 5000, 50);
    await shot('preset-name-error');
    rightClick(input, center(input));
    await shot('field-menu');
    key(document, 'Escape');
    key(input, 'Escape');
    await asked;
    await w.focus(0);

    // The Settings panel, section by section, and its buttons hovered.
    document.getElementById('titlebar-settings')!.click();
    const close = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '\u00d7' && b.previousElementSibling?.textContent === 'Settings')!;
    const panel = close.parentElement!.parentElement!;
    // Its settings scroll under its header.
    const body = panel.querySelector<HTMLElement>('.settings-body')!;
    const max = body.scrollHeight - body.clientHeight;
    const step = Math.max(1, Math.floor(body.clientHeight * 0.8));
    for (let top = 0, i = 0; i < 8; top = Math.min(max, top + step), i++) {
      body.scrollTop = top;
      await shot(`settings-${i}`);
      if (top >= max) break;
    }
    // Color override, opened.
    const overrides = [...panel.querySelectorAll<HTMLElement>('.settings-expander')].find((h) => h.textContent === 'Color override')!;
    overrides.click();
    overrides.scrollIntoView({ block: 'start' });
    await shot('settings-color-override');
    overrides.click();
    body.scrollTop = 0;
    await hover(close);
    await shot('settings-close-hover');
    const browse = Array.from(panel.querySelectorAll('button')).find((b) => b.textContent === '...')!;
    browse.scrollIntoView({ block: 'center' });
    await hover(browse);
    await shot('settings-browse-hover');
    await hover(browse.nextElementSibling!);
    await shot('settings-clear-hover');
    await hover(neutral);
    body.scrollTop = 0;
    document.getElementById('titlebar-settings')!.click();

    // The first tab, scrolled back: its mini split.
    ctx.tm.switchTab(nth(ctx.tm.tabIds(), 0));
    await w.prompt(0);
    await w.run(0, 'for /L %i in (1,1,80) do @echo line %i');
    await w.waitForBuffer(0, /^line 80$/m);
    await w.prompt(0);
    const first = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
    await quiet([first.terminal], 1000);
    first.terminal.scrollLines(-30);
    await until(() => first.miniSplit.isOpen, 'the mini split', 5000, 50);
    await quiet([first.terminal], 500);
    await shot('mini-split');
    first.terminal.scrollToBottom();

    // The speaker icon of a page whose audio was blocked: just now, and faded.
    const icons = [new SpeakerIcon(), new SpeakerIcon()];
    nth(icons, 0).place({ left: 400, top: 300, right: 424, bottom: 324 }, 0);
    nth(icons, 1).place({ left: 440, top: 300, right: 464, bottom: 324 }, ICON_FULL_MS);
    await shot('speaker-icon');
    for (const icon of icons) icon.remove();

    // A line feed content item (calc.py), and its buttons shown while the mouse is over it.
    await newTab(ctx);
    const calc = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
    await atFixedPrompt(w, examples());
    await w.run(0, 'python calc.py');
    const item = await until(() => calc.container.querySelector('iframe')?.parentElement ?? null, 'a content item', 20000, 50);
    await until(() => frameEval<boolean>(null, "!!document.querySelector('.calc') || null"), 'the calculator', 10000, 100);
    await quiet([calc.terminal], 1000);
    await shot('content-item');
    await hover(item);
    await shot('content-item-hover');
    await hover(neutral);
    await w.focus(0);
    await w.input.key('Ctrl+C');
    await w.prompt(0);
    // Ended, the item is frozen to a still (spec 2.2).
    await until(() => calc.container.querySelector('.termpaper-still, .termpaper-still-empty'), 'the still', 15000, 50);
    await quiet([calc.terminal], 1000);
    await shot('content-item-still');

    // A canvas page (paint.py) under first focus (RFC 7.4): a press on it is the page's and gives no keyboard;
    // the page is offered the keys, and the pane's faint dotted outline says so.
    await newTab(ctx);
    const paint = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
    await atFixedPrompt(w, `${examples()}\\canvas`);
    await w.run(0, 'python paint.py');
    await w.waitForBuffer(0, /^\.{60}$/m, 20000);
    await until(() => paint.canvas.handler.host.liveRecords().length > 0, 'a live canvas page', 10000, 50);
    const t = paint.terminal;
    const b = t.buffer.active;
    let top = -1;
    for (let i = 0; i < b.length && top < 0; i++) if (/^\.{60}$/.test(b.getLine(i)?.translateToString(true) ?? '')) top = i;
    const cell = cellMetrics(t)!;
    const screen = t.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
    // Once its page has run and registered its handlers (the outline says so): before, a press would give it
    // modal focus, as a page with no handler gets.
    await until(() => t.element!.querySelector('.termpaper-key-page-box'), 'the key page outline', 10000, 20);
    await w.input.click({ x: Math.round(screen.left + 30.5 * cell.width), y: Math.round(screen.top + (top - b.viewportY + 5.5) * cell.height) });
    await until(() => (document.activeElement === t.textarea && t.element!.querySelector('.termpaper-key-page-box')) || null,
      'the press to leave the keyboard with the terminal, and the outline', 3000, 20);
    await hover(neutral);
    await shot('canvas-key-page');
    await w.input.key('Ctrl+C');
  } finally {
    await hover(neutral).catch(() => {});
    pins.remove();
    updateSetting('hideScrollbar', hideScrollbar);
    pinPlatformChrome(null);
    setWindowActive(chrome.active);
    updateSetting('windowChromeColor', chrome.set);
    closeEverything(ctx);
  }
  c.ok(missing.length === 0, `no baseline for ${missing.join(', ')} (take it with scripts/self-test.ps1 -UpdateSnapshots)`);
  // Three files a shot (the picture, the chrome's styles, the terminals'): a complete set compares them all.
  c.note(`${shots} screenshots, ${compared} of ${shots * 3} files compared${written ? `, ${written} baseline files written` : ''}${differing.length ? `; differing: ${differing.join(', ')}` : ''}`);
  return c.result();
}
