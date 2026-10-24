/**
 * edgeSplit: a pane split by pulling from its edge (src/edge-split.ts), with
 * trusted mouse input.
 *
 * - A program reading the mouse (SGR mouse mode) gets a click at the pane's
 *   edge, before the handle shows and after (a press on the handle that does
 *   not move is handed on); with Shift held no handle shows.
 * - The handle shows after half a second near the right edge, measured from
 *   the scrollbar's inner edge, not before, and goes when the mouse moves off.
 * - The scrollbar never gets a handle, and dragging its thumb scrolls.
 * - A pull cancelled by Esc makes nothing, and the Esc does not reach the shell.
 * - A pull up from the bottom edge makes a horizontal split, the new pane below,
 *   about as tall as the pull, its shell (the same cmd.exe) in the pane's folder.
 * - A pull from the new pane's right edge splits it across, in the nested split.
 */
import type { SceneResult } from '../../harness/runner';
import { cdp, emulateFocus } from '../../harness/input';
import type { Point } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, sleep, writeFile } from '../app';
import type { SplitNode, ViewLeaf } from '../../split-view';
import { DWELL_MS, edgeBox } from '../../edge-split';
import { nth } from '../../bounds';

/** How far up the first pull goes, and across the second, in px. */
const PULL_PX = 200;
const ACROSS_PX = 150;
/** How far a new pane's size may be from its pull's: the divider, rounding, and the pane bar's border. */
const PULL_SLACK_PX = 12;
/** How late the handle may show after the dwell, under a loaded run. */
const DWELL_LATE_MS = 400;

/** A program that turns on the mouse reports (X10 presses, SGR coordinates) until Ctrl+C. */
const MOUSE_PROGRAM = `import sys, time
sys.stdout.write('\\x1b[?1000h\\x1b[?1006h')
print('tracking', flush=True)
try:
    time.sleep(120)
except KeyboardInterrupt:
    pass
finally:
    sys.stdout.write('\\x1b[?1000l\\x1b[?1006l')
    sys.stdout.flush()
`;

const SGR_PRESS = /\x1b\[<0;\d+;\d+M/;
const SGR_RELEASE = /\x1b\[<0;\d+;\d+m/;

export async function edgeSplit(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('edgeSplit');
  const w = ctx.main;
  const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
  const leaf = nth(tree.getAllLeaves(), 0);
  const handleOf = (pane: ViewLeaf, edge: string) => pane.container.querySelector<HTMLElement>(`.edge-pull.${edge}.edge-pull-shown`);
  const handle = (edge: string) => handleOf(leaf, edge);
  const anyHandle = () => leaf.container.querySelector('.edge-pull');
  const r = leaf.container.getBoundingClientRect();
  const middle: Point = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  await emulateFocus(null);

  await c.step('a program reading the mouse gets clicks at the edge, before the handle shows and after', async () => {
    const program = await writeFile('edge-split-mouse.py', MOUSE_PROGRAM);
    await w.run(0, `python "${program}"`);
    await w.waitForBuffer(0, /^tracking$/m, 20000);
    const sent: string[] = [];
    const listening = leaf.terminal.onData((d) => sent.push(d));
    try {
      // On the left edge, inside the terminal (its padding is the terminal's: a click there is column 1).
      const left: Point = { x: Math.round(r.left + 3), y: middle.y };
      const reported = async (what: string) => {
        await until(() => SGR_PRESS.test(sent.join('')) && SGR_RELEASE.test(sent.join('')), what, 3000, 20);
        sent.length = 0;
      };
      await w.input.click(left);
      await reported('the click before the handle reported to the program');
      await w.input.moveTo(middle, false);
      await w.input.moveTo(left, false);
      await until(() => handle('left'), 'the left edge handle over a program reading the mouse', 3000, 20);
      await w.input.click(left);
      await reported('the click on the handle handed on to the program');
      c.ok(!anyHandle(), 'the handle stayed after a click on it');
      // Shift held (the terminal's own, to select under a program reading the mouse): no handle.
      await w.input.moveTo(middle, false);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: left.x, y: left.y, button: 'none', buttons: 0, modifiers: 8 });
      await sleep(DWELL_MS + 200);
      c.ok(!anyHandle(), 'a handle showed with Shift held');
      await w.input.moveTo(middle, false);
    } finally {
      listening.dispose();
      await w.input.key('Ctrl+C');
      await w.prompt(0);
    }
  });

  // The pane in a folder of its own (the profile's files folder), as its shell reports it, on a clean screen.
  const folder = (await writeFile('edge-split.txt', 'edge split')).replace(/\\[^\\]*$/, '');
  await w.input.key('Escape');
  await w.run(0, `cd /d "${folder}" & cls`);
  await until(() => leaf.cwd?.toLowerCase() === folder.toLowerCase() || null, `the pane to report ${folder}`, 10000, 50);
  await w.prompt(0);

  await c.step('the right edge handle shows after the dwell, inside the scrollbar, and goes when the mouse moves off', async () => {
    const zone = edgeBox(leaf.container);
    c.ok(zone.right < r.right, `the right edge is not inside a scrollbar (${zone.right} of ${r.right})`);
    await w.input.moveTo(middle, false);
    const t0 = performance.now();
    await w.input.moveTo({ x: Math.round(zone.right - 4), y: middle.y }, false);
    await until(() => handle('right'), 'the right edge handle', DWELL_MS + 2000, 10);
    const took = performance.now() - t0;
    c.ok(took >= DWELL_MS && took <= DWELL_MS + DWELL_LATE_MS, `the handle showed ${Math.round(took)} ms after the mouse came near the edge`);
    await w.input.moveTo(middle, false);
    await until(() => !anyHandle(), 'the handle to go', 2000, 20);
  });

  await c.step('the scrollbar gets no handle, and its thumb drags', async () => {
    await w.run(0, 'for /L %i in (1,1,200) do @echo line %i');
    await w.waitForBuffer(0, /^line 200$/m);
    await w.prompt(0);
    const viewport = leaf.container.querySelector<HTMLElement>('.xterm-viewport')!;
    const v = viewport.getBoundingClientRect();
    const bar = viewport.offsetWidth - viewport.clientWidth - 2 * viewport.clientLeft;
    const thumb: Point = {
      x: Math.round(v.right - viewport.clientLeft - bar / 2),
      y: Math.round(v.top + ((viewport.scrollTop + viewport.clientHeight / 2) / viewport.scrollHeight) * viewport.clientHeight),
    };
    await w.input.moveTo(middle, false);
    await w.input.moveTo(thumb, false);
    await sleep(DWELL_MS + 200);
    c.ok(!anyHandle(), 'a handle showed over the scrollbar');
    const b = leaf.terminal.buffer.active;
    c.ok(b.viewportY === b.baseY, 'the pane was not at the bottom before the drag');
    await w.input.press(thumb);
    for (let i = 1; i <= 5; i++) await w.input.moveTo({ x: thumb.x, y: thumb.y - 20 * i });
    await w.input.release({ x: thumb.x, y: thumb.y - 100 });
    await until(() => leaf.terminal.buffer.active.viewportY < leaf.terminal.buffer.active.baseY || null, 'the pane to scroll back', 3000, 20);
    c.ok(tree.getAllLeaves().length === 1, `${tree.getAllLeaves().length} panes after the scrollbar drag`);
    leaf.terminal.scrollToBottom();
    await w.run(0, 'cls');
    await w.prompt(0);
  });

  await c.step('Esc during a pull from the left edge cancels it, and the shell does not get it', async () => {
    await w.focus(0);
    await w.input.text('echo kept');
    const left = { x: Math.round(r.left + 3), y: middle.y };
    await w.input.moveTo(middle, false);
    await w.input.moveTo(left, false);
    await until(() => handle('left'), 'the left edge handle', 3000, 20);
    await w.input.press(left);
    await w.input.moveTo({ x: left.x + 10, y: left.y });
    await w.input.moveTo({ x: left.x + 150, y: left.y });
    c.ok(!!leaf.container.querySelector('.edge-pull-preview'), 'no preview of the new pane during the pull');
    await w.input.key('Escape');
    c.ok(!leaf.container.querySelector('.edge-pull-preview'), 'the preview stayed after Esc');
    await w.input.release({ x: left.x + 150, y: left.y });
    await w.input.moveTo(middle, false);
    c.ok(tree.getAllLeaves().length === 1, `${tree.getAllLeaves().length} panes after a cancelled pull`);
    // cmd.exe clears its line at Esc: the command typed before is still there if Esc never reached it.
    await w.input.key('Enter');
    await w.waitForBuffer(0, /^kept$/m, 5000, 'the typed command run after Esc (Esc reached the shell)');
    await w.prompt(0);
  });

  /** Pulls from `pane`'s `edge` handle at `from` to `to`, and waits for the new pane. */
  const pull = async (pane: ViewLeaf, edge: string, from: Point, to: Point): Promise<ViewLeaf> => {
    const count = tree.getAllLeaves().length;
    await w.input.moveTo(middle, false);
    await w.input.moveTo(from, false);
    await until(() => handleOf(pane, edge), `the ${edge} edge handle`, 3000, 20);
    await w.input.press(from);
    for (let i = 1; i <= 8; i++) {
      await w.input.moveTo({ x: Math.round(from.x + ((to.x - from.x) * i) / 8), y: Math.round(from.y + ((to.y - from.y) * i) / 8) });
    }
    await w.input.release(to);
    await until(() => tree.getAllLeaves().length === count + 1 || null, 'the new pane', 10000, 50);
    const made = tree.getAllLeaves().find((l) => l !== pane && l.parent === pane.parent)!;
    return made;
  };

  let below: ViewLeaf | null = null;
  await c.step('a pull up from the bottom edge splits the pane, the new pane below, in the pane\'s folder', async () => {
    const from = { x: middle.x, y: Math.round(r.bottom - 3) };
    const to = { x: from.x, y: from.y - PULL_PX };
    const made = await pull(leaf, 'bottom', from, to);
    below = made;
    const split = tree.root as SplitNode;
    c.ok(split.kind === 'split' && split.direction === 'horizontal', `the split is ${split.kind === 'split' ? split.direction : 'not a split'}`);
    c.ok(split.children[0] === leaf && split.children[1] === made, 'the new pane is not below the pane pulled from');
    // The new pane runs from the splitter (centred on where the pull ended) to the old pane's bottom.
    const want = r.bottom - to.y;
    const height = () => made.container.getBoundingClientRect().height;
    await until(() => Math.abs(height() - want) <= PULL_SLACK_PX || null, `the new pane about ${want} px tall`, 3000, 20)
      .catch(() => c.ok(false, `the new pane is ${height()} px tall, not about ${want}`));
    c.ok(made.shellPath === leaf.shellPath, `the new pane runs ${made.shellPath}, not ${leaf.shellPath}`);
    await w.prompt(1);
    const prompt = new RegExp(`^${folder.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}>`, 'im');
    await w.waitForBuffer(1, prompt, 10000, `the new pane's prompt in ${folder}`);
    c.note(`new pane ${Math.round(height())} px for a ${want} px pull`);
  });

  await c.step('a pull from the new pane\'s right edge splits it across, inside the split', async () => {
    if (!below) throw new Error('no pane below to pull from');
    const pane: ViewLeaf = below;
    const box = pane.container.getBoundingClientRect();
    const zone = edgeBox(pane.container);
    const from = { x: Math.round(zone.right - 3), y: Math.round(box.top + box.height / 2) };
    const to = { x: from.x - ACROSS_PX, y: from.y };
    const made = await pull(pane, 'right', from, to);
    const outer = tree.root as SplitNode;
    const inner = outer.children[1] as SplitNode;
    c.ok(outer.direction === 'horizontal' && outer.children[0] === leaf, 'the outer split changed');
    c.ok(inner.kind === 'split' && inner.direction === 'vertical', `the lower pane is ${inner.kind === 'split' ? `a ${inner.direction} split` : 'not split'}`);
    c.ok(inner.children[0] === pane && inner.children[1] === made, 'the new pane is not right of the pane pulled from');
    const want = box.right - to.x;
    const width = () => made.container.getBoundingClientRect().width;
    await until(() => Math.abs(width() - want) <= PULL_SLACK_PX || null, `the new pane about ${want} px wide`, 3000, 20)
      .catch(() => c.ok(false, `the new pane is ${width()} px wide, not about ${want}`));
    await w.prompt(tree.getAllLeaves().indexOf(made));
    c.note(`nested pane ${Math.round(width())} px for a ${want} px pull`);
  });

  return c.result();
}
