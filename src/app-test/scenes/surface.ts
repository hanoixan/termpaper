/**
 * No browser surface (reference/designs/no-browser-surface.md): the web
 * engine's own settings are off in every window; a right click anywhere
 * shows only Termpaper's menus or none (none at a plain one in a pane: the
 * pane's menu is Shift+right click's); the engine's shortcuts do nothing
 * browser-like and still reach a pane's program as terminal keys.
 */
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import { cellMetrics } from '../../cell-metrics';
import { cdp, emulateFocus, evalIn } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, examples, newTab, openWindow, SETTLE, sleep, split } from '../app';
import { frameEvalAll } from '../frames';
import { SIDE } from './windows';
import { promptPresetName } from '../../preset-ui';
import { nth } from '../../bounds';
import { systemFrameOn } from '../../frame';

/** What each engine setting must be (src-tauri/src/engine.rs): all off; devtools only in a debug build. */
async function settingsOff(c: Checks, label: string | null, name: string): Promise<void> {
  const s = await invoke<Record<string, boolean | null>>('selftest_engine', { label });
  const on = Object.entries(s).filter(([k, v]) => v === true && k !== 'AreDevToolsEnabled');
  c.ok(on.length === 0, `${name}: the engine still has ${on.map(([k]) => k).join(', ')}`);
  c.ok(s.AreBrowserAcceleratorKeysEnabled === false && s.AreDefaultContextMenusEnabled === false, `${name}: ${JSON.stringify(s)}`);
}

const visible = (sel: string) => {
  const el = document.querySelector<HTMLElement>(sel);
  return !!el && el.style.display !== 'none' && el.isConnected;
};

/** A win32-input-mode record (`ESC [ Vk ; Sc ; Uc ; Kd ; Cs ; Rc _`), its fields as numbers. */
const WIN32_RECORD = /\x1b\[(\d*);(\d*);(\d*);(\d*);(\d*);(\d*)_/g;

/**
 * Whether `data`, what a pane's program was sent for one key, is that key exactly once: in win32-input-mode
 * one press record of virtual key `vk` and then one release record, both with Ctrl held when `ctrl` and no
 * other modifier (the record's control key state, lock and enhanced-key bits aside), the press carrying the
 * character the legacy bytes `legacy` have when they are one (Ctrl+R's 0x12), and nothing else but modifier
 * keys' records; else the legacy bytes, once, and nothing more. `done`: the key has come whole (its release,
 * or its bytes).
 */
function keyReached(data: string, legacy: string, vk: number, ctrl: boolean): { done: boolean; once: boolean; why: string } {
  const records = [...data.matchAll(WIN32_RECORD)].map((m) => m.slice(1).map((f) => Number(f || 0)));
  if (records.length === 0) {
    const times = data.split(legacy).length - 1;
    return { done: times > 0, once: times === 1 && data === legacy, why: `legacy bytes ${times} times` };
  }
  const rest = data.replace(WIN32_RECORD, '');
  const MODIFIERS = [16, 17, 18, 91, 92];
  const mine = records.filter(([v]) => v === vk);
  const presses = mine.filter((f) => f[3] === 1);
  const releases = mine.filter((f) => f[3] === 0);
  const others = records.filter(([v]) => v !== vk && !MODIFIERS.includes(v!));
  const char = legacy.length === 1 ? legacy.charCodeAt(0) : 0;
  // The control key state: right Alt 0x1, left Alt 0x2, right Ctrl 0x4, left Ctrl 0x8, Shift 0x10.
  const held = (f: number[]) => {
    const cs = f[4]!;
    return ((cs & 0xc) !== 0) === ctrl && (cs & 0x13) === 0;
  };
  const once = presses.length === 1 && releases.length === 1 && mine[0] === presses[0] && presses[0]![5] === 1
    && presses[0]![2] === char && held(presses[0]!) && held(releases[0]!) && others.length === 0 && rest === '';
  const states = mine.map((f) => `${f[3] ? 'down' : 'up'} ${f[4]}`).join(', ');
  return { done: releases.length > 0, once, why: `win32: ${presses.length} press, ${releases.length} release (${states}), others ${others.length}, char ${presses[0]?.[2]}, rest ${JSON.stringify(rest)}` };
}

export async function noBrowserSurface(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('noBrowserSurface');
  const w = ctx.main;
  await settingsOff(c, null, 'the main window');
  const other = await openWindow('surface-2', SIDE);
  await settingsOff(c, 'surface-2', 'a second window');
  void other;

  // Every right click in the app's document: was the engine's menu prevented, and which Termpaper menu shows?
  // In capture, ahead of the pane (which stops its own): whether each was prevented is read once it is done.
  const menus: Event[] = [];
  /** Whether each right click's engine menu was kept off, read once it is done. */
  const prevented = () => menus.map((e) => e.defaultPrevented);
  const record = (e: Event) => menus.push(e);
  window.addEventListener('contextmenu', record, true);
  const rightClick = async (where: string, target: Element | { x: number; y: number }, expect: 'none' | 'pane' | 'field', shift = false) => {
    menus.length = 0;
    await w.input.click(target instanceof Element ? target : target, { button: 'right', modifiers: shift ? 8 : 0 });
    await sleep(SETTLE.menu);
    const pane = visible('.split-context-menu:not(.termpaper-field-menu)');
    const field = visible('.termpaper-field-menu');
    const shown = pane ? 'pane' : field ? 'field' : 'none';
    c.ok(prevented().every(Boolean), `${where}: the engine's menu was not prevented`);
    c.ok(shown === expect, `${where}: showed ${shown}'s menu, not ${expect}`);
    await w.input.key('Escape');
    document.body.click();
  };
  try {
    await newTab(ctx);
    await rightClick('a tab', document.querySelector('.titlebar-tab')!, 'none');
    const bar = document.getElementById('titlebar-tabs')!.getBoundingClientRect();
    await rightClick('the tab bar', { x: bar.right - 4, y: bar.top + bar.height / 2 }, 'none');
    await rightClick('empty chrome', document.getElementById('titlebar-spacer')!, 'none');
    // In Windows' system frame the strip's empty space is a real caption. DevTools' input reaches the page
    // past the system's hit test, so what this checks there is that the page shows no menu of its own; the
    // system's window menu, which a real right click shows there, is a hand check.
    if (systemFrameOn('windows')) c.note("empty chrome is the system's caption here: checked that the page shows no menu of its own; the system's window menu on a real right click is a hand check");
    const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
    // A pane: a plain right click is the terminal's (a program reading the mouse gets it, paneRightClick); with
    // Shift, the pane's menu.
    await rightClick('a pane', leaf.container.querySelector('.xterm-screen')!, 'none');
    await rightClick('a pane, with Shift', leaf.container.querySelector('.xterm-screen')!, 'pane', true);
    // A text field of the app's (the preset name box; the Settings panel has no text field).
    const asked = promptPresetName(200, 200, async () => false);
    const input = document.querySelector<HTMLInputElement>('.preset-name-box input');
    if (c.ok(!!input, 'no text field to right-click')) await rightClick('a text field', input!, 'field');
    await asked;
    // Line feed content (calc) and a canvas page (paint): the page's runtime keeps the engine's menu off.
    await split(ctx, 0, 'vertical');
    await w.run(0, `python ${examples()}\\calc.py`);
    const frame = await until(() => leaf.container.querySelector('iframe'), 'the calculator', 20000, 50);
    await w.run(1, `python ${examples()}\\canvas\\paint.py`);
    const paintLeaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 1);
    await w.waitForBuffer(1, /^\.{60}$/m, 20000);
    await until(() => paintLeaf.canvas.handler.host.liveRecords().length > 0, 'a live canvas page', 10000, 50);
    await frameEvalAll(null, "(window.__menus = [], window.addEventListener('contextmenu', (e) => window.__menus.push(e.defaultPrevented)), true)");
    // Line feed content: a right click on it is the terminal's, as on the rest of the pane (never offered to
    // the page: RFC 7.4), and with Shift the pane's menu.
    await rightClick('line feed content', frame, 'none');
    await rightClick('line feed content, with Shift', frame, 'pane', true);
    // Give the content the keyboard, then right-click inside the page itself. calc has first focus (RFC 7.4): a
    // click gives it no keyboard, so Alt+Up does, the key that moves to a pane's content.
    await w.focus(0);
    await w.input.key('Alt+ArrowUp');
    await until(() => document.activeElement === frame || null, 'the calculator to have the keyboard', 3000, 20);
    await w.input.click(frame, { button: 'right' });
    await w.input.key('Escape');
    // The canvas page: a right click on its picture goes to the page.
    const t = paintLeaf.terminal;
    const b = t.buffer.active;
    let first = 0;
    for (let i = 0; i < b.length; i++) if (/^\.{60}$/.test(b.getLine(i)?.translateToString(true) ?? '')) { first = i; break; }
    const cell = cellMetrics(t)!;
    const screen = t.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
    await w.input.click({ x: screen.left + 30.5 * cell.width, y: screen.top + (first - b.viewportY + 5.5) * cell.height }, { button: 'right' });
    await sleep(SETTLE.pageEvent);
    const heard = (await frameEvalAll<boolean[] | null>(null, 'window.__menus || null')).map((f) => f.value ?? []).flat();
    c.note(`right clicks the pages heard: ${heard.length}, every one prevented ${heard.every(Boolean)}`);
    c.ok(heard.length > 0 && heard.every(Boolean), `a page left the engine's menu on (${JSON.stringify(heard)})`);
    // A program's page asks the engine for permissions (notifications, the location, a clipboard read): each is
    // answered at once, and none granted, so no prompt waits on the user (engine.rs; a sandboxed frame's opaque
    // origin is refused by the engine itself, or by the app).
    const ASK_IN_FRAME = "(window.__perm = [], Notification.requestPermission().then((r) => window.__perm.push('notifications ' + r), () => window.__perm.push('notifications refused')), "
      + "navigator.geolocation.getCurrentPosition(() => window.__perm.push('geolocation granted'), (e) => window.__perm.push('geolocation ' + e.code), { timeout: 3000 }), "
      + "navigator.clipboard.readText().then(() => window.__perm.push('clipboard read'), () => window.__perm.push('clipboard refused')), true)";
    await frameEvalAll(null, ASK_IN_FRAME);
    await sleep(2000);
    const pageAnswers = (await frameEvalAll<string[] | null>(null, 'window.__perm || null')).map((f) => f.value).filter((v): v is string[] => !!v);
    c.note(`permissions the pages asked for: ${JSON.stringify(pageAnswers)}`);
    c.ok(pageAnswers.length > 0 && pageAnswers.every((a) => a.length === 3 && a.every((r) => !/granted| read$/.test(r))),
      `a page's permission request waited or was granted: ${JSON.stringify(pageAnswers)}`);
    for (const p of [0, 1]) { await w.focus(p); await w.input.key('Ctrl+C'); }
  } finally {
    window.removeEventListener('contextmenu', record, true);
  }

  // Keys: the engine's shortcuts reach a pane's program as terminal keys, and do nothing browser-like.
  await newTab(ctx);
  const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
  await w.run(0, 'python -c "import time; print(\'KEYS-SINK\', flush=True); time.sleep(120)"');
  await w.waitForBuffer(0, /^KEYS-SINK$/m, 15000);
  const mark = await evalIn<number>('main', '(window.__loadMark = window.__loadMark || Math.random())');
  const zoom = () => evalIn<number>('main', 'window.devicePixelRatio * (window.visualViewport ? window.visualViewport.scale : 1)');
  const zoom0 = await zoom();
  // Each key with its legacy bytes and its virtual key: a Windows pane is in win32-input-mode (ConPTY asks for
  // it at the session's start), where a key goes as a record of its press and one of its release.
  const expected: [string, string, number][] = [
    ['F5', '\x1b[15~', 116], ['Ctrl+R', '\x12', 82], ['Ctrl+F', '\x06', 70], ['F3', '\x1bOR', 114], ['Ctrl+P', '\x10', 80],
    ['Ctrl+S', '\x13', 83], ['Ctrl+U', '\x15', 85], ['F12', '\x1b[24~', 123], ['F7', '\x1b[18~', 118], ['Ctrl+N', '\x0e', 78],
    ['Ctrl+T', '\x14', 84], ['Ctrl+J', '\n', 74], ['Ctrl+H', '\x08', 72], ['Ctrl+D', '\x04', 68],
  ];
  const others = ['Ctrl+Shift+R', 'Ctrl+Shift+I', 'Ctrl+Shift+J', 'Ctrl+Shift+C', 'Ctrl+=', 'Ctrl+-', 'Ctrl+0', 'Alt+ArrowLeft', 'Alt+ArrowRight'];
  const sent: string[] = [];
  const sub = leaf.terminal.onData((d) => sent.push(d));
  const missing: string[] = [];
  const got: string[] = [];
  try {
    await w.focus(0);
    for (const [chord, data, vk] of expected) {
      sent.length = 0;
      await w.input.key(chord);
      // Its release's record, or its legacy bytes; then a settle, for anything sent twice.
      const ctrl = chord.startsWith('Ctrl+');
      await until(() => keyReached(sent.join(''), data, vk, ctrl).done || null, chord, 1000, 10).catch(() => null);
      await sleep(SETTLE.key);
      const reached = keyReached(sent.join(''), data, vk, ctrl);
      if (!reached.once) missing.push(`${chord} sent ${JSON.stringify(sent)} (${reached.why})`);
    }
    for (const chord of others) {
      sent.length = 0;
      await w.input.key(chord);
      await sleep(SETTLE.key);
      got.push(`${chord} ${sent.length ? JSON.stringify(sent.join('')) : 'nothing (Termpaper\'s or none)'}`);
    }
  } finally {
    sub.dispose();
  }
  c.ok(missing.length === 0, `keys that did not reach the program as terminal keys: ${missing.join('; ')}`);
  c.note(`other keys in the pane: ${got.join('; ')}`);
  // The same keys in the chrome (nothing focused in a pane), and Ctrl+wheel over the tab bar.
  (document.activeElement as HTMLElement | null)?.blur();
  for (const chord of ['F5', 'Ctrl+R', 'Ctrl+=', 'Ctrl+-', 'Ctrl+0', 'Ctrl+F', 'Ctrl+P']) await w.input.key(chord);
  const bar = document.getElementById('titlebar-tabs')!.getBoundingClientRect();
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: bar.left + 20, y: bar.top + 10, deltaX: 0, deltaY: -240, modifiers: 2 });
  await sleep(SETTLE.nothingHappens);
  c.ok((await evalIn<number>('main', 'window.__loadMark')) === mark, 'a key reloaded the window');
  c.ok(Math.abs((await zoom()) - zoom0) < 1e-6, `the window zoomed (${zoom0} → ${await zoom()})`);
  // A document's clipboard read through the engine's API, in a focused page (what the pane menu's Paste once
  // did): the engine asks for a clipboard-read permission, which the app refuses (engine.rs), so no prompt
  // shows. The menus read the clipboard through Termpaper itself (clipboard.ts). The OS clipboard is not read.
  await emulateFocus(null);
  const read = await Promise.race([
    // eslint-disable-next-line no-restricted-syntax -- the engine's own read, to see it refused
    navigator.clipboard.readText().then(() => 'read', (e: unknown) => `refused (${String(e)})`),
    sleep(5000).then(() => 'no answer in 5 s (a prompt waiting?)'),
  ]);
  const engine = await invoke<{ refusedPermissions?: { kind: string; window: string }[] }>('selftest_engine', { label: null });
  const refused = engine.refusedPermissions ?? [];
  c.ok(read.startsWith('refused'), `the engine's clipboard read: ${read}`);
  c.ok(refused.some((r) => r.kind === 'clipboard-read'), `the engine asked no clipboard-read permission: ${JSON.stringify(refused)}`);
  c.note(`the engine's clipboard read: ${read}; permissions refused: ${JSON.stringify(refused)}`);
  await w.focus(0);
  await w.input.key('Ctrl+C');
  return c.result();
}
