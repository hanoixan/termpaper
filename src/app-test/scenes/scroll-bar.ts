/**
 * scrollBar: a pane's scroll bar (src/scroll-bar.ts), with trusted mouse input.
 *
 * - It keeps out of the window's resize band at the window's right edge, and
 *   is the scroll bar width wide; its thumb is 2 px wide at the track's right.
 * - The mouse over it widens the thumb to the track; it narrows half a second
 *   after the mouse leaves, not before.
 * - Dragging the thumb scrolls the pane back; a press beside it pages.
 * - A drag lets go when the window loses the focus mid-drag: later moves, the
 *   button still held, scroll nothing.
 * - The settings apply at once to the pane: its width, and with Hide scroll bar
 *   on, a thumb that shows only while the pane scrolls and for a while after.
 */
import type { SceneResult } from '../../harness/runner';
import { emulateFocus } from '../../harness/input';
import type { Point } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, sleep } from '../app';
import { nth } from '../../bounds';
import { getSettings, updateSetting } from '../../settings';
import { LEAVE_MS, platformScrollBar, SCROLL_LINGER_MS } from '../../scroll-bar';

/** The thumb's transition, and slack for a loaded run. */
const TWEEN_MS = 250;
const LATE_MS = 400;

export async function scrollBar(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('scrollBar');
  const w = ctx.main;
  const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
  const keep = { hideScrollbar: getSettings().hideScrollbar, scrollbarWidth: getSettings().scrollbarWidth };
  const track = () => leaf.container.querySelector<HTMLElement>('.pane-scroll-bar')!;
  const thumb = () => track().querySelector<HTMLElement>('.pane-scroll-bar-thumb')!;
  const wide = () => track().classList.contains('pane-scroll-bar-wide');
  const thumbWidth = () => Math.round(thumb().getBoundingClientRect().width);
  const buffer = () => leaf.terminal.buffer.active;
  const r = leaf.container.getBoundingClientRect();
  const middle: Point = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  /** The middle of the thumb, at the track's middle across. */
  const onThumb = (): Point => {
    const t = thumb().getBoundingClientRect();
    const k = track().getBoundingClientRect();
    return { x: Math.round(k.left + k.width / 2), y: Math.round(t.top + t.height / 2) };
  };
  await emulateFocus(null);
  try {
    updateSetting('hideScrollbar', false);
    updateSetting('scrollbarWidth', 12);
    await w.run(0, 'for /L %i in (1,1,200) do @echo line %i');
    await w.waitForBuffer(0, /^line 200$/m);
    await w.prompt(0);
    await until(() => !thumb().hidden || null, 'the thumb', 3000, 20);

    await c.step('it keeps out of the window\'s resize band, the width wide, its thumb 2 px at its right', async () => {
      const k = track().getBoundingClientRect();
      const system = platformScrollBar();
      const inset = Math.ceil(system.inset);
      c.note(`the system's: ${system.width} px wide, a ${system.inset} px resize band, ${system.hide ? 'hidden' : 'shown'}`);
      c.ok(k.right <= window.innerWidth - inset, `the track's right is ${k.right}, in the ${inset} px band of a ${window.innerWidth} px window`);
      c.ok(Math.round(k.width) === 12, `the track is ${k.width} px wide, not 12`);
      const t = thumb().getBoundingClientRect();
      c.ok(Math.round(t.width) === 2 && Math.round(t.right) === Math.round(k.right), `the thumb is ${t.width} px wide at ${t.right}, not 2 px at ${k.right}`);
    });

    await c.step('the mouse over it widens the thumb; it narrows half a second after the mouse leaves', async () => {
      await w.input.moveTo(middle, false);
      await w.input.moveTo(onThumb(), false);
      await until(() => wide() || null, 'the thumb to widen', 2000, 10);
      await until(() => thumbWidth() === 12 || null, 'the hovered thumb 12 px wide', TWEEN_MS + LATE_MS, 10);
      await w.input.moveTo(middle, false);
      const left = performance.now();
      await sleep(LEAVE_MS - 200);
      c.ok(wide(), 'the thumb narrowed before half a second');
      await until(() => !wide() || null, 'the thumb to narrow', LEAVE_MS + LATE_MS, 10);
      const took = performance.now() - left;
      c.ok(took >= LEAVE_MS, `the thumb narrowed ${Math.round(took)} ms after the mouse left`);
      await until(() => thumbWidth() === 2 || null, 'the thumb 2 px wide again', TWEEN_MS + LATE_MS, 10);
    });

    await c.step('dragging the thumb scrolls back; a press beside it pages', async () => {
      c.ok(buffer().viewportY === buffer().baseY, 'the pane was not at the bottom before the drag');
      const from = onThumb();
      await w.input.press(from);
      for (let i = 1; i <= 5; i++) await w.input.moveTo({ x: from.x, y: from.y - 20 * i });
      await w.input.release({ x: from.x, y: from.y - 100 });
      await until(() => buffer().viewportY < buffer().baseY || null, 'the pane to scroll back', 3000, 20);
      const after = buffer().viewportY;
      await w.input.moveTo({ x: from.x, y: from.y - 160 }, false);
      await sleep(100);
      c.ok(buffer().viewportY === after, 'a move after the release went on scrolling');
      const k = track().getBoundingClientRect();
      await w.input.click({ x: from.x, y: Math.round(k.bottom - 2) });
      await until(() => buffer().viewportY > after || null, 'a page down from a press below the thumb', 3000, 20);
      leaf.terminal.scrollToBottom();
    });

    await c.step('a drag lets go when the window loses the focus mid-drag', async () => {
      const from = onThumb();
      await w.input.press(from);
      await w.input.moveTo({ x: from.x, y: from.y - 40 });
      await until(() => buffer().viewportY < buffer().baseY || null, 'the drag to scroll', 3000, 20);
      window.dispatchEvent(new Event('blur'));
      const at = buffer().viewportY;
      for (let i = 1; i <= 4; i++) await w.input.moveTo({ x: from.x, y: from.y - 40 - 30 * i });
      await sleep(100);
      c.ok(buffer().viewportY === at, `the drag went on after the blur (${at} to ${buffer().viewportY})`);
      c.ok(!track().classList.contains('pane-scroll-bar-dragging'), 'the thumb is still dragged after the blur');
      await w.input.release({ x: from.x, y: from.y - 160 });
      leaf.terminal.scrollToBottom();
      await w.input.moveTo(middle, false);
    });

    await c.step('the settings apply at once: the width, and Hide scroll bar', async () => {
      updateSetting('scrollbarWidth', 6);
      c.ok(Math.round(track().getBoundingClientRect().width) === 6, `the track is ${track().getBoundingClientRect().width} px wide after the width was set to 6`);
      await until(() => !wide() || null, 'the thumb narrow', 3000, 20);
      updateSetting('hideScrollbar', true);
      const shown = () => track().classList.contains('pane-scroll-bar-shown');
      // The last scroll (to the bottom, before) shows it for a while.
      await until(() => !shown() || null, 'the thumb to hide at rest with Hide scroll bar on', SCROLL_LINGER_MS + LATE_MS, 10);
      await sleep(SCROLL_LINGER_MS);
      c.ok(!shown(), 'the thumb showed again at rest');
      leaf.terminal.scrollLines(-5);
      await until(() => shown() || null, 'the thumb to show while the pane scrolls', 2000, 10);
      c.ok(!wide(), 'the thumb widened as the pane scrolled');
      await until(() => !shown() || null, 'the thumb to fade after the pane stopped', SCROLL_LINGER_MS + LATE_MS + 200, 10);
      leaf.terminal.scrollToBottom();
    });
  } finally {
    updateSetting('hideScrollbar', keep.hideScrollbar);
    updateSetting('scrollbarWidth', keep.scrollbarWidth);
    leaf.terminal.scrollToBottom();
    await w.run(0, 'cls');
    await w.prompt(0);
  }
  return c.result();
}
