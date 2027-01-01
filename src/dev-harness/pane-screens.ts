/**
 * `pane.screens`: the active tab's panes, in tree order, each with its screen (cols and rows), whether that
 * is what its box fits (a cell either way), whether it is shown clipped from its lower left (Maximize Focused
 * Pane, terminal-screen.ts), and its box's width; with the window's Maximize Focused Pane, and which pane has
 * the keyboard.
 */
import type { TabManager } from '../tab-manager';
import { dimsForBox } from '../split-view-leaf';

/** A screen may be a cell off what its box fits: the box's px rounded, the scroll bar's gutter. */
const CELL_SLACK = 1;

export function paneScreens(tabs: Pick<TabManager, 'activeTab' | 'treeOf' | 'maximizeFocusedPane'>) {
  const tree = tabs.activeTab ? tabs.treeOf(tabs.activeTab) : null;
  const leaves = tree?.getAllLeaves() ?? [];
  return {
    maximize: tabs.maximizeFocusedPane,
    focused: tree?.focusedLeaf ? leaves.indexOf(tree.focusedLeaf) : -1,
    panes: leaves.map((leaf) => {
      const box = dimsForBox(leaf, leaf.container.clientWidth, leaf.container.clientHeight);
      const { cols, rows } = leaf.terminal;
      return {
        cols,
        rows,
        fits: !!box && Math.abs(cols - box.cols) <= CELL_SLACK && Math.abs(rows - box.rows) <= CELL_SLACK,
        clipped: leaf.container.querySelector('.screen-clipped') !== null,
        width: Math.round(leaf.container.getBoundingClientRect().width),
      };
    }),
  };
}
