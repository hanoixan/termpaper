/**
 * edgeSplit: a pane split by pulling from its edge (src/edge-split.ts), with
 * trusted mouse input. The mouse held near the right edge shows its handle
 * after half a second, not before, and moving off hides it; a pull cancelled
 * by Esc makes nothing; a pull up from the bottom edge makes a horizontal
 * split, the new pane below, about as tall as the pull, its shell (the same
 * cmd.exe) started in the pane's folder.
 */
import type { SceneResult } from '../../harness/runner';
import { emulateFocus } from '../../harness/input';
import type { Point } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, sleep, writeFile } from '../app';
import type { SplitNode } from '../../split-view';
import { DWELL_MS } from '../../edge-split';
import { nth } from '../../bounds';

/** How far up the pull goes, in px. */
const PULL_PX = 200;
/** How far the new pane's height may be from the pull's: the divider's half, and rounding. */
const PULL_SLACK_PX = 6;

export async function edgeSplit(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('edgeSplit');
  const w = ctx.main;
  const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
  const leaf = nth(tree.getAllLeaves(), 0);
  const handle = (edge: string) => leaf.container.querySelector<HTMLElement>(`.edge-pull.${edge}.edge-pull-shown`);
  const anyHandle = () => leaf.container.querySelector('.edge-pull');

  // The pane in a folder of its own (the profile's files folder), as its shell reports it.
  const folder = (await writeFile('edge-split.txt', 'edge split')).replace(/\\[^\\]*$/, '');
  await w.run(0, `cd /d "${folder}"`);
  await until(() => leaf.cwd?.toLowerCase() === folder.toLowerCase() || null, `the pane to report ${folder}`, 10000, 50);
  await w.prompt(0);

  await emulateFocus(null);
  const r = leaf.container.getBoundingClientRect();
  const middle: Point = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };

  await c.step('the right edge handle shows after the dwell, and goes when the mouse moves off', async () => {
    await w.input.moveTo(middle, false);
    await w.input.moveTo({ x: Math.round(r.right - 4), y: middle.y }, false);
    await sleep(DWELL_MS / 2);
    c.ok(!anyHandle(), `a handle showed ${DWELL_MS / 2} ms after the mouse came near the edge`);
    await sleep(DWELL_MS / 2 + 100);
    c.ok(!!handle('right'), `no right edge handle ${DWELL_MS + 100} ms after the mouse came near the edge`);
    await w.input.moveTo(middle, false);
    await until(() => !anyHandle(), 'the handle to go', 2000, 20);
  });

  await c.step('Esc during a pull from the left edge cancels it', async () => {
    const left = { x: Math.round(r.left + 3), y: middle.y };
    await w.input.moveTo(left, false);
    await until(() => handle('left'), 'the left edge handle', 3000, 20);
    await w.input.press(left);
    await w.input.moveTo({ x: left.x + 150, y: left.y });
    c.ok(!!leaf.container.querySelector('.edge-pull-preview'), 'no preview of the new pane during the pull');
    await w.input.key('Escape');
    c.ok(!leaf.container.querySelector('.edge-pull-preview'), 'the preview stayed after Esc');
    await w.input.release({ x: left.x + 150, y: left.y });
    await w.input.moveTo(middle, false);
    await sleep(100);
    c.ok(tree.getAllLeaves().length === 1, `${tree.getAllLeaves().length} panes after a cancelled pull`);
  });

  await c.step('a pull up from the bottom edge splits the pane, the new pane below', async () => {
    const bottom = { x: middle.x, y: Math.round(r.bottom - 3) };
    await w.input.moveTo(bottom, false);
    await until(() => handle('bottom'), 'the bottom edge handle', 3000, 20);
    await w.input.press(bottom);
    const end = { x: bottom.x, y: bottom.y - PULL_PX };
    for (let i = 1; i <= 8; i++) await w.input.moveTo({ x: bottom.x, y: Math.round(bottom.y - (PULL_PX * i) / 8) });
    await w.input.release(end);
    await until(() => tree.getAllLeaves().length === 2 || null, 'the new pane', 10000, 50);
    const split = tree.root as SplitNode;
    c.ok(split.kind === 'split' && split.direction === 'horizontal', `the split is ${split.kind === 'split' ? split.direction : 'not a split'}`);
    c.ok(split.children[0] === leaf, 'the pane pulled from is not the top one');
    const made = nth(tree.getAllLeaves(), 1);
    // The new pane runs from the splitter (centred on where the pull ended) to the old pane's bottom.
    const want = r.bottom - end.y;
    await until(() => Math.abs(made.container.getBoundingClientRect().height - want) <= PULL_SLACK_PX || null,
      `the new pane about ${want} px tall`, 3000, 20).catch(() => {
      c.ok(false, `the new pane is ${made.container.getBoundingClientRect().height} px tall, not about ${want}`);
    });
    c.ok(made.shellPath === leaf.shellPath, `the new pane runs ${made.shellPath}, not ${leaf.shellPath}`);
    await w.prompt(1);
    const prompt = new RegExp(`^${folder.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}>`, 'im');
    await w.waitForBuffer(1, prompt, 10000, `the new pane's prompt in ${folder}`);
    c.note(`new pane ${Math.round(made.container.getBoundingClientRect().height)} px for a ${want} px pull`);
  });

  return c.result();
}
