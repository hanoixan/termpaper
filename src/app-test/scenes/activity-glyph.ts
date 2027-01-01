/**
 * activityGlyph: the activity glyph on a tab, version 3: where the tab's panes changed, over all of them
 * (src/activity-glyph.ts, src/screen-summary.ts); the pane bar's change time in the glyph's old place.
 *
 * - A program clears the alternate screen, waits more than a frame, then writes one red "a" in the
 *   screen's bottom left cell, and waits: once quiet, the tab's glyph has a dot for each cell with text,
 *   the bottom left cell's alone (dot 7, U+2840), in the title bar's red.
 * - The same in yellow, in yellow. With a red character beside it in the same cell: red.
 * - While output keeps coming the glyph moves: two frames a frame apart show different patterns (the
 *   checkerboard turns with the flipflop).
 * - With Show Time Last Modified on (off by default), the pane bar shows the time its pane last changed
 *   (h:mm am/pm), and nothing with it off; no glyph of its own.
 * - A resize compares the cells as usual: never all 8 dots for text that did not move.
 * - The glyph sits in the corner of a tab not selected, where its close button is; the selected tab shows its
 *   close button there, and no glyph.
 * - Two panes side by side: the right pane's bottom left cell lights the tab's bottom right dot, beside
 *   the left pane's prompt in the top left (U+2881): every cell with still text has its dot.
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, newTab, sleep, split, writeFile } from '../app';
import { defaultSetting, getSettings, updateSetting } from '../../settings';
import { nth } from '../../bounds';
import { chromeGlyphColors } from '../../chrome';
import { glyphsSettled } from '../../activity-glyph';
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';

/** Clears the alternate screen, waits, writes `cells` (ESC sequences and text), then waits for Ctrl+C. */
const program = (cells: string) => `import sys, time
sys.stdout.write('\\x1b[?1049h\\x1b[2J')
sys.stdout.flush()
time.sleep(0.6)
sys.stdout.write('${cells}')
sys.stdout.flush()
try:
    time.sleep(60)
except KeyboardInterrupt:
    pass
finally:
    sys.stdout.write('\\x1b[0m\\x1b[?1049l')
    sys.stdout.flush()
`;

/** Writes a line every 50 ms for 2 s: output that keeps coming. */
const STREAM = `import sys, time
for i in range(40):
    print('stream line %d' % i, flush=True)
    time.sleep(0.05)
`;

/** The CSS color `c` as the engine writes it. */
function css(c: string): string {
  const probe = document.createElement('span');
  probe.style.color = c;
  return probe.style.color;
}

export async function activityGlyph(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('activityGlyph');
  const w = ctx.main;
  const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
  const leaf = nth(tree.getAllLeaves(), 0);
  const tab = () => document.querySelector<HTMLElement>('.titlebar-tab.active .tab-activity')!;
  const code = (el: HTMLElement) => `U+${(el.textContent?.codePointAt(0) ?? 0).toString(16)}`;

  /** Runs `cells` in pane `pane`, and checks the tab's glyph is `glyph` in `color` once quiet. */
  const shows = async (name: string, cells: string, color: 'red' | 'yellow', glyph = 0x2840, pane = 0) => {
    const want = String.fromCodePoint(glyph);
    const file = await writeFile(`glyph-${name}.py`, program(cells));
    await w.run(pane, `python "${file}"`);
    try {
      const colorWanted = css(chromeGlyphColors()[color]);
      await until(() => (tab().textContent === want && tab().style.color === colorWanted ? true : null), `the tab's glyph ${want} in ${color}`, 10000, 20)
        .catch(() => undefined);
      c.note(`${name}: the tab shows ${code(tab())} in ${tab().style.color}`);
      c.ok(tab().textContent === want, `${name}: the tab's glyph is ${code(tab())}, not U+${glyph.toString(16)}`);
      c.ok(tab().style.color === colorWanted, `${name}: the tab's glyph is ${tab().style.color}, not the title bar's ${color}`);
    } finally {
      await w.input.key('Ctrl+C');
      await w.prompt(pane);
    }
  };

  await c.step('one red character in the bottom left cell, alone changed: its dot alone, in red, on the tab', async () => {
    await shows('red', '\x1b[999;1H\x1b[31ma', 'red');
  });

  await c.step('in yellow: yellow; with a red character beside it: red', async () => {
    await shows('yellow', '\x1b[999;1H\x1b[33ma', 'yellow');
    await shows('both', '\x1b[999;1H\x1b[33ma\x1b[31mb', 'red');
  });

  await c.step('output that keeps coming keeps the glyph moving', async () => {
    const file = await writeFile('glyph-stream.py', STREAM);
    const seen = new Set<string>();
    const watch = new MutationObserver(() => seen.add(tab().textContent ?? ''));
    watch.observe(tab(), { childList: true, characterData: true, subtree: true });
    try {
      await w.run(0, `python "${file}"`);
      await w.waitForBuffer(0, /^stream line 39$/m, 10000);
      await w.prompt(0);
    } finally {
      watch.disconnect();
    }
    c.note(`${seen.size} glyphs while it streamed`);
    c.ok(seen.size >= 3, `the glyph took ${seen.size} patterns over 2 s of output`);
  });

  await c.step('the pane bar shows when its pane last changed with Show Time Last Modified (off by default), and nothing with it off', async () => {
    const time = leaf.header.time;
    const was = getSettings().paneShowsTimeModified;
    c.ok(defaultSetting('paneShowsTimeModified') === false, 'Show Time Last Modified is not off by default');
    const box = () => [...document.querySelectorAll<HTMLInputElement>('.settings-panel input[type="checkbox"]')]
      .find((i) => i.parentElement?.textContent?.includes('Show Time Last Modified'));
    c.ok(!!box(), 'Settings has no Show Time Last Modified box');
    updateSetting('paneShowsTimeModified', true);
    try {
      c.ok(!!box()?.checked, 'Settings\' Show Time Last Modified box is not ticked with it on');
      c.ok(/^\d{1,2}:\d{2}(am|pm)$/.test(time.textContent ?? ''), `the bar's time reads "${time.textContent}"`);
      c.ok(!time.hidden && time.getClientRects().length > 0, 'the bar\'s time is not shown');
      c.ok(!leaf.header.el.querySelector('.pane-header-activity'), 'the bar still has a glyph');
      updateSetting('paneShowsTimeModified', false);
      c.ok(time.hidden, 'the bar\'s time is shown with the setting off');
    } finally {
      updateSetting('paneShowsTimeModified', was);
    }
  });

  await c.step('a resize compares as usual: the screen\'s text where it was lights nothing, never all 8 dots', async () => {
    await w.run(0, 'cls');
    await w.prompt(0);
    await until(() => (glyphsSettled() ? true : null), 'the glyph to settle', 5000, 20);
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    const size = (await win.innerSize()).toLogical(scale);
    try {
      await win.setSize(new LogicalSize(size.width - 60, size.height - 40));
      await until(() => (glyphsSettled() ? true : null), 'the glyph to settle after the resize', 5000, 20);
      c.note(`after a resize: the tab shows ${code(tab())}`);
      c.ok(tab().textContent !== String.fromCodePoint(0x28ff), 'a resize lit all 8 dots');
    } finally {
      await win.setSize(new LogicalSize(size.width, size.height));
    }
  });

  await c.step('two panes side by side: a change in the right one lights the right half of the tab\'s glyph', async () => {
    const right = await split(ctx, 0, 'vertical');
    // The split's own change settles first.
    await sleep(600);
    // The right pane's bottom left cell: in the right column of the tab's grid, its bottom row (dot 8);
    // the left pane's prompt (its top row, after the cls above) still lights its cell (dot 1).
    await shows('right', '\x1b[999;1H\x1b[31ma', 'red', 0x2881, right);
  });

  await c.step('the glyph shows in the corner of a tab not selected, the close button\'s place; the selected tab\'s corner has its close button', async () => {
    const first = ctx.tm.activeTab!;
    await newTab(ctx);
    const second = ctx.tm.activeTab!;
    try {
      const seen = (el: Element | null | undefined) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0';
      const corner = (id: string) => ctx.tm.tabElementOf(id)!.querySelector<HTMLElement>('.tab-corner')!;
      const glyph = corner(first).querySelector('.tab-status-activity');
      const close = corner(first).querySelector('.tab-close')!;
      c.ok(seen(glyph), 'the tab not selected shows no glyph');
      c.ok(!seen(close), 'the tab not selected shows its close button while the mouse is not on it');
      const g = glyph!.getBoundingClientRect();
      const x = close.getBoundingClientRect();
      c.ok(Math.abs(g.left - x.left) < 0.6 && Math.abs(g.width - x.width) < 0.6, `the glyph ${JSON.stringify(g)} is not in the close button's place ${JSON.stringify(x)}`);
      c.ok(!seen(corner(second).querySelector('.tab-status-activity')), 'the selected tab shows its glyph');
      // It fades in (0.1 s, titlebar.css): read at once, a busy runner saw the fade's first frame, opacity 0.
      const shown = await until(() => seen(corner(second).querySelector('.tab-close')) || null, 'the close button', 1000, 20).catch(() => false);
      c.ok(shown, 'the selected tab shows no close button');
      c.ok(!ctx.tm.tabElementOf(first)!.querySelector('.tab-text .tab-activity'), 'the glyph is still beside the title');
    } finally {
      await ctx.tm.closeTab(second);
      ctx.tm.switchTab(first);
    }
  });

  return c.result();
}
