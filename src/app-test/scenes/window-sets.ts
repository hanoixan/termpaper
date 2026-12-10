/**
 * The launch window and window sets (launch-popup.ts, window-sets.ts, window-set-manager.ts), in the run's
 * own profile: the launch window's buttons, a set made, updated and auto-updated from the manager, a set
 * loaded twice with no window twice (and a window closed since coming back), a set deleted and its
 * windows freed, and Restore Last State with each pane's history and last command (typed, not run).
 * The launch window shows in a window a scene opens with `?launch` (window/session.ts): a plain start's, which the
 * suite's own main window does not show.
 */
import { invoke } from '../../invoke';
import { emit, emitTo } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import type { SceneResult } from '../../harness/runner';
import { emulateFocus, evalIn } from '../../harness/input';
import { until } from '../../harness/wait';
import { newWindowOptions } from '../../window-options';
import { openWindows } from '../../window-sets';
import { Checks, closeWindow, Ctx, openWindow, sleep, SETTLE, SIDE, Win, windowLabels } from '../app';

const CMD = 'C:\\Windows\\System32\\cmd.exe';

/** A set name of the scene's own. */
const setName = (what: string) => `scene ${what} ${Math.random().toString(36).slice(2, 8)}`;

interface SetFileWindow {
  member: string;
  layout: { tabs: { root: { id: string; lastCommand?: string } }[] };
  scrollback?: Record<string, string>;
}

/** A set's file as saved, or null. */
async function setFile(name: string): Promise<{ autoUpdate: boolean; windows: SetFileWindow[] } | null> {
  const raw = await invoke<string | null>('read_config', { path: `window-sets/${name}.json` });
  return raw ? JSON.parse(raw) : null;
}

/** Deletes a set, as the manager does: its windows are freed. */
async function dropSet(name: string): Promise<void> {
  await invoke('window_set_delete', { name }).catch(() => {});
  await emit('window-set-changed', { name, deleted: true });
}

/** The windows in set `name` open now, by label. */
async function membersOf(name: string): Promise<Map<string, string>> {
  return new Map((await openWindows()).filter((w) => w.set?.name === name).map((w) => [w.label, w.set!.member]));
}

const overlayIn = (label: string) => evalIn<boolean>(label, "!!document.querySelector('.launch-overlay')");

/**
 * A window opened as a plain start's first window is, with the launch window in it (unfocused, as every
 * window of the run). Its probe comes once a choice is made: until then it is read with evalIn alone.
 */
async function launchWindow(label: string): Promise<Win> {
  new WebviewWindow(label, newWindowOptions({ url: 'index.html?launch', title: 'Termpaper', decorations: false, ...SIDE }));
  await until(() => overlayIn(label).catch(() => false), `the launch window in ${label}`, 20000, 50);
  // The page counts as focused, as every window of the run does once its probe is in.
  await emulateFocus(label);
  return new Win(label);
}

/** Waits for a launch window's choice to have been made: its probe is in. */
const probeIn = (label: string) => until(() => evalIn<boolean>(label, '!!window.__termpaperTest').catch(() => false), `window ${label}'s probe`, 20000, 100);

/** Opens the window set manager in the main window, by a click on its title bar button. */
async function openManager(ctx: Ctx): Promise<void> {
  if (!document.querySelector('.wsm-dialog')) await ctx.main.input.click('#titlebar-window-sets');
  await until(() => document.querySelector('.wsm-list'), 'the window set manager', 5000, 50);
}

function closeManager(): void {
  document.querySelector('.wsm-dialog')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  document.querySelector('.wsm-overlay')?.remove();
}

/** A pane layout of cmd.exe, with its last command. */
const cmdPane = (id: string, lastCommand?: string) =>
  ({ type: 'pane', id, shell: CMD, startCwd: null, cwd: null, command: null, ...(lastCommand ? { lastCommand } : {}) });

/** The launch window's buttons: the shells by name, the Default shell's with the keyboard; a shell's, and Escape, open a tab in it. */
export async function launchButtons(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('launchButtons');
  const label = 'launch-buttons';
  const w = await launchWindow(label);
  const shells = await evalIn<string[]>(label, "[...document.querySelectorAll('.launch-shells button')].map((b) => b.textContent)");
  const sorted = [...shells].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  c.ok(shells.length > 0 && JSON.stringify(shells) === JSON.stringify(sorted), `the shells are not by name: ${JSON.stringify(shells)}`);
  // Restore Last State has the keyboard when there is a last state (the run's own windows are one), else the Default shell's button.
  const keyboard = "(() => { const last = document.querySelector('.launch-last'); const a = document.activeElement; return last.disabled ? a.classList.contains('launch-default') : a === last; })()";
  c.ok(await evalIn<boolean>(label, keyboard), 'the keyboard is not on Restore Last State (or, with no last state, the Default shell\'s button)');
  const parts = await evalIn<string[]>(label, "[...document.querySelectorAll('.launch-label, .launch-load, .launch-last, .launch-show')].map((e) => e.textContent)");
  c.ok(JSON.stringify(parts) === JSON.stringify(['New Window', 'Window Sets', 'Load...', 'Restore Last State', 'Show this window at start']), `the launch window has ${JSON.stringify(parts)}`);
  c.ok(await evalIn<boolean>(label, "document.querySelector('.launch-show input').checked"), 'Show this window at start is not checked');
  await w.input.click('.launch-shells button[title$="cmd.exe" i]');
  await c.step('cmd.exe\'s button opens a tab in it', async () => {
    await until(async () => !(await overlayIn(label)), 'the launch window to go', 5000, 50);
    await probeIn(label);
    await w.prompt(0, 20000);
  });
  c.ok((await w.tabs()).length === 1 && (await w.panes()).length === 1, 'not one tab of one pane');
  await closeWindow(label);

  const esc = 'launch-escape';
  const e = await launchWindow(esc);
  await e.input.key('Escape');
  await c.step('Escape opens a tab in the Default shell', async () => {
    await until(async () => !(await overlayIn(esc)), 'the launch window to go', 5000, 50);
    await probeIn(esc);
    await until(async () => (await e.panes()).length === 1, 'a tab', 10000, 50);
  });
  await closeWindow(esc);
  return c.result();
}

export async function noLaunchElsewhere(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('noLaunchElsewhere');
  // handle_new_instance's: a label of its own, index.html with no query.
  const label = `termpaper-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const w = await openWindow(label, SIDE);
  c.ok(!(await overlayIn(label)), 'a second launch\'s window shows the launch window');
  c.ok((await w.panes()).length === 1, 'a second launch\'s window has no pane');
  await closeWindow(label);
  return c.result();
}

/** New makes a set of the windows checked; Auto-update writes each change; off, only Update does. */
export async function windowSetUpdate(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowSetUpdate');
  const side = await openWindow('set-side', SIDE);
  const name = setName('update');
  try {
    // Enter once the shell has echoed the line: the last command is what the screen shows.
    await ctx.main.focus(0);
    await ctx.main.input.text('echo SET-HISTORY');
    await ctx.main.waitForBuffer(0, />echo SET-HISTORY$/m);
    await ctx.main.input.key('Enter');
    await ctx.main.waitForBuffer(0, /^SET-HISTORY$/m);
    await openManager(ctx);
    await ctx.main.input.click('.wsm-actions .wsm-button');
    const field = await until(() => document.querySelector<HTMLInputElement>('.wsm-name-input'), 'New', 5000, 50);
    c.ok(/^[a-z]+ \d+$/.test(field.value), `the default name is ${field.value}`);
    const listed = document.querySelectorAll('.wsm-windows input').length;
    c.ok(listed === 2, `New lists ${listed} windows`);
    field.value = name;
    await ctx.main.input.click([...document.querySelectorAll<HTMLButtonElement>('.wsm-buttons button')].find((b) => b.textContent === 'Create')!);
    const made = await c.step('Create writes both windows to the set', () => until(async () => {
      const f = await setFile(name);
      return f && f.windows.length === 2 ? f : null;
    }, 'the set with two windows', 10000, 100));
    const members = await membersOf(name);
    c.ok(members.size === 2, `${members.size} windows know they are in the set`);
    // The manager's list shows the new set with both windows, without being opened again.
    await c.step('the list shows the new set with its two windows', () => until(
      () => /^2 windows/.test(document.querySelector(`.wsm-row[data-set="${name}"] .wsm-meta`)?.textContent ?? ''),
      'two windows in the list', 2000, 50,
    ));
    const mainEntry = made?.windows.find((w) => w.member === members.get('main'));
    c.ok(!!mainEntry && Object.values(mainEntry.scrollback ?? {}).some((h) => h.includes('SET-HISTORY')), 'the set has not the main window\'s history');
    // cmd.exe has no history hook: no last command (lastCommandFromHistory has PowerShell's).
    c.ok(mainEntry?.layout.tabs[0]?.root.lastCommand === undefined, `cmd.exe's last command is ${mainEntry?.layout.tabs[0]?.root.lastCommand}`);
    const sideTabs = async () => (await setFile(name))?.windows.find((w) => w.member === members.get('set-side'))?.layout.tabs.length ?? 0;

    // Auto-update (on for a new set): a tab opened is written within a save or two.
    c.ok(document.querySelector<HTMLInputElement>('.wsm-auto input')?.checked === true, 'Auto-update is off for a new set');
    await evalIn('set-side', `window.__termpaperTest.tm.createTab(${JSON.stringify(CMD)}, 'cmd')`);
    await c.step('with Auto-update, a new tab is written to the set', () => until(async () => (await sideTabs()) === 2, 'two tabs in the set', 10000, 200));

    // Off: a change is not written, until Update.
    await ctx.main.input.click('.wsm-auto input');
    await c.step('Auto-update off is saved', () => until(async () => (await setFile(name))?.autoUpdate === false, 'autoUpdate false', 5000, 100));
    await evalIn('set-side', `window.__termpaperTest.tm.createTab(${JSON.stringify(CMD)}, 'cmd')`);
    await side.prompt(0, 15000).catch(() => {});
    // Two saves' time, and more: nothing is written meanwhile.
    await sleep(5000);
    c.ok((await sideTabs()) === 2, `with Auto-update off, the set has ${await sideTabs()} tabs of the window`);
    await ctx.main.input.click([...document.querySelectorAll<HTMLButtonElement>('.wsm-actions button')].find((b) => b.textContent === 'Update')!);
    await c.step('Update writes it', () => until(async () => (await sideTabs()) === 3, 'three tabs in the set', 10000, 200));
  } finally {
    closeManager();
    await dropSet(name);
  }
  return c.result();
}

/** A set loaded twice opens its windows once; a window of it closed since comes back at the next load. */
export async function windowSetLoad(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowSetLoad');
  const name = setName('load');
  const setWindow = (member: string, pane: string, x: number, history: string, lastCommand: string) => ({
    member,
    layout: { version: 1, id: member, bounds: { x, y: SIDE.y, width: 600, height: 400, maximized: false }, activeTab: 0, tabs: [{ shellName: 'cmd', focusedPane: pane, root: cmdPane(pane, lastCommand) }] },
    scrollback: { [pane]: `${history}\r\n` },
  });
  await invoke('write_config', {
    path: `window-sets/${name}.json`,
    data: JSON.stringify({ version: 1, name, autoUpdate: false, lastLoaded: 1, windows: [setWindow('m1', 'pa', SIDE.x - 300, 'FROM-SET-ONE', 'echo typed-not-run'), setWindow('m2', 'pb', SIDE.x, 'FROM-SET-TWO', 'ver')] }),
  });
  const load = async () => {
    await openManager(ctx);
    const row = `.wsm-row[data-set="${name}"]`;
    await until(() => document.querySelector(row), 'the set in the manager', 5000, 50);
    await ctx.main.input.click(row, { count: 2 });
  };
  try {
    await load();
    const first = await c.step('loading opens its two windows', () => until(async () => {
      const m = await membersOf(name);
      return m.size === 2 ? m : null;
    }, 'two windows of the set', 20000, 200));
    if (!first) return c.result();
    const one = [...first].find(([, member]) => member === 'm1')![0];
    // In the app's register before its page is up: its page, then.
    for (const label of first.keys()) await probeIn(label);
    const w = new Win(one);
    await c.step('its history comes back above the new prompt', () => w.waitForBuffer(0, /FROM-SET-ONE[\s\S]*restored/, 15000));
    await c.step('and its last command is typed at the prompt, not run', async () => {
      await w.waitForBuffer(0, /[A-Za-z]:\\[^\n]*>echo typed-not-run\s*$/, 15000);
      await sleep(SETTLE.nothingHappens);
      c.ok(!/^typed-not-run$/m.test(await w.text(0)), 'the last command ran');
    });

    const before = await windowLabels();
    await load();
    await sleep(3000);
    c.ok((await windowLabels()).length === before.length && (await membersOf(name)).size === 2, 'a second load opened a window again');

    await closeWindow(one);
    await load();
    await c.step('a window of it closed since comes back', () => until(async () => [...(await membersOf(name)).values()].sort().join() === 'm1,m2', 'm1 again', 20000, 200));
    const back = [...(await membersOf(name))].find(([, m]) => m === 'm1')?.[0];
    if (back) await c.step('with its history', async () => {
      await probeIn(back);
      await new Win(back).waitForBuffer(0, /FROM-SET-ONE/, 15000);
    });
  } finally {
    closeManager();
    await dropSet(name);
  }
  return c.result();
}

/** A set deleted from the manager (its X, then Yes): its file goes, and its windows open now are free. */
export async function windowSetDelete(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowSetDelete');
  await openWindow('set-delete', SIDE);
  const name = setName('delete');
  try {
    await invoke('window_set_create', { name });
    await emitTo('set-delete', 'window-set-join', { name, members: { 'set-delete': 'd1' } });
    await c.step('the window joins the set', () => until(async () => (await membersOf(name)).size === 1 && (await setFile(name))?.windows.length === 1, 'the window in the set', 10000, 100));
    await openManager(ctx);
    const row = `.wsm-row[data-set="${name}"]`;
    await until(() => document.querySelector(row), 'the set in the manager', 5000, 50);
    await ctx.main.input.click(`${row} .wsm-delete`);
    const yes = await until(() => document.querySelector<HTMLButtonElement>('.wsm-danger'), 'the question', 5000, 50);
    c.ok(/Delete window set/.test(document.querySelector('.wsm-text')?.textContent ?? ''), 'no question before the deletion');
    await ctx.main.input.click(yes);
    await c.step('its file goes', () => until(async () => (await setFile(name)) === null, 'no file', 5000, 100));
    await c.step('and its window is a free one', () => until(async () => (await membersOf(name)).size === 0, 'no window in the set', 5000, 100));
    c.ok((await windowLabels()).includes('set-delete'), 'the set\'s window closed');
  } finally {
    closeManager();
    await dropSet(name);
  }
  return c.result();
}

/** Restore Last State: the last run's windows, each pane's history above its prompt and its last command typed, not run. */
export async function restoreLastState(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('restoreLastState');
  // A run after this one's, as the last run: the scene's windows alone are its last state.
  const runId = (await invoke<number>('run_id')) + 1000;
  const saved = (id: string, pane: string, activeAt: number, x: number, lastCommand: string, history: string) => Promise.all([
    invoke('write_config', {
      path: `session/${id}.json`,
      data: JSON.stringify({ version: 1, id, runId, savedAt: activeAt, bounds: { x, y: SIDE.y, width: 600, height: 400, maximized: false }, activeTab: 0, tabs: [{ shellName: 'cmd', focusedPane: pane, root: cmdPane(pane, lastCommand) }] }),
    }),
    invoke('write_config', { path: `session/${id}.scrollback.json`, data: JSON.stringify({ [pane]: `${history}\r\n` }) }),
  ]);
  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
  await saved(a, crypto.randomUUID(), Date.now(), SIDE.x - 300, 'echo LAST-A', 'HISTORY-A');
  await saved(b, crypto.randomUUID(), Date.now() - 1000, SIDE.x, 'dir /b', 'HISTORY-B');
  const before = await windowLabels();
  const label = 'launch-last';
  const w = await launchWindow(label);
  c.ok(!(await evalIn<boolean>(label, "document.querySelector('.launch-last').disabled")), 'Restore Last State is grayed out');
  await w.input.click('.launch-last');
  await probeIn(label);
  await c.step('the most recently active window comes back here, its history above the prompt', () => w.waitForBuffer(0, /HISTORY-A[\s\S]*restored/, 20000));
  await c.step('with its last command typed, not run', async () => {
    await w.waitForBuffer(0, /[A-Za-z]:\\[^\n]*>echo LAST-A\s*$/, 15000);
    await sleep(SETTLE.nothingHappens);
    c.ok(!/^LAST-A$/m.test(await w.text(0)), 'the last command ran');
  });
  const other = await c.step('the other opens as a window of its own', () => until(async () => (await windowLabels()).find((l) => !before.includes(l) && l !== label) ?? null, 'a second window', 15000, 100));
  if (other) {
    await until(() => evalIn<boolean>(other, '!!window.__termpaperTest').catch(() => false), 'its page', 15000, 100);
    await c.step('with its history and its last command', () => new Win(other).waitForBuffer(0, /HISTORY-B[\s\S]*>dir \/b\s*$/, 20000));
  }
  return c.result();
}

/** A set loaded twice at once, its windows still opening the second time: each opens once. */
export async function windowSetLoadAtOnce(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowSetLoadAtOnce');
  const name = setName('at-once');
  const setWindow = (member: string, pane: string, x: number) => ({
    member,
    layout: { version: 1, id: member, bounds: { x, y: SIDE.y, width: 600, height: 400, maximized: false }, activeTab: 0, tabs: [{ shellName: 'cmd', focusedPane: pane, root: cmdPane(pane) }] },
  });
  await invoke('write_config', {
    path: `window-sets/${name}.json`,
    data: JSON.stringify({ version: 1, name, autoUpdate: false, lastLoaded: 1, windows: [setWindow('m1', 'pa', SIDE.x - 300), setWindow('m2', 'pb', SIDE.x)] }),
  });
  const before = await windowLabels();
  try {
    for (let i = 0; i < 2; i++) {
      await openManager(ctx);
      const row = `.wsm-row[data-set="${name}"]`;
      await until(() => document.querySelector(row), 'the set in the manager', 5000, 50);
      // No wait between the two: the first load's windows are still opening.
      await ctx.main.input.click(row, { count: 2 });
    }
    await c.step('its two windows open', () => until(async () => (await windowLabels()).filter((l) => !before.includes(l)).length >= 2, 'two windows', 20000, 100));
    // The time a second copy would take to open, and more.
    await sleep(5000);
    const made = (await windowLabels()).filter((l) => !before.includes(l));
    c.ok(made.length === 2, `${made.length} windows opened for a set of two`);
  } finally {
    closeManager();
    await dropSet(name);
  }
  return c.result();
}

/**
 * A PowerShell pane's last command, as its prompt hook reports it from its history: a command, then
 * none for a line typed with a leading space, nor for what Read-Host and python's REPL read.
 */
export async function lastCommandFromHistory(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('lastCommandFromHistory');
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  await ctx.tm.createTab(ps, 'powershell');
  const w = ctx.main;
  const leaf = () => ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves()[0]!;
  const atPrompt = () => w.waitForBuffer(0, /PS [A-Za-z]:\\[^\n]*>\s*$/, 20000);
  const last = (want: string) => until(() => leaf().lastCommand.command === want, `the last command ${want}`, 10000, 50);
  await c.step('PowerShell starts', atPrompt);
  await w.run(0, 'echo tp-one');
  await c.step('a command is its last command', () => last('echo tp-one'));
  await w.run(0, ' echo tp-hidden');
  await w.waitForBuffer(0, /^tp-hidden$/m);
  await atPrompt();
  c.ok(leaf().lastCommand.command === 'echo tp-one', `a line with a leading space became ${leaf().lastCommand.command}`);
  await w.run(0, 'Read-Host tp-ask');
  await c.step('Read-Host asks', () => w.waitForBuffer(0, /tp-ask: $/m));
  await w.run(0, 'tp-answer');
  await c.step('what it read is not the last command', () => last('Read-Host tp-ask'));
  await w.run(0, 'python -q');
  if (await c.step('python starts', () => w.waitForBuffer(0, />>> $/m, 20000))) {
    await w.run(0, 'print(6*7)');
    await w.waitForBuffer(0, /^42$/m);
    await w.run(0, 'exit()');
    await c.step("python's REPL lines are not the last command", () => last('python -q'));
  }
  return c.result();
}
