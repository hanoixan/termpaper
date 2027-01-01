/**
 * maximizeFocusedPane: Settings' This Tab > Maximize Focused Pane (split-view.ts, terminal-screen.ts), in
 * the real layout, panes [A | (B over C)].
 *
 * - On, the focused pane's screen is what fits its box, and A, off the focus path, is at its minimum width.
 * - A focus change resizes only the pane given focus: the others keep their screens (their boxes shrank,
 *   or kept their size), so their programs don't redraw.
 * - A pane smaller than its screen shows its lower-left corner (class `screen-clipped`), its scroll bar
 *   at the box's right edge.
 * - Off, no split keeps shown sizes, every screen fits its box again, and none is clipped.
 */
import type { SceneResult } from '../../harness/runner';
import { Checks, Ctx, SETTLE, sleep } from '../app';
import type { SplitNode, ViewLeaf, ViewNode } from '../../split-view';
import { dimsForBox, minPanePx } from '../../split-view-leaf';
import { getSettings } from '../../settings';

const CMD = 'C:\\Windows\\System32\\cmd.exe';
/** A screen may be a cell off what its box fits: the box's px rounded, the scroll bar's gutter. */
const CELL_SLACK = 1;
/** A pane at its minimum may be a few px over it: the divider's rounding, the bar's border. */
const MIN_SLACK_PX = 3;

const splits = (n: ViewNode | null): SplitNode[] => (n && n.kind === 'split' ? [n, ...n.children.flatMap(splits)] : []);

/** Whether `leaf`'s screen is what its box fits, a cell either way. */
function fitsBox(leaf: ViewLeaf): string | null {
  const box = dimsForBox(leaf, leaf.container.clientWidth, leaf.container.clientHeight);
  if (!box) return 'not measured';
  const { cols, rows } = leaf.terminal;
  return Math.abs(cols - box.cols) <= CELL_SLACK && Math.abs(rows - box.rows) <= CELL_SLACK ? null : `${cols}x${rows}, its box fits ${box.cols}x${box.rows}`;
}

export async function maximizeFocusedPane(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('maximizeFocusedPane');
  const w = ctx.main;
  const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
  const a = tree.getAllLeaves()[0]!;
  const b = await tree.split(a, 'vertical', CMD);
  const cc = await tree.split(b, 'horizontal', CMD);
  for (const leaf of [b, cc]) await w.prompt(tree.getAllLeaves().indexOf(leaf));
  const resized = new Map<ViewLeaf, number>();
  const subs = [a, b, cc].map((leaf) => leaf.terminal.onResize(() => resized.set(leaf, (resized.get(leaf) ?? 0) + 1)));
  try {
    ctx.tm.setMaximizeFocusedPane(true);
    tree.focusPane(b.paneId);
    await sleep(SETTLE.nothingHappens);

    await c.step('on: the focused pane fits its box, A is at its minimum width', async () => {
      const off = fitsBox(b);
      c.ok(off === null, `B: ${off}`);
      const width = a.container.getBoundingClientRect().width;
      const min = minPanePx(a, getSettings().minUnfocusedPaneSize).w;
      c.ok(width <= min + MIN_SLACK_PX && width >= min - 1, `A is ${width} px wide, its minimum ${min}`);
      c.note(`A ${Math.round(width)} px (min ${min}), B ${b.terminal.cols}x${b.terminal.rows}`);
    });

    await c.step('a focus change resizes only the pane given focus', async () => {
      resized.clear();
      tree.focusPane(cc.paneId);
      await sleep(SETTLE.nothingHappens);
      c.ok((resized.get(cc) ?? 0) >= 1 || fitsBox(cc) === null, 'C was not resized to its box');
      c.ok(!resized.get(a), `A was resized ${resized.get(a)} times`);
      c.ok(!resized.get(b), `B was resized ${resized.get(b)} times`);
      const off = fitsBox(cc);
      c.ok(off === null, `C: ${off}`);
    });

    await c.step('a pane smaller than its screen shows its lower-left', async () => {
      c.ok(a.container.querySelector('.screen-clipped') !== null, 'A is not clipped');
      // The scroll bar keeps to A's box: its right edge at the box's, its top inside it.
      const box = a.container.querySelector<HTMLElement>('.screen-clipped');
      const bar = a.container.querySelector<HTMLElement>('.pane-scroll-bar');
      if (box && bar) {
        const [b0, r0] = [box.getBoundingClientRect(), bar.getBoundingClientRect()];
        c.ok(Math.abs(r0.right - b0.right) <= 2, `A's scroll bar ends at ${Math.round(r0.right)}, its box at ${Math.round(b0.right)}`);
        c.ok(r0.top >= b0.top - 1, `A's scroll bar starts at ${Math.round(r0.top)}, above its box (${Math.round(b0.top)})`);
      }
      c.ok(cc.container.querySelector('.screen-clipped') === null, 'C, focused, is clipped');
    });

    await c.step('off: the sizes as set, every screen fits its box', async () => {
      ctx.tm.setMaximizeFocusedPane(false);
      await sleep(SETTLE.nothingHappens);
      c.ok(splits(tree.root).every((s) => s.shown === undefined), 'a split kept shown sizes');
      for (const [name, leaf] of [['A', a], ['B', b], ['C', cc]] as const) {
        const off = fitsBox(leaf);
        c.ok(off === null, `${name}: ${off}`);
      }
      c.ok([a, b, cc].every((leaf) => leaf.container.querySelector('.screen-clipped') === null), 'a pane is still clipped');
    });
  } finally {
    for (const s of subs) s.dispose();
    ctx.tm.setMaximizeFocusedPane(false);
  }
  return c.result();
}
