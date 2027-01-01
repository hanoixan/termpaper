/**
 * maximizeFocusedPane: Settings' This Tab > Maximize Focused Pane (split-view.ts, terminal-screen.ts), in
 * the real layout, panes [A | (B over C)].
 *
 * - On, the focused pane's screen is what fits its box, and A, off the focus path, is at its minimum width.
 * - A focus change resizes only the pane given focus: the others keep their screens (their boxes shrank,
 *   or kept their size), so their programs don't redraw.
 * - A pane smaller than its screen (class `screen-clipped`) shows its lowest text, its scroll bar at the
 *   box's right edge.
 * - It is the tab's own: a new tab has it off (Maximize Focused Pane by Default off), and this one keeps it.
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

    await c.step("a clipped pane's lowest text row is in its box", async () => {
      const box = a.container.querySelector<HTMLElement>('.screen-clipped');
      const el = a.terminal.element;
      const cell = a.terminal.cellSize()?.css;
      if (!box || !el || !cell) return c.ok(false, 'A has no clipped box to look at');
      const buffer = a.terminal.buffer.active;
      let lowest = -1;
      for (let y = a.terminal.rows - 1; y >= 0 && lowest < 0; y--) {
        if (buffer.getLine(buffer.baseY + y)?.translateToString(true).trim()) lowest = y;
      }
      if (lowest < 0) return c.ok(false, "A's screen is blank");
      const top = el.getBoundingClientRect().top + (parseFloat(getComputedStyle(el).paddingTop) || 0) + lowest * cell.height;
      const b0 = box.getBoundingClientRect();
      c.ok(top >= b0.top - 2 && top + cell.height <= b0.bottom + 2, `A's row ${lowest} is at ${Math.round(top)}, its box ${Math.round(b0.top)} to ${Math.round(b0.bottom)}`);
    });

    await c.step("it is this tab's own: a new tab has it off, this one keeps it", async () => {
      const mine = ctx.tm.activeTab!;
      await ctx.tm.createTab(null, 'cmd');
      const other = ctx.tm.activeTab!;
      try {
        c.ok(other !== mine, 'no new tab was opened');
        c.ok(!ctx.tm.maximizeFocusedPane, 'the new tab has it on');
        ctx.tm.switchTab(mine);
        c.ok(ctx.tm.maximizeFocusedPane, 'this tab lost it');
      } finally {
        if (other !== mine) await ctx.tm.closeTab(other);
        ctx.tm.switchTab(mine);
        tree.focusPane(cc.paneId);
        await sleep(SETTLE.nothingHappens);
      }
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
