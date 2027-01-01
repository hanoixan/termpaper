/**
 * edgeSplit: a pane split by pulling from its edge (src/edge-split.ts), with
 * trusted mouse input.
 *
 * - A program reading the mouse (any motion, SGR) gets a click at the pane's
 *   edge, before the handle shows and after (a press on the handle that does
 *   not move is handed on, and so is a right click on it), and the moves over the shown handle; with Shift
 *   held no handle shows.
 * - Over the handle a link opens at a click, a drag along it selects, and a
 *   right click is the terminal's (no pane menu).
 * - The handle shows after a quarter of a second near the right edge, measured
 *   from the scroll bar's inner edge, not before, and goes when the mouse moves off.
 * - The right handle is drawn at the scroll bar's inner edge, 6 px wide; over the
 *   scroll bar it shows at half its opacity, over itself at its own; the scroll
 *   bar keeps its mouse, and dragging its thumb scrolls.
 * - The top handle is drawn just below the pane's bar, at half its opacity over
 *   the bar, at its own over itself.
 * - A pull canceled by Esc makes nothing, and the Esc does not reach the shell.
 * - A released pull asks which shell, as a split from the menu does, the pane's
 *   own chosen; Esc there makes nothing.
 * - A pull up from the bottom edge makes a horizontal split, the new pane below,
 *   about as tall as the pull, its shell (the same cmd.exe) in the pane's folder.
 * - A pull from the new pane's right edge splits it across, in the nested split.
 */
import type { SceneResult } from '../../harness/runner';
import { cdp, emulateFocus } from '../../harness/input';
import type { Point } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, SETTLE, sleep, writeFile } from '../app';
import type { SplitNode, ViewLeaf } from '../../split-view';
import { DWELL_MS, edgeBox } from '../../edge-split';
import { nth } from '../../bounds';
import { applyTerminalPadding } from '../../terminal';
import { getSettings } from '../../settings';

/** How far up the first pull goes, and across the second, in px. */
const PULL_PX = 200;
const ACROSS_PX = 150;
/** How far a new pane's size may be from its pull's: the divider, rounding, and the pane bar's border. */
const PULL_SLACK_PX = 12;
/** How late the handle may show after the dwell, under a loaded run. */
const DWELL_LATE_MS = 400;
/** The handle's width (tokens.css --tp-edge-pull-width), in CSS px. */
const HANDLE_PX = 6;

/** A program that turns on the mouse reports (any motion, SGR coordinates) until Ctrl+C. */
const MOUSE_PROGRAM = `import sys, time
sys.stdout.write('\\x1b[?1003h\\x1b[?1006h')
print('tracking', flush=True)
try:
    time.sleep(120)
except KeyboardInterrupt:
    pass
finally:
    sys.stdout.write('\\x1b[?1003l\\x1b[?1006l')
    sys.stdout.flush()
`;

const SGR_PRESS = /\x1b\[<0;\d+;\d+M/;
const SGR_RELEASE = /\x1b\[<0;\d+;\d+m/;
const SGR_MOTION = /\x1b\[<35;\d+;\d+M/;
const SGR_RIGHT_PRESS = /\x1b\[<2;\d+;\d+M/;
const SGR_RIGHT_RELEASE = /\x1b\[<2;\d+;\d+m/;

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
  /** The shown handle's opacity once its fade is done. */
  const settled = async (h: HTMLElement, opacity: number, what: string) => {
    await until(() => Math.abs(Number(getComputedStyle(h).opacity) - opacity) < 0.02 || null, what, 2000, 20)
      .catch(() => undefined);
    const now = Number(getComputedStyle(h).opacity);
    c.ok(Math.abs(now - opacity) < 0.02, `${what}: opacity ${now}`);
  };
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
      // Over the shown handle, a program in any-motion mode still gets the moves.
      await w.input.moveTo(middle, false);
      await w.input.moveTo(left, false);
      await until(() => handle('left'), 'the left edge handle again', 3000, 20);
      sent.length = 0;
      // A row and a half down: xterm reports a move only into another cell, and a fixed few px may stay in
      // the row, as where the pane's middle falls in its row changes with the layout.
      const row = leaf.terminal.cellSize()?.css.height ?? 20;
      await w.input.moveTo({ x: left.x + 1, y: Math.round(left.y + row * 1.5) }, false);
      await until(() => SGR_MOTION.test(sent.join('')) || null, `a motion report from over the handle (a ${row} px row)`, 3000, 20);
      c.ok(!!handle('left'), 'the handle went at a move along it');
      // Shift held (the terminal's own, to select under a program reading the mouse): no handle.
      await w.input.moveTo(middle, false);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: left.x, y: left.y, button: 'none', buttons: 0, modifiers: 8 });
      await sleep(DWELL_MS + 200);
      c.ok(!anyHandle(), 'a handle showed with Shift held');
      // A right click on the handle: handed on too, its press and its release. Last: xterm then puts its
      // textarea under the mouse (for a menu), where it stays over the edge until the next key.
      await w.input.moveTo(middle, false);
      await w.input.moveTo(left, false);
      await until(() => handle('left'), 'the left edge handle for a right click', 3000, 20);
      await w.input.click(left, { button: 'right' });
      await until(() => SGR_RIGHT_PRESS.test(sent.join('')) && SGR_RIGHT_RELEASE.test(sent.join('')) || null, 'the right click on the handle handed on to the program', 3000, 20);
      sent.length = 0;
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

  await c.step('the right edge handle shows after the dwell, inside the scroll bar, and goes when the mouse moves off', async () => {
    const zone = edgeBox(leaf.container);
    c.ok(zone.right < r.right, `the right edge is not inside a scroll bar (${zone.right} of ${r.right})`);
    await w.input.moveTo(middle, false);
    const t0 = performance.now();
    await w.input.moveTo({ x: Math.round(zone.right - 4), y: middle.y }, false);
    await until(() => handle('right'), 'the right edge handle', DWELL_MS + 2000, 10);
    const took = performance.now() - t0;
    c.ok(took >= DWELL_MS && took <= DWELL_MS + DWELL_LATE_MS, `the handle showed ${Math.round(took)} ms after the mouse came near the edge`);
    await w.input.moveTo(middle, false);
    await until(() => !anyHandle(), 'the handle to go', 2000, 20);
  });

  await c.step('over the handle a link opens at a click, a drag along it selects, and a right click opens no pane menu', async () => {
    // A link in the first column, under the left edge's zone: with no terminal padding (the default
    // padding is the whole zone, where no link is under the mouse, handle or not).
    applyTerminalPadding(leaf.terminal, 0);
    leaf.fit();
    await w.run(0, 'echo EDGELINK');
    await w.waitForBuffer(0, /^EDGELINK$/m);
    await w.prompt(0);
    let opened = 0;
    const links = leaf.terminal.registerLinkProvider({
      provideLinks: (y, callback) => {
        const text = leaf.terminal.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
        const at = text.indexOf('EDGELINK');
        callback(at < 0 ? undefined : [{
          range: { start: { x: at + 1, y }, end: { x: at + 8, y } }, text: 'EDGELINK', activate: () => { opened++; },
        }]);
      },
    });
    try {
      const b = leaf.terminal.buffer.active;
      let line = -1;
      for (let i = b.length - 1; i >= 0 && line < 0; i--) if (/^EDGELINK$/.test(b.getLine(i)?.translateToString(true) ?? '')) line = i;
      const screen = leaf.container.querySelector('.xterm-screen')!.getBoundingClientRect();
      const rowHeight = screen.height / leaf.terminal.rows;
      const at: Point = { x: Math.round(Math.max(r.left, screen.left) + 3), y: Math.round(screen.top + (line - b.viewportY + 0.5) * rowHeight) };
      c.ok(at.x < r.left + 8, `the first column starts ${Math.round(screen.left - r.left)} px inside the pane`);
      // The same click without the handle (before the dwell ends) opens it: the control.
      await w.input.moveTo(middle, false);
      await w.input.click(at);
      await until(() => opened === 1 || null, 'the link opened by a click at the edge before the handle', 3000, 20);
      await w.input.moveTo(middle, false);
      await w.input.moveTo(at, false);
      await until(() => handle('left'), 'the left edge handle over the link', 3000, 20);
      await w.input.click(at);
      await until(() => opened === 2 || null, 'the link opened by a click on the handle', 3000, 20);
      c.ok(tree.getAllLeaves().length === 1, 'a pane was made by a click on the handle');
      // A selection dragged from the handle along the edge.
      leaf.terminal.clearSelection();
      await w.input.moveTo(middle, false);
      await w.input.moveTo(at, false);
      await until(() => handle('left'), 'the left edge handle', 3000, 20);
      await w.input.press(at);
      for (let i = 1; i <= 4; i++) await w.input.moveTo({ x: at.x, y: at.y - 10 * i });
      await w.input.release({ x: at.x, y: at.y - 40 });
      c.ok(leaf.terminal.hasSelection(), 'a drag along the handle selected nothing');
      c.ok(tree.getAllLeaves().length === 1, 'a pane was made by a drag along the handle');
      leaf.terminal.clearSelection();
      // A right click on the handle: the terminal's, as anywhere in the pane (no pane menu).
      await w.input.moveTo(middle, false);
      await w.input.moveTo(at, false);
      await until(() => handle('left'), 'the left edge handle', 3000, 20);
      let reached = 0;
      const count = (e: Event) => { if (e.target instanceof Node && leaf.container.contains(e.target)) reached++; };
      window.addEventListener('contextmenu', count, true);
      try {
        await w.input.click(at, { button: 'right' });
        await until(() => reached > 0 || null, 'the right click on the handle to reach the pane', 3000, 20);
        await sleep(SETTLE.menu);
      } finally {
        window.removeEventListener('contextmenu', count, true);
      }
      const menu = document.querySelector<HTMLElement>('.split-context-menu:not(.termpaper-field-menu)');
      c.ok(!menu || menu.style.display === 'none', 'a right click on the handle opened the pane menu');
      c.ok(tree.getAllLeaves().length === 1, 'a pane was made by a right click on the handle');
      await w.input.moveTo(middle, false);
    } finally {
      links.dispose();
      applyTerminalPadding(leaf.terminal, getSettings().terminalPadding);
      leaf.fit();
    }
    await w.run(0, 'cls');
    await w.prompt(0);
  });

  await c.step('the top handle is just below the pane bar, at half its opacity over the bar', async () => {
    const header = leaf.container.querySelector<HTMLElement>(':scope > .pane-header');
    const bar = header?.getBoundingClientRect();
    if (!header || !bar || bar.height <= 0 || getComputedStyle(header).position === 'absolute') {
      c.ok(edgeBox(leaf.container).top === r.top, 'with no pane bar the top edge is not the pane\'s top');
      return;
    }
    c.ok(Math.abs(edgeBox(leaf.container).top - bar.bottom) < 0.5, `the top edge at ${edgeBox(leaf.container).top}, the bar's bottom at ${bar.bottom}`);
    const x = Math.round(r.left + r.width / 3);
    await w.input.moveTo(middle, false);
    await w.input.moveTo({ x, y: Math.round(bar.bottom + 2) }, false);
    const h = await until(() => handle('top'), 'the top edge handle', DWELL_MS + 2000, 10);
    const at = h.getBoundingClientRect();
    c.ok(Math.abs(at.top - bar.bottom) < 0.5 && Math.abs(at.height - HANDLE_PX) < 0.5,
      `the top handle at ${at.top}, ${at.height} high, the bar's bottom at ${bar.bottom}`);
    await settled(h, 1, 'the top handle over itself');
    await w.input.moveTo({ x, y: Math.round(bar.top + bar.height / 2) }, false);
    await settled(h, 0.5, 'the top handle with the mouse over the bar');
    await w.input.moveTo(middle, false);
    await until(() => !anyHandle(), 'the handle to go', 2000, 20);
  });

  await c.step('the right handle is at the scroll bar\'s inner edge, at half its opacity over it; the scroll bar keeps its mouse, and its thumb drags', async () => {
    await w.run(0, 'for /L %i in (1,1,200) do @echo line %i');
    await w.waitForBuffer(0, /^line 200$/m);
    await w.prompt(0);
    // Termpaper's scroll bar (scroll-bar.ts): the middle of its thumb, across the track.
    const track = leaf.container.querySelector<HTMLElement>('.pane-scroll-bar')!.getBoundingClientRect();
    const t = leaf.container.querySelector<HTMLElement>('.pane-scroll-bar-thumb')!.getBoundingClientRect();
    const thumb: Point = { x: Math.round(track.left + track.width / 2), y: Math.round(t.top + t.height / 2) };
    await w.input.moveTo(middle, false);
    await w.input.moveTo({ x: Math.round(track.left - 2), y: thumb.y }, false);
    const h = await until(() => handle('right'), 'the right edge handle', DWELL_MS + 2000, 10);
    const at = h.getBoundingClientRect();
    c.ok(Math.abs(at.right - track.left) < 0.5 && Math.abs(at.width - HANDLE_PX) < 0.5,
      `the right handle ends at ${at.right}, ${at.width} wide, the scroll bar starts at ${track.left}`);
    await settled(h, 1, 'the right handle over itself');
    await w.input.moveTo(thumb, false);
    await settled(h, 0.5, 'the right handle with the mouse over the scroll bar');
    const b = leaf.terminal.buffer.active;
    c.ok(b.viewportY === b.baseY, 'the pane was not at the bottom before the drag');
    await w.input.press(thumb);
    for (let i = 1; i <= 5; i++) await w.input.moveTo({ x: thumb.x, y: thumb.y - 20 * i });
    await w.input.release({ x: thumb.x, y: thumb.y - 100 });
    await until(() => leaf.terminal.buffer.active.viewportY < leaf.terminal.buffer.active.baseY || null, 'the pane to scroll back', 3000, 20);
    c.ok(tree.getAllLeaves().length === 1, `${tree.getAllLeaves().length} panes after the scroll bar drag`);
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
    c.ok(tree.getAllLeaves().length === 1, `${tree.getAllLeaves().length} panes after a canceled pull`);
    // cmd.exe clears its line at Esc: the command typed before is still there if Esc never reached it.
    await w.input.key('Enter');
    await w.waitForBuffer(0, /^kept$/m, 5000, 'the typed command run after Esc (Esc reached the shell)');
    await w.prompt(0);
  });

  /**
   * Pulls from `pane`'s `edge` handle at `from` to `to`, and answers the shell list that asks which shell
   * (the pane's own, chosen at first) with Enter, or with Esc when `cancel`; waits for the new pane.
   */
  const pull = async (pane: ViewLeaf, edge: string, from: Point, to: Point, cancel = false): Promise<ViewLeaf | null> => {
    const count = tree.getAllLeaves().length;
    await w.input.moveTo(middle, false);
    await w.input.moveTo(from, false);
    await until(() => handleOf(pane, edge), `the ${edge} edge handle`, 3000, 20);
    await w.input.press(from);
    for (let i = 1; i <= 8; i++) {
      await w.input.moveTo({ x: Math.round(from.x + ((to.x - from.x) * i) / 8), y: Math.round(from.y + ((to.y - from.y) * i) / 8) });
    }
    await w.input.release(to);
    const picker = await until(() => pane.container.querySelector<HTMLElement>('.shell-picker'), 'the shell list after the pull', 5000, 20);
    const chosen = picker.querySelector('.dropdown-item-focused')?.textContent ?? '';
    c.ok(document.activeElement === picker, 'the shell list does not have the keyboard');
    c.ok(tree.getAllLeaves().length === count, 'a pane was made before the shell was chosen');
    await w.input.key(cancel ? 'Escape' : 'Enter');
    if (cancel) {
      await until(() => !pane.container.querySelector('.shell-picker') || null, 'the shell list gone at Esc', 3000, 20);
      await sleep(500);
      c.ok(tree.getAllLeaves().length === count, `${tree.getAllLeaves().length} panes after Esc in the shell list`);
      return null;
    }
    c.note(`asked which shell; ${chosen} chosen`);
    await until(() => tree.getAllLeaves().length === count + 1 || null, 'the new pane', 10000, 50);
    const made = tree.getAllLeaves().find((l) => l !== pane && l.parent === pane.parent)!;
    return made;
  };

  let below: ViewLeaf | null = null;
  await c.step('Esc in the shell list a pull asks with makes nothing', async () => {
    const from = { x: middle.x, y: Math.round(r.bottom - 3) };
    await pull(leaf, 'bottom', from, { x: from.x, y: from.y - PULL_PX }, true);
  });

  await c.step('a pull up from the bottom edge splits the pane, the new pane below, in the pane\'s folder', async () => {
    const from = { x: middle.x, y: Math.round(r.bottom - 3) };
    const to = { x: from.x, y: from.y - PULL_PX };
    const made = (await pull(leaf, 'bottom', from, to))!;
    below = made;
    const split = tree.root as SplitNode;
    c.ok(split.kind === 'split' && split.direction === 'horizontal', `the split is ${split.kind === 'split' ? split.direction : 'not a split'}`);
    c.ok(split.children[0] === leaf && split.children[1] === made, 'the new pane is not below the pane pulled from');
    // The new pane runs from the splitter (centered on where the pull ended) to the old pane's bottom.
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
    const made = (await pull(pane, 'right', from, to))!;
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
