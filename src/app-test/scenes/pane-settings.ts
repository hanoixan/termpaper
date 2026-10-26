/**
 * paneSettings: a pane's settings, opened from its menu with trusted input,
 * with real shells.
 *
 * - There is no pane bar height in it (Settings has it, for every pane).
 * - A shell chosen there, after its warning, replaces the running one at once:
 *   in the pane's starting folder, entered before its initial command runs, its
 *   history cleared. Cancelled, nothing changes.
 * - The pane's own shell chosen restarts it, its history kept, the initial
 *   command run again.
 * - WSL's bash, where installed, starts in the starting folder too.
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, SETTLE, sleep, writeFile } from '../app';
import { nth } from '../../bounds';
import type { ViewLeaf } from '../../split-view';
import { listShells } from '../../shell-picker';

const WSL_BASH = 'c:\\windows\\system32\\bash.exe';
const POWERSHELL = 'powershell.exe';

export async function paneSettings(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('paneSettings');
  const w = ctx.main;
  const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
  const pane = () => nth(tree.getAllLeaves(), 0);
  const config = () => document.querySelector<HTMLElement>('.pane-config');
  const shells = await listShells();
  const folder = (await writeFile('pane-settings.txt', 'pane settings')).replace(/\\[^\\]*$/, '');

  /** Opens the pane's settings from its menu (a trusted right click, then a click on the item). */
  const openSettings = async (): Promise<HTMLElement> => {
    const r = pane().container.getBoundingClientRect();
    await w.input.click({ x: r.left + 60, y: r.top + 60 }, { button: 'right' });
    const item = await until(() => [...document.querySelectorAll<HTMLElement>('.split-context-menu .split-menu-item')]
      .find((el) => el.textContent === 'Pane Settings\u2026') ?? null, 'the pane menu\'s Pane Settings', 3000, 20);
    await w.input.click(item);
    return until(() => config(), 'the pane settings', 3000, 20);
  };

  /** Chooses the shell at `path` in the open pane settings' shell list; the warning that comes up. */
  const choose = async (path: string): Promise<HTMLElement> => {
    const panel = config()!;
    await w.input.click(panel.querySelector<HTMLElement>('.pane-config-shell')!);
    const list = await until(() => panel.querySelector<HTMLElement>('.shell-picker'), 'the shell list', 3000, 20);
    const name = shells.find((s) => s.path.toLowerCase() === path.toLowerCase())?.name;
    const item = [...list.querySelectorAll<HTMLElement>('.dropdown-item')].find((el) => el.textContent === name);
    if (!item) throw new Error(`${path} is not in the shell list`);
    await w.input.click(item);
    return until(() => panel.querySelector<HTMLElement>('.pane-config-confirm'), 'the warning', 3000, 20);
  };

  const press = async (box: HTMLElement, text: string) => {
    const button = [...box.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === text);
    if (!button) throw new Error(`no ${text} button`);
    await w.input.click(button);
  };

  /** Waits for a new pane in place of `old`, at its prompt in the starting folder; it. */
  const replaced = async (old: ViewLeaf, what: string): Promise<ViewLeaf> => {
    const made = await until(() => (pane() !== old ? pane() : null), `${what}: the new shell`, 15000, 50);
    await until(() => made.cwd?.toLowerCase() === folder.toLowerCase() || null, `${what}: the new shell to report ${folder}`, 20000, 50);
    return made;
  };

  try {
    await w.prompt(0);
    await w.run(0, 'echo OLDHISTORY');
    await w.waitForBuffer(0, /^OLDHISTORY$/m);
    await w.prompt(0);

    await c.step('no pane bar height; the starting folder and initial command set', async () => {
      const panel = await openSettings();
      c.ok(!/Pane bar height/.test(panel.textContent ?? ''), 'Pane settings still offer the pane bar height');
      const [start, command] = [...panel.querySelectorAll<HTMLInputElement>('input[type="text"]')];
      for (const [field, value] of [[start!, folder], [command!, 'echo TPSTART']] as const) {
        await w.input.click(field);
        await w.input.text(value);
      }
      // A click elsewhere in the panel commits the field.
      await w.input.click(panel.querySelector<HTMLElement>('.pane-config-title')!);
      c.ok(pane().startCwd === folder && pane().initialCommand === 'echo TPSTART', `the pane starts in ${pane().startCwd} with ${pane().initialCommand}`);
    });

    await c.step('a switch cancelled changes nothing', async () => {
      const old = pane();
      await press(await choose(POWERSHELL), 'Cancel');
      await sleep(SETTLE.nothingHappens);
      c.ok(pane() === old && old.shellPath !== POWERSHELL, 'the shell changed after Cancel');
      c.ok(!!config(), 'Pane settings closed at Cancel');
    });

    await c.step('PowerShell chosen: it replaces cmd at once, in the starting folder, history cleared, command run there', async () => {
      const old = pane();
      const warning = await choose(POWERSHELL);
      c.ok(/running programs/i.test(warning.textContent ?? '') && /history is cleared/i.test(warning.textContent ?? ''), `the warning says: ${warning.textContent}`);
      // The starting folder and initial command set go to the new shell: named, with what to do.
      const carried = warning.querySelector('.pane-config-confirm-carried')?.textContent ?? '';
      c.ok(carried.includes(`starting folder (${folder}) and initial command (echo TPSTART)`) && /clear them first/.test(carried), `the warning of what the new shell is given says: ${carried}`);
      await press(warning, 'Switch');
      const made = await replaced(old, 'PowerShell');
      c.ok(made.shellPath === POWERSHELL && made.paneId === old.paneId, `the pane runs ${made.shellPath} as ${made.paneId}`);
      const quoted = folder.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
      // The command typed at a prompt in the starting folder: entered before it runs.
      await w.waitForBuffer(0, new RegExp(`^PS ${quoted}> ?echo TPSTART$`, 'im'), 20000, 'the initial command at a prompt in the starting folder');
      await w.waitForBuffer(0, /^TPSTART$/m, 10000);
      c.ok(!/OLDHISTORY/.test(await w.text(0)), 'the old history is still there');
      c.ok(!config(), 'Pane settings stayed open');
      await until(() => document.activeElement === made.terminal.textarea || null, 'the new shell with the keyboard', 3000, 50);
    });

    await c.step('its own shell chosen: restarted, history kept, the command run again', async () => {
      await w.prompt(0);
      const old = pane();
      await openSettings();
      const warning = await choose(POWERSHELL);
      c.ok(/Restart/.test(warning.textContent ?? '') && /history is kept/i.test(warning.textContent ?? ''), `the warning says: ${warning.textContent}`);
      await press(warning, 'Restart');
      await replaced(old, 'the restart');
      await until(async () => ((await w.text(0)).match(/^TPSTART$/gm)?.length ?? 0) >= 2 || null, 'the command run again under the kept history', 20000, 50);
      c.ok(/restored/.test(await w.text(0)), 'the kept history is not marked');
    });

    const wsl = shells.find((s) => s.path.toLowerCase() === WSL_BASH);
    if (!wsl) {
      c.note('no WSL bash here: its starting folder is not checked');
    } else {
      await c.step('WSL bash chosen: it starts in the starting folder', async () => {
        await w.prompt(0);
        const old = pane();
        await openSettings();
        await press(await choose(wsl.path), 'Switch');
        await replaced(old, 'WSL bash');
        await w.waitForBuffer(0, /^TPSTART$/m, 20000);
      });

      await c.step('WSL bash with a Linux starting folder (/etc) starts there, before its command', async () => {
        const old = pane();
        const panel = await openSettings();
        const [start, command] = [...panel.querySelectorAll<HTMLInputElement>('input[type="text"]')];
        for (const [field, value] of [[start!, '/etc'], [command!, 'echo "TPAT=$PWD"']] as const) {
          await w.input.click(field);
          await w.input.key('Ctrl+A');
          await w.input.text(value);
        }
        await w.input.click(panel.querySelector<HTMLElement>('.pane-config-title')!);
        c.ok(pane().startCwd === '/etc', `the pane's starting folder is ${pane().startCwd}`);
        await press(await choose(wsl.path), 'Restart');
        await until(() => (pane() !== old ? pane() : null), 'the restarted WSL bash', 15000, 50);
        await w.waitForBuffer(0, /^TPAT=\/etc$/m, 20000, 'the initial command run in /etc');
      });
    }
  } finally {
    if (config()) document.querySelector<HTMLElement>('.pane-config')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
  return c.result();
}
