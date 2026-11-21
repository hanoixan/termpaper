/**
 * paneRightClick: a right click in a pane is the terminal's, with trusted input.
 *
 * - A program reading the mouse (button reports, SGR: harness/checks/assets/mouse_reader.py, as Claude
 *   Code turns them on) reads exactly one press and one release of the right button, and no menu shows.
 * - Shift+right click there is xterm's own: no report, no menu.
 * - At a shell prompt a right click sends nothing and shows no menu.
 * - In none of these does the engine's menu show (no browser surface).
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, examples, SETTLE, sleep } from '../app';
import { nth } from '../../bounds';

/** Each mouse report the reader prints: press or release, its button. */
const READ = /^mouse (press|release) (\d+) at \d+,\d+$/gm;
/** A right button's press and release as xterm sends them (SGR). */
const SGR_RIGHT = /\x1b\[<2;\d+;\d+([Mm])/g;

const paneMenuShown = () => {
  const menu = document.querySelector<HTMLElement>('.split-context-menu:not(.termpaper-field-menu)');
  return !!menu && menu.style.display !== 'none';
};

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
  const prevented: boolean[] = [];
  const record = (e: Event) => prevented.push(e.defaultPrevented);
  window.addEventListener('contextmenu', record);
  /** The program's reports read since `from` (an offset in the pane's text). */
  const reads = async (from: number) => [...(await w.text(0)).slice(from).matchAll(READ)].map((m) => `${m[1]} ${m[2]}`);
  try {
    await w.prompt(0);
    await c.step('a program reading the mouse reads one press and one release of a right click, and no menu shows', async () => {
      await w.run(0, `python "${examples()}\\..\\harness\\checks\\assets\\mouse_reader.py"`);
      await w.waitForBuffer(0, /^mouse-reader ready$/m, 20000);
      const from = (await w.text(0)).length;
      sent.length = 0;
      prevented.length = 0;
      await w.input.click(middle(), { button: 'right' });
      await until(async () => (await reads(from)).includes('release 2') || null, 'the program to read the right button\'s release', 5000, 20)
        .catch(async (e: unknown) => {
          const tail = (await w.text(0)).slice(from).trim().split('\n').slice(-6).join(' | ');
          throw new Error(`${e instanceof Error ? e.message : String(e)}; xterm sent ${JSON.stringify(sent)}; the program printed ${JSON.stringify(tail)}`);
        });
      // Nothing more is to come: a settle, then what came is counted.
      await sleep(SETTLE.menu);
      const read = await reads(from);
      const xterm = [...sent.join('').matchAll(SGR_RIGHT)].map((m) => (m[1] === 'M' ? 'press' : 'release'));
      c.note(`the program read ${JSON.stringify(read)}; xterm sent ${JSON.stringify(xterm)}; the pane menu ${paneMenuShown() ? 'showed' : 'did not show'}`);
      c.ok(read.length === 2 && read[0] === 'press 2' && read[1] === 'release 2', `the program read ${JSON.stringify(read)}, not one press and one release of button 2`);
      c.ok(xterm.length === 2 && xterm[0] === 'press' && xterm[1] === 'release', `xterm sent ${JSON.stringify(xterm)}`);
      c.ok(!paneMenuShown(), 'the pane menu showed at a right click over a program reading the mouse');
      c.ok(prevented.length === 1 && prevented.every(Boolean), `the engine's menu was not kept off (${JSON.stringify(prevented)})`);
    });
    await c.step('Shift+right click over it is xterm\'s own: no report, no menu', async () => {
      const from = (await w.text(0)).length;
      sent.length = 0;
      await w.input.click(middle(), { button: 'right', modifiers: 8 });
      await sleep(SETTLE.menu);
      c.ok((await reads(from)).length === 0 && !SGR_RIGHT.test(sent.join('')), `a Shift+right click was reported (${JSON.stringify(sent)})`);
      SGR_RIGHT.lastIndex = 0;
      c.ok(!paneMenuShown(), 'the pane menu showed at a Shift+right click');
    });
    await w.input.key('q');
    await w.waitForBuffer(0, /^mouse-reader done$/m, 10000);
    await w.prompt(0);
    await c.step('at a shell prompt a right click sends nothing and shows no menu', async () => {
      sent.length = 0;
      prevented.length = 0;
      leaf.terminal.clearSelection();
      const before = await w.text(0);
      await w.input.click(middle(), { button: 'right' });
      await sleep(SETTLE.menu);
      c.ok(sent.length === 0, `a right click at the prompt sent ${JSON.stringify(sent)}`);
      c.ok(!paneMenuShown(), 'the pane menu showed at a right click at the prompt');
      c.ok(!leaf.terminal.hasSelection(), 'a right click at the prompt selected text');
      c.ok((await w.text(0)) === before, 'a right click at the prompt changed the pane');
      c.ok(prevented.length === 1 && prevented.every(Boolean), `the engine's menu was not kept off (${JSON.stringify(prevented)})`);
    });
    await c.step('the menu key', async () => {
      sent.length = 0;
      await w.focus(0);
      await w.input.key('ContextMenu');
      await sleep(SETTLE.menu);
      c.note(`the menu key: the pane menu ${paneMenuShown() ? 'showed' : 'did not show'}, sent ${JSON.stringify(sent)}`);
    });
  } finally {
    listening.dispose();
    window.removeEventListener('contextmenu', record);
    document.body.click();
  }
  return c.result();
}
