/**
 * A plain right click in a pane is the terminal's; Shift+right click opens the pane menu, at the pointer; the
 * pane's gear opens its Pane Settings. With trusted input.
 *
 * paneRightClick:
 * - A program reading the mouse (button reports, SGR: harness/checks/assets/mouse_reader.py, as Claude
 *   Code turns them on) reads exactly one press and one release of the right button, and no menu shows.
 * - Shift+right click there opens the pane menu at the pointer, and the program reads nothing of it.
 * - Shift pressed between the press and the release changes nothing: the program reads both, no menu.
 * - At a shell prompt a right click sends nothing, selects nothing and shows no menu.
 * - In none of these does the engine's menu show (no browser surface).
 * - The menu key, and Shift+F10, open the pane menu centered in the pane, and send the program nothing (under
 *   win32-input-mode, which ConPTY asks for); Alt+Shift+M is the program's.
 *
 * paneGear:
 * - Each pane's bar has the gear at its right end, after the change time.
 * - It opens the pane's settings (Pane Settings), slid in along its pane's right side under its bar, and no menu.
 * - Every item of the pane menu works from a Shift+right click: Copy, Paste and Select All (through a clipboard of the scene's own, never the
 *   system's), New H Split and New V Split (the shell list; Escape makes nothing, Enter a pane), Remove
 *   Pane, Mute Window Audio, Pane Settings, Save Tab as Template and Save Window as Preset (their name box).
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { cdp } from '../../harness/input';
import { Checks, Ctx, examples, SETTLE, sleep, split } from '../app';
import { nth } from '../../bounds';
import { useClipboardForChecks } from '../../clipboard';
import { getWindowAudio } from '../../audio/window-audio';
import type { ViewLeaf } from '../../split-view';
import { slidIn } from '../../pane-config';

/** Each mouse report the reader prints: press or release, its button. */
const READ = /^mouse (press|release) (\d+) at \d+,\d+(?: \w+)*$/gm;
/** A right button's press and release as xterm sends them (SGR). */
const SGR_RIGHT = /\x1b\[<2;\d+;\d+([Mm])/g;

const paneMenu = () => {
  const menu = document.querySelector<HTMLElement>('.split-context-menu:not(.termpaper-field-menu)');
  return menu && menu.style.display !== 'none' ? menu : null;
};
const paneMenuShown = () => !!paneMenu();

/** Whether `menu` is centered in `pane` (within a pixel), or kept inside the window where it would not fit. */
function centered(menu: DOMRect, pane: DOMRect): boolean {
  const axis = (start: number, size: number, paneStart: number, paneSize: number, view: number) =>
    Math.abs(start + size / 2 - (paneStart + paneSize / 2)) <= 1 || start <= 4.5 || start + size >= view - 4.5;
  return axis(menu.left, menu.width, pane.left, pane.width, window.innerWidth) && axis(menu.top, menu.height, pane.top, pane.height, window.innerHeight);
}

export async function paneRightClick(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('paneRightClick');
  const w = ctx.main;
  const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
  const screen = () => leaf.container.querySelector('.xterm-screen')!.getBoundingClientRect();
  const middle = () => {
    const r = screen();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  };
  const sent: string[] = [];
  const listening = leaf.terminal.onData((d) => sent.push(d));
  // In capture, ahead of the pane (which stops its own): whether each was prevented is read once it is done.
  const menus: Event[] = [];
  /** Whether each right click's engine menu was kept off, read once it is done. */
  const prevented = () => menus.map((e) => e.defaultPrevented);
  const record = (e: Event) => menus.push(e);
  window.addEventListener('contextmenu', record, true);
  /** The program's reports read after the first `from` it printed. */
  const reads = async (from: number) => [...(await w.text(0)).matchAll(READ)].map((m) => `${m[1]} ${m[2]}`).slice(from);
  const rightReports = () => [...sent.join('').matchAll(SGR_RIGHT)].map((m) => (m[1] === 'M' ? 'press' : 'release'));
  try {
    await w.prompt(0);
    await c.step('a program reading the mouse reads one press and one release of a right click, and no menu shows', async () => {
      await w.run(0, `python "${examples()}\\..\\harness\\checks\\assets\\mouse_reader.py"`);
      await w.waitForBuffer(0, /^mouse-reader ready$/m, 20000);
      const from = (await reads(0)).length;
      sent.length = 0;
      menus.length = 0;
      await w.input.click(middle(), { button: 'right' });
      await until(async () => (await reads(from)).includes('release 2') || null, 'the program to read the right button\'s release', 5000, 20)
        .catch(async (e: unknown) => {
          const tail = (await w.text(0)).trim().split('\n').slice(-6).join(' | ');
          throw new Error(`${e instanceof Error ? e.message : String(e)}; xterm sent ${JSON.stringify(sent)}; the program printed ${JSON.stringify(tail)}`);
        });
      // Nothing more is to come: a settle, then what came is counted.
      await sleep(SETTLE.menu);
      const read = await reads(from);
      const xterm = rightReports();
      c.note(`the program read ${JSON.stringify(read)}; xterm sent ${JSON.stringify(xterm)}; the pane menu ${paneMenuShown() ? 'showed' : 'did not show'}`);
      c.ok(read.length === 2 && read[0] === 'press 2' && read[1] === 'release 2', `the program read ${JSON.stringify(read)}, not one press and one release of button 2`);
      c.ok(xterm.length === 2 && xterm[0] === 'press' && xterm[1] === 'release', `xterm sent ${JSON.stringify(xterm)}`);
      c.ok(!paneMenuShown(), 'the pane menu showed at a right click over a program reading the mouse');
      c.ok(menus.length === 1 && prevented().every(Boolean), `the engine's menu was not kept off (${JSON.stringify(prevented())})`);
    });
    await c.step('Shift+right click over it opens the pane menu at the pointer, and reports nothing', async () => {
      const from = (await reads(0)).length;
      sent.length = 0;
      await w.input.click(middle(), { button: 'right', modifiers: 8 });
      await sleep(SETTLE.menu);
      c.ok((await reads(from)).length === 0 && rightReports().length === 0, `a Shift+right click was reported (${JSON.stringify(sent)})`);
      const menu = paneMenu();
      if (c.ok(!!menu, 'no pane menu at a Shift+right click')) {
        const r = menu!.getBoundingClientRect();
        c.ok(Math.abs(r.left - middle().x) <= 1 && Math.abs(r.top - middle().y) <= 1, `the menu at ${r.left},${r.top}, not at the pointer ${JSON.stringify(middle())}`);
      }
      await w.input.key('Escape');
      await until(() => !paneMenuShown() || null, 'the menu to close at Escape', 3000, 20);
    });
    await c.step("Shift pressed between the press and the release: the click stays the program's, and no menu", async () => {
      const from = (await reads(0)).length;
      const p = middle();
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'right', buttons: 2, clickCount: 1, modifiers: 0 });
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'right', buttons: 0, clickCount: 1, modifiers: 8 });
      await until(async () => (await reads(from)).includes('release 2') || null, 'the program to read the release', 5000, 20);
      await sleep(SETTLE.menu);
      const read = await reads(from);
      c.ok(read.length === 2 && read[0] === 'press 2' && read[1] === 'release 2', `the program read ${JSON.stringify(read)}`);
      c.ok(!paneMenuShown(), 'the pane menu showed at a right click whose release had Shift');
    });
    await c.step('the program read two presses and two releases in all', async () => {
      await w.input.key('q');
      await w.waitForBuffer(0, /^mouse-reader done: right presses 2, right releases 2, other reports 0$/m, 10000);
    });
    await w.input.key('Ctrl+C');
    await w.prompt(0);
    await c.step('at a shell prompt a right click sends nothing and shows no menu', async () => {
      sent.length = 0;
      menus.length = 0;
      leaf.terminal.clearSelection();
      const before = await w.text(0);
      await w.input.click(middle(), { button: 'right' });
      await sleep(SETTLE.menu);
      c.ok(sent.length === 0, `a right click at the prompt sent ${JSON.stringify(sent)}`);
      c.ok(!paneMenuShown(), 'the pane menu showed at a right click at the prompt');
      c.ok(!leaf.terminal.hasSelection(), 'a right click at the prompt selected text');
      c.ok((await w.text(0)) === before, 'a right click at the prompt changed the pane');
      c.ok(menus.length === 1 && prevented().every(Boolean), `the engine's menu was not kept off (${JSON.stringify(prevented())})`);
    });
    await c.step('the menu key opens the pane menu, centered in the pane, and sends nothing', async () => {
      sent.length = 0;
      await w.focus(0);
      await w.input.key('ContextMenu');
      const menu = await until(() => paneMenu(), 'the pane menu at the menu key', 3000, 20);
      c.ok(centered(menu.getBoundingClientRect(), leaf.container.getBoundingClientRect()), 'the menu key\'s menu is not centered in the pane');
      c.ok(sent.length === 0, `the menu key sent ${JSON.stringify(sent)}`);
      // Its keys are the menu's: a letter typed reaches no program.
      await w.input.key('x');
      c.ok(sent.length === 0, `a key typed with the menu open was sent: ${JSON.stringify(sent)}`);
      await w.input.key('Escape');
      await until(() => !paneMenuShown() || null, 'the menu to close at Escape', 3000, 20);
      await sleep(SETTLE.menu);
      c.ok(sent.length === 0, `the menu key's release or its menu event sent ${JSON.stringify(sent)}`);
    });
    await c.step('Shift+F10 opens it too, and sends nothing (win32-input-mode is on: ConPTY asks for it)', async () => {
      sent.length = 0;
      await w.focus(0);
      await w.input.key('Shift+F10');
      const menu = await until(() => paneMenu(), 'the pane menu at Shift+F10', 3000, 20);
      c.ok(centered(menu.getBoundingClientRect(), leaf.container.getBoundingClientRect()), 'Shift+F10\'s menu is not centered in the pane');
      await w.input.key('Escape');
      await until(() => !paneMenuShown() || null, 'the menu to close at Escape', 3000, 20);
      await sleep(SETTLE.menu);
      // Shift's own press and release go out before F10 is known (win32-input-mode sends modifier keys): F10
      // itself must not, as a record (its virtual key, 121) or as its legacy bytes.
      const f10 = sent.filter((d) => d.startsWith('\x1b[121;') || d.includes('\x1b[21;'));
      c.ok(f10.length === 0, `Shift+F10 sent F10: ${JSON.stringify(sent)}`);
    });
    await c.step('Alt+Shift+M is the program\'s: no menu', async () => {
      sent.length = 0;
      await w.focus(0);
      await w.input.key('Alt+Shift+M');
      await sleep(SETTLE.menu);
      c.ok(!paneMenuShown(), 'Alt+Shift+M opened the pane menu');
      c.ok(sent.length > 0, 'Alt+Shift+M did not reach the program');
      await w.input.key('Escape');
    });
  } finally {
    listening.dispose();
    window.removeEventListener('contextmenu', record, true);
    document.body.click();
  }
  return c.result();
}

/** The scene's own clipboard in place of the system's: what was copied, and what a paste reads. */
function ownClipboard(pasted: string): { copied: string[]; restore: () => void } {
  const copied: string[] = [];
  useClipboardForChecks({ read: async () => pasted, write: async (t: string) => { copied.push(t); } });
  return { copied, restore: () => useClipboardForChecks(null) };
}

export async function paneGear(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('paneGear');
  const w = ctx.main;
  const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
  const pane = (i: number) => nth(tree.getAllLeaves(), i);
  /** Opens `leaf`'s menu (a trusted Shift+right click in it), and chooses `label` there (a click). */
  const choose = async (leaf: ViewLeaf, label: string) => {
    if (!paneMenu()) {
      const r = leaf.container.querySelector('.xterm-screen')!.getBoundingClientRect();
      await w.input.click({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 3) }, { button: 'right', modifiers: 8 });
    }
    const menu = await until(() => paneMenu(), 'the pane menu', 3000, 20);
    // Mute Window Audio is ticked when the window is muted.
    const item = [...menu.querySelectorAll<HTMLElement>('.split-menu-item')].find((i) => (i.textContent ?? '').replace(/^[\s✓]+/, '') === label);
    if (!item) throw new Error(`the pane menu has no ${label}`);
    await w.input.click(item);
    await until(() => !paneMenuShown() || null, `the menu to close at ${label}`, 3000, 20);
  };
  const escape = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const clipboard = ownClipboard('echo PANEGEARPASTE');
  try {
    await w.prompt(0);
    await split(ctx, 0, 'vertical');
    await c.step('each pane\'s gear is at its bar\'s right end, after the change time', async () => {
      for (const i of [0, 1]) {
        const { header } = pane(i);
        const g = header.gear.getBoundingClientRect();
        const bar = header.el.getBoundingClientRect();
        const time = header.time.getBoundingClientRect();
        c.ok(g.width > 0 && g.top >= bar.top - 0.5 && g.bottom <= bar.bottom + 0.5, `pane ${i}'s gear ${JSON.stringify(g)} is not inside its bar ${JSON.stringify(bar)}`);
        c.ok(bar.right - g.right <= 4 && g.left >= time.right, `pane ${i}'s gear (${g.left}-${g.right}) is not between the time (ends ${time.right}) and the bar's end (${bar.right})`);
      }
    });
    await c.step('the gear opens the pane\'s settings slid in at its pane\'s right, and no menu', async () => {
      // Its press leaves the keyboard where it was (the settings take it as they open, at the release's click).
      await w.focus(0);
      const had = document.activeElement;
      const g = pane(1).header.gear.getBoundingClientRect();
      const at = { x: Math.round(g.left + g.width / 2), y: Math.round(g.top + g.height / 2) };
      await w.input.moveTo(at, false);
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });
      c.ok(document.activeElement === had, 'the gear\'s press took the keyboard');
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 });
      const config = await until(() => pane(1).container.querySelector<HTMLElement>('.pane-config'), 'the pane settings from the gear', 3000, 20);
      const placed = () => slidIn(config.getBoundingClientRect(), pane(1).container.getBoundingClientRect(), pane(1).header.el.getBoundingClientRect().bottom);
      // Once it has slid in (0.2 s).
      await until(() => placed() || null, 'the pane settings to slide in', 2000, 20).catch(() => {});
      c.ok(placed(), `the pane settings ${JSON.stringify(config.getBoundingClientRect())} are not slid in at the right of the pane ${JSON.stringify(pane(1).container.getBoundingClientRect())}, under its bar`);
      c.ok(!paneMenuShown(), 'the gear showed the pane menu');
      escape(config);
      await until(() => !document.querySelector('.pane-config') || null, 'the pane settings to close', 3000, 20);
    });
    await c.step('Select All, Copy and Paste', async () => {
      await choose(pane(0), 'Select All');
      c.ok(pane(0).terminal.hasSelection(), 'Select All selected nothing');
      await choose(pane(0), 'Copy');
      await until(() => clipboard.copied.join('').length > 0 || null, 'Copy to copy the selection', 3000, 20);
      await choose(pane(0), 'Paste');
      await w.waitForBuffer(0, /PANEGEARPASTE\s*$/, 5000);
      await w.focus(0);
      await w.input.key('Enter');
      await w.waitForBuffer(0, /^PANEGEARPASTE$/m, 10000);
      await w.prompt(0);
    });
    await c.step('New H Split asks which shell (Escape makes nothing); New V Split makes a pane; Remove Pane removes it', async () => {
      await choose(pane(0), 'New H Split');
      const picker = await until(() => document.querySelector<HTMLElement>('.shell-picker'), 'the shell list', 3000, 20);
      escape(picker);
      await until(() => !document.querySelector('.shell-picker') || null, 'the shell list to close', 3000, 20);
      c.ok(tree.getAllLeaves().length === 2, `Escape at New H Split's shell list made a pane (${tree.getAllLeaves().length})`);
      await choose(pane(0), 'New V Split');
      const picker2 = await until(() => document.querySelector<HTMLElement>('.shell-picker'), 'the shell list', 3000, 20);
      picker2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await until(() => tree.getAllLeaves().length === 3 || null, 'New V Split\'s pane', 10000, 50);
      await w.prompt(1);
      await choose(pane(1), 'Remove Pane');
      await until(() => tree.getAllLeaves().length === 2 || null, 'Remove Pane to remove the pane', 5000, 50);
    });
    await c.step('Mute Window Audio switches the window\'s sound, and back', async () => {
      const audio = getWindowAudio();
      const before = audio.state.muted;
      await choose(pane(0), 'Mute Window Audio');
      await until(() => audio.state.muted !== before || null, 'the window\'s mute to switch', 5000, 50);
      await choose(pane(0), 'Mute Window Audio');
      await until(() => audio.state.muted === before || null, 'the window\'s mute to switch back', 5000, 50);
    });
    await c.step('Pane Settings, Save Tab as Template and Save Window as Preset open their boxes', async () => {
      await choose(pane(0), 'Pane Settings…');
      const config = await until(() => document.querySelector<HTMLElement>('.pane-config'), 'the pane settings', 3000, 20);
      escape(config);
      await until(() => !document.querySelector('.pane-config') || null, 'the pane settings to close', 3000, 20);
      for (const label of ['Save Tab as Template…', 'Save Window as Preset…']) {
        await choose(pane(0), label);
        const input = await until(() => document.querySelector<HTMLInputElement>('.preset-name-box input'), `${label}'s name box`, 3000, 20);
        escape(input);
        await until(() => !document.querySelector('.preset-name-box') || null, `${label}'s name box to close`, 3000, 20);
      }
    });
  } finally {
    clipboard.restore();
    document.body.click();
  }
  return c.result();
}
