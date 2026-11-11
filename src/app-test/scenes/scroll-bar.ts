/**
 * scrollBar: a pane's scroll bar (src/scroll-bar.ts), with trusted mouse input.
 *
 * - It keeps out of the window's resize band at the window's right edge, and
 *   at least 4 px from it everywhere; it is the scroll bar width wide, and its
 *   thumb is 2 px wide at the track's right.
 * - The mouse over it widens the thumb to the track, with a tween whatever the
 *   system's reduced motion setting; it narrows half a second after the mouse
 *   leaves, not before.
 * - Dragging the thumb scrolls the pane back; a press beside it pages.
 * - A background image fills the pane to its bottom, below the terminal's last
 *   row too (a solid image's colour in the pane's bottom 3 px rows, above its
 *   focus outline).
 * - A wheel scroll up leaves the rows the mini split takes over drawn as they
 *   were, to the pixel, with and without a background image (it is drawn by the
 *   pane's renderer, over the pane's background).
 * - Typing while scrolled back goes to the shell through the mini split, which
 *   has the pane's keyboard, and leaves the scrolled view where it is; wheeling
 *   back to the bottom closes it and gives the pane its keyboard back.
 * - A wheel scroll moves the thumb (xterm says nothing of it but its viewport's
 *   scroll). Its work is bounded per turn, and stops when the wheel stops: in the
 *   second after, no animation frame, no layout, and only the activity glyphs'
 *   quarter-second fade steps restyle anything.
 * - A drag lets go when the window loses the focus mid-drag: later moves, the
 *   button still held, scroll nothing.
 * - The settings apply at once to the pane: its width, and with Hide scroll bar
 *   on, a thumb that shows only while the pane scrolls and for a while after.
 */
import type { SceneResult } from '../../harness/runner';
import { cdp, emulateFocus } from '../../harness/input';
import type { Point } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, examples, newTab, sleep, writeFile } from '../app';
import { nth } from '../../bounds';
import { getSettings, updateSetting } from '../../settings';
import { LEAVE_MS, MIN_EDGE_INSET_PX, platformScrollBar, SCROLL_LINGER_MS } from '../../scroll-bar';

/**
 * The three rows above the last of the pane's screen, as the window draws them (a screenshot, device
 * pixels): above the prompt's row, whose cursor the mini split draws as a terminal without the focus does.
 */
async function bottomRows(pane: HTMLElement, rows: number): Promise<ImageData> {
  const screen = pane.querySelector('.xterm-screen')!.getBoundingClientRect();
  const cell = screen.height / rows;
  const clip = { x: screen.left, y: screen.bottom - 4 * cell, width: screen.width, height: 3 * cell, scale: 1 };
  const { data } = await cdp<{ data: string }>('Page.captureScreenshot', { format: 'png', clip });
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0))], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0);
  return g.getImageData(0, 0, bitmap.width, bitmap.height);
}

/** A `size` px square PNG all of one colour. */
async function solidPng(rgb: [number, number, number], size = 64): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(size, size);
  const g = canvas.getContext('2d')!;
  g.fillStyle = `rgb(${rgb.join(',')})`;
  g.fillRect(0, 0, size, size);
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

/** The window's pixels in `rect` (CSS px), as drawn (a screenshot, device pixels). */
async function pixelsIn(rect: { x: number; y: number; width: number; height: number }): Promise<ImageData> {
  const { data } = await cdp<{ data: string }>('Page.captureScreenshot', { format: 'png', clip: { ...rect, scale: 1 } });
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0))], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0);
  return g.getImageData(0, 0, bitmap.width, bitmap.height);
}

/** How many of `img`'s pixels are more than `tolerance` levels from `rgb`. */
function pixelsNot(img: ImageData, rgb: [number, number, number], tolerance: number): number {
  let count = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (Math.max(...rgb.map((v, k) => Math.abs(img.data[i + k]! - v))) > tolerance) count++;
  }
  return count;
}

/** The pane's top ten rows, as the window draws them (a screenshot, device pixels): the view above the mini split. */
async function upperRows(pane: HTMLElement, rows: number): Promise<ImageData> {
  const screen = pane.querySelector('.xterm-screen')!.getBoundingClientRect();
  const cell = screen.height / rows;
  const clip = { x: screen.left, y: screen.top, width: screen.width, height: 10 * cell, scale: 1 };
  const { data } = await cdp<{ data: string }>('Page.captureScreenshot', { format: 'png', clip });
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0))], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0);
  return g.getImageData(0, 0, bitmap.width, bitmap.height);
}

/** The pixels that differ by more than `tolerance` levels in a channel, and where (x0,y0)-(x1,y1), in device pixels of the clip. */
function pixelsDiffering(a: ImageData, b: ImageData, tolerance = 0): { count: number; where: string } {
  if (a.width !== b.width || a.height !== b.height) return { count: a.width * a.height, where: 'sizes differ' };
  let count = 0, x0 = a.width, y0 = a.height, x1 = -1, y1 = -1, most = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    let differ = 0;
    for (let k = 0; k < 3; k++) differ = Math.max(differ, Math.abs(a.data[i + k]! - b.data[i + k]!));
    if (differ <= tolerance) continue;
    count++;
    most = Math.max(most, differ);
    const x = (i / 4) % a.width, y = Math.floor(i / 4 / a.width);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { count, where: count ? `(${x0},${y0})-(${x1},${y1}) of ${a.width}x${a.height}, by up to ${most} levels` : '' };
}

/** The thumb's transition, and slack for a loaded run. */
const TWEEN_MS = 250;
const LATE_MS = 400;

export async function scrollBar(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('scrollBar');
  const w = ctx.main;
  const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
  const keep = { hideScrollbar: getSettings().hideScrollbar, scrollbarWidth: getSettings().scrollbarWidth, backgroundImagePath: getSettings().backgroundImagePath };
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
    // A pane at the window's edge: where the band is under MIN_EDGE_INSET_PX (none in the system's frame,
    // nor on macOS) the track runs on to the edge by the rest (scroll-bar.ts `trackInsets`).
    const runOn = Math.max(0, MIN_EDGE_INSET_PX - Math.ceil(platformScrollBar().inset));

    await c.step('it keeps out of the window\'s resize band, the width wide, its thumb 2 px at its right', async () => {
      const k = track().getBoundingClientRect();
      const system = platformScrollBar();
      const inset = Math.ceil(system.inset);
      c.note(`the system's: ${system.width} px wide, a ${system.inset} px resize band, ${system.hide ? 'hidden' : 'shown'}; reduced motion ${matchMedia('(prefers-reduced-motion: reduce)').matches ? 'on' : 'off'}`);
      c.ok(k.right <= window.innerWidth - inset, `the track's right is ${k.right}, in the ${inset} px band of a ${window.innerWidth} px window`);
      c.ok(Math.round(k.width) === 12 + runOn, `the track is ${k.width} px wide, not ${12 + runOn}`);
      const t = thumb().getBoundingClientRect();
      c.ok(Math.round(t.width) === 2 && t.right <= window.innerWidth - MIN_EDGE_INSET_PX, `the thumb is ${t.width} px wide at ${t.right}, not 2 px and 4 px off the ${window.innerWidth} px window's edge`);
    });

    await c.step('the mouse over it widens the thumb; it narrows half a second after the mouse leaves', async () => {
      await w.input.moveTo(middle, false);
      await w.input.moveTo(onThumb(), false);
      await until(() => wide() || null, 'the thumb to widen', 2000, 10);
      // The width tweens, whatever the system's reduced motion setting: it passes through widths between.
      const widths = new Set<number>();
      await until(() => { widths.add(thumbWidth()); return thumbWidth() === 12 || null; }, 'the hovered thumb 12 px wide', TWEEN_MS + LATE_MS, 10);
      c.ok([...widths].some((x) => x > 2 && x < 12), `the thumb widened at once, without the tween (widths seen: ${[...widths].join(', ')})`);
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

    await c.step('the background image fills the pane to its bottom, below the last row too', async () => {
      const keepOpacity = getSettings().backgroundImageOpacity;
      const magenta: [number, number, number] = [200, 0, 200];
      const file = await writeFile('background-solid.png', await solidPng(magenta));
      updateSetting('backgroundImageOpacity', 100);
      updateSetting('backgroundImagePath', file);
      try {
        await until(() => leaf.container.style.backgroundImage.includes('url(') || null, 'the background image on the pane', 5000, 20);
        await sleep(300);
        const pane = leaf.container.getBoundingClientRect();
        const screen = leaf.container.querySelector('.xterm-screen')!.getBoundingClientRect();
        const track = leaf.container.querySelector('.pane-scroll-bar')?.getBoundingClientRect();
        // Short of its scroll bar, its right outline (2 px) and the window's rounded corner.
        const right = Math.min(pane.right, track && track.width > 0 ? track.left : pane.right) - 12;
        c.note(`the pane's bottom at ${pane.bottom}, its terminal's rows end at ${screen.bottom}`);
        // The pane's last 3 px rows above its focus outline (2 px), below the terminal's last row where it
        // leaves room, on its right half: the prompt is on the left.
        const bottom = await pixelsIn({ x: Math.round(pane.left + pane.width / 2), y: Math.round(pane.bottom - 5), width: Math.round(right - pane.left - pane.width / 2), height: 3 });
        const off = pixelsNot(bottom, magenta, 8);
        c.ok(off === 0, `${off} of ${bottom.width * bottom.height} pixels in the pane's bottom 3 rows (above its outline) are not the image's colour`);
      } finally {
        updateSetting('backgroundImagePath', keep.backgroundImagePath);
        updateSetting('backgroundImageOpacity', keepOpacity);
      }
    });

    for (const image of [false, true]) {
      const over = image ? ', over the background image' : '';
      await c.step(`a wheel scroll up leaves the bottom rows as they were drawn${over}: the mini split draws them as the pane does`, async () => {
        if (image) {
          updateSetting('backgroundImagePath', `${examples()}\\..\\art\\termpaper_icon.png`);
          await until(() => leaf.container.style.backgroundImage.includes('url(') || null, 'the background image on the pane', 5000, 20);
        }
        leaf.terminal.scrollToBottom();
        await until(() => buffer().viewportY === buffer().baseY || null, 'the pane at the bottom', 2000, 10);
        // The prompt is on the last row, so the mini split shows the rows the pane showed there.
        c.ok(buffer().cursorY === leaf.terminal.rows - 1, `the cursor is on row ${buffer().cursorY} of ${leaf.terminal.rows}, not the last`);
        await sleep(300);
        const before = await bottomRows(leaf.container, leaf.terminal.rows);
        await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: middle.x, y: middle.y, deltaX: 0, deltaY: -100, button: 'none', buttons: 0 });
        await until(() => leaf.miniSplit.isOpen || null, 'the mini split to open', 2000, 10);
        await sleep(300);
        const after = await bottomRows(leaf.container, leaf.terminal.rows);
        // The image is painted again for the strip's layer: its scaling may round a pixel a level apart.
        const differ = pixelsDiffering(before, after, image ? 2 : 0);
        c.note(`the three rows above the prompt${over}: ${differ.count} of ${before.width * before.height} pixels differ${image ? ' by more than 2 levels' : ''} after the wheel scrolled the pane back ${differ.where}`);
        c.ok(differ.count === 0, `the rows the mini split took over${over} are drawn differently: ${differ.count} pixels differ ${differ.where}`);
        leaf.terminal.scrollToBottom();
        if (image) updateSetting('backgroundImagePath', keep.backgroundImagePath);
      });
    }

    await c.step('typing while scrolled back goes to the shell through the mini split and leaves the view where it is; wheeling to the bottom closes it', async () => {
      leaf.terminal.scrollToBottom();
      await w.focus(0);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: middle.x, y: middle.y, deltaX: 0, deltaY: -300, button: 'none', buttons: 0 });
      await until(() => leaf.miniSplit.isOpen || null, 'the mini split to open', 2000, 10);
      c.ok(leaf.miniSplit.hasFocus(), "the mini split did not take the pane's keyboard");
      const y = buffer().viewportY;
      await w.input.text('echo minisplit-typed');
      await w.input.key('Enter');
      await w.waitForBuffer(0, /^minisplit-typed$/m);
      await w.prompt(0);
      c.ok(buffer().viewportY === y, `typing moved the scrolled view from line ${y} to ${buffer().viewportY}`);
      c.ok(leaf.miniSplit.isOpen && leaf.miniSplit.hasFocus(), 'the mini split closed, or lost the keyboard, as the shell answered');
      for (let i = 0; i < 60 && leaf.miniSplit.isOpen; i++) {
        await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: middle.x, y: middle.y, deltaX: 0, deltaY: 300, button: 'none', buttons: 0 });
        await sleep(30);
      }
      await until(() => !leaf.miniSplit.isOpen || null, 'the mini split to close at the bottom', 2000, 10);
      c.ok(document.activeElement === leaf.terminal.textarea, 'the pane did not get the keyboard back when the mini split closed');
    });

    await c.step('a full-screen program started from the mini split runs at the pane\'s size, the strip showing its bottom rows and the view above held where it was', async () => {
      // A program on the alternate screen that says the size it was given, then waits for Enter.
      const program = await writeFile('alt-size.py', String.raw`import shutil, sys
sys.stdout.write('\x1b[?1049h\x1b[H')
size = shutil.get_terminal_size()
sys.stdout.write('ALT-SIZE %dx%d\r\n' % (size.columns, size.lines))
sys.stdout.flush()
sys.stdin.readline()
sys.stdout.write('\x1b[?1049l')
sys.stdout.flush()
`);
      leaf.terminal.scrollToBottom();
      await w.focus(0);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: middle.x, y: middle.y, deltaX: 0, deltaY: -300, button: 'none', buttons: 0 });
      await until(() => leaf.miniSplit.isOpen && leaf.miniSplit.hasFocus() || null, 'the mini split to open with the keyboard', 2000, 10);
      const y = buffer().viewportY;
      await sleep(300);
      const viewBefore = await upperRows(leaf.container, leaf.terminal.rows);
      await w.input.text(`python "${program}"`);
      await w.input.key('Enter');
      const said = await until(() => {
        const b = leaf.terminal.buffer.alternate;
        for (let i = 0; i < b.length; i++) {
          const m = b.getLine(i)?.translateToString(true).match(/ALT-SIZE (\d+)x(\d+)/);
          if (m) return m;
        }
        return null;
      }, 'the program on the alternate screen', 15000, 20);
      c.ok(Number(said[1]) === leaf.terminal.cols && Number(said[2]) === leaf.terminal.rows, `the program was given ${said[1]}x${said[2]}, the pane is ${leaf.terminal.cols}x${leaf.terminal.rows}`);
      await sleep(300);
      c.ok(leaf.miniSplit.isOpen && leaf.miniSplit.hasFocus(), 'the mini split closed, or lost the keyboard, as the program started');
      c.ok(leaf.terminal.buffer.normal.viewportY === y, `the scrolled view moved from line ${y} to ${leaf.terminal.buffer.normal.viewportY} as the program started`);
      const held = pixelsDiffering(viewBefore, await upperRows(leaf.container, leaf.terminal.rows));
      c.ok(held.count === 0, `the view above the strip changed as the program started: ${held.count} pixels ${held.where}`);
      // Another tab shown and this one shown again: the held view is still there.
      const thisTab = ctx.tm.activeTab!;
      await newTab(ctx);
      ctx.tm.switchTab(thisTab);
      await sleep(500);
      const shownAgain = pixelsDiffering(viewBefore, await upperRows(leaf.container, leaf.terminal.rows));
      c.ok(shownAgain.count === 0, `the held view changed after a tab switch: ${shownAgain.count} pixels ${shownAgain.where}`);
      await until(() => leaf.miniSplit.hasFocus() || null, 'the mini split to have the keyboard after the tab switch', 2000, 10);
      await w.input.key('Enter');
      await until(() => buffer().type === 'normal' || null, 'the program to leave the alternate screen', 10000, 20);
      await w.prompt(0);
      await sleep(300);
      c.ok(buffer().viewportY === y, `the scrolled view is at line ${buffer().viewportY} after the program, not ${y}`);
      c.ok(leaf.miniSplit.isOpen && leaf.miniSplit.hasFocus(), 'the mini split closed, or lost the keyboard, as the program ended');
      const after = pixelsDiffering(viewBefore, await upperRows(leaf.container, leaf.terminal.rows));
      c.ok(after.count === 0, `the view above the strip changed after the program: ${after.count} pixels ${after.where}`);
      leaf.terminal.scrollToBottom();
      await until(() => !leaf.miniSplit.isOpen || null, 'the mini split to close at the bottom', 2000, 10);
    });

    await c.step('a wheel scroll moves the thumb, and its work is bounded and stops when the wheel stops', async () => {
      leaf.terminal.scrollToBottom();
      await until(() => buffer().viewportY === buffer().baseY || null, 'the pane at the bottom', 2000, 10);
      await sleep(SCROLL_LINGER_MS + 100);
      const topBefore = thumb().getBoundingClientRect().top;
      await cdp('Performance.enable', { timeDomain: 'timeTicks' });
      const metrics = async () => {
        const reply = await cdp<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics');
        return Object.fromEntries(reply.metrics.map((m) => [m.name, m.value])) as Record<string, number>;
      };
      // Every animation frame asked for meanwhile, the page's and xterm's alike.
      let frames = 0;
      const raf = window.requestAnimationFrame;
      window.requestAnimationFrame = (fn) => {
        frames++;
        return raf.call(window, fn);
      };
      try {
        const m0 = await metrics();
        const f0 = frames;
        for (let i = 0; i < 10; i++) {
          await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: middle.x, y: middle.y, deltaX: 0, deltaY: -100, button: 'none', buttons: 0 });
          await sleep(16);
        }
        await until(() => thumb().getBoundingClientRect().top < topBefore - 1 || null, 'the thumb to move up with the wheel', 2000, 10);
        c.ok(buffer().viewportY < buffer().baseY, 'the wheel did not scroll the pane back');
        // Settled: the linger and the last frames.
        await sleep(SCROLL_LINGER_MS + 300);
        const m1 = await metrics();
        const f1 = frames;
        // Idle: nothing scrolls, nothing should run.
        await sleep(1000);
        const m2 = await metrics();
        const f2 = frames;
        const d = (a: Record<string, number>, b: Record<string, number>, k: string) => Math.round(((b[k] ?? 0) - (a[k] ?? 0)) * (k.endsWith('Duration') ? 1000 : 1));
        c.note(`10 wheel turns: ${f1 - f0} frames asked, ${d(m0, m1, 'LayoutCount')} layouts, ${d(m0, m1, 'RecalcStyleCount')} style recalcs, ${d(m0, m1, 'ScriptDuration')} ms script, ${d(m0, m1, 'TaskDuration')} ms tasks; then 1 s idle: ${f2 - f1} frames, ${d(m1, m2, 'LayoutCount')} layouts, ${d(m1, m2, 'RecalcStyleCount')} style recalcs, ${d(m1, m2, 'TaskDuration')} ms tasks`);
        // Each turn: xterm's redraw, the bar's thumb and the mini split's check, a frame or two each; the
        // first turn also opens the mini split (a second terminal, drawn as the pane is).
        c.ok(f1 - f0 <= 8 * 10, `${f1 - f0} animation frames asked for 10 wheel turns`);
        c.ok(d(m0, m1, 'LayoutCount') <= 3 * 10, `${d(m0, m1, 'LayoutCount')} layouts for 10 wheel turns`);
        c.ok(d(m0, m1, 'RecalcStyleCount') <= 4 * 10, `${d(m0, m1, 'RecalcStyleCount')} style recalcs for 10 wheel turns`);
        c.ok(d(m0, m1, 'TaskDuration') <= 25 * 10, `${d(m0, m1, 'TaskDuration')} ms of tasks for 10 wheel turns`);
        c.ok(f2 - f1 <= 2, `${f2 - f1} animation frames asked for in a second with nothing scrolling`);
        c.ok(d(m1, m2, 'LayoutCount') <= 2, `${d(m1, m2, 'LayoutCount')} layouts in a second with nothing scrolling`);
        // The tab's activity glyph takes a frame every 125 ms while output comes, and one quiet frame after it.
        c.ok(d(m1, m2, 'RecalcStyleCount') <= 12, `${d(m1, m2, 'RecalcStyleCount')} style recalcs in a second with nothing scrolling`);
      } finally {
        window.requestAnimationFrame = raf;
        await cdp('Performance.disable').catch(() => {});
      }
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
      c.ok(Math.round(track().getBoundingClientRect().width) === 6 + runOn, `the track is ${track().getBoundingClientRect().width} px wide after the width was set to 6`);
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
    updateSetting('backgroundImagePath', keep.backgroundImagePath);
    leaf.terminal.scrollToBottom();
    await w.run(0, 'cls');
    await w.prompt(0);
  }
  return c.result();
}
