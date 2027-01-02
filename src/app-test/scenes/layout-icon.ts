/**
 * layoutIcon: a tab's layout icon (src/tab-layout-icon.ts), which took the shell icon's place and the
 * activity glyph's job (2027-01-02), and the pane bar's shell icon.
 *
 * - The tab's icon has one box, in the color of its pane's shell icon (the bar's icon, sampled:
 *   shell-color.ts), and the pane's bar shows that shell's icon left of its title.
 * - Split side by side: two boxes, the new pane's to the right, each in its shell's color.
 * - Output in a pane flips its box's color within the blink's 250 ms (read within 1 s on a busy runner).
 * - With Show tab activity off, output flips nothing; on again, it blinks again.
 * - The split closed: one box again.
 * - With Show Time Last Modified on (off by default), the pane bar shows the time its pane last changed.
 * - The activity glyph is off: a tab not selected shows nothing in its corner until hovered.
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, newTab, sleep, split } from '../app';
import { defaultSetting, getSettings, updateSetting } from '../../settings';
import { nth } from '../../bounds';
import { shellIconColor } from '../../shell-color';

/** The CSS color `c` as the engine writes it. */
function css(c: string): string {
  const probe = document.createElement('span');
  probe.style.color = c;
  return probe.style.color;
}

export async function layoutIcon(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('layoutIcon');
  const w = ctx.main;
  const tree = () => ctx.tm.treeOf(ctx.tm.activeTab!)!;
  const icon = () => document.querySelector<HTMLElement>('.titlebar-tab.active .tab-layout-icon');
  const boxes = () => [...(icon()?.querySelectorAll<HTMLElement>('.tab-layout-pane') ?? [])];
  const boxOf = (pane: number) => icon()?.querySelector<HTMLElement>(`[data-pane-id="${nth(tree().getAllLeaves(), pane).paneId}"]`) ?? null;
  /** Pane `pane`'s shell color, from its bar's icon. */
  const shellColor = async (pane: number) => css(await shellIconColor(nth(tree().getAllLeaves(), pane).header.icon.getAttribute('src') ?? ''));
  /** Waits for pane `pane`'s box to show its shell's color; whether it did. */
  const inShellColor = async (pane: number) => {
    const want = await shellColor(pane);
    return until(() => (boxOf(pane)?.style.backgroundColor === want ? true : null), `pane ${pane}'s box in ${want}`, 3000, 20).catch(() => false);
  };
  /** Runs a command in pane `pane` and waits for its box to change color; how long it took, or null. */
  const flipAfterOutput = async (pane: number, within: number): Promise<number | null> => {
    const box = boxOf(pane)!;
    const before = box.style.backgroundColor;
    const start = performance.now();
    await w.run(pane, 'echo layout icon blink');
    const changed = await until(() => (box.style.backgroundColor !== before ? true : null), 'the box to flip', within, 10).catch(() => false);
    return changed ? Math.round(performance.now() - start) : null;
  };

  await c.step("the tab's icon has one box in its pane's shell's color; the pane's bar shows the shell's icon before its title", async () => {
    c.ok(!!icon(), 'the selected tab has no layout icon');
    c.ok(icon()?.parentElement?.firstElementChild === icon(), 'the layout icon is not the tab\'s first child');
    c.ok(!document.querySelector('.titlebar-tab .tab-shell-icon'), 'a tab still shows a shell icon');
    c.ok(boxes().length === 1, `the layout icon has ${boxes().length} boxes for one pane`);
    const bar = nth(tree().getAllLeaves(), 0).header;
    c.ok(bar.el.firstElementChild === bar.icon && bar.icon.nextElementSibling === bar.title, 'the bar\'s shell icon is not before its title');
    c.ok(!!bar.icon.getAttribute('src') && bar.icon.getClientRects().length > 0, 'the bar\'s shell icon is not shown');
    c.ok(await inShellColor(0), `the box is ${boxOf(0)?.style.backgroundColor}, not its shell's ${await shellColor(0)}`);
    const border = icon() ? getComputedStyle(icon()!) : null;
    c.ok(border?.borderTopColor === 'rgb(255, 255, 255)' && border.borderTopWidth === '1px', `the icon's border is ${border?.borderTopWidth} ${border?.borderTopColor}`);
  });

  let right = -1;
  await c.step('split side by side: two boxes, the new one to the right, each in its shell\'s color', async () => {
    right = await split(ctx, 0, 'vertical');
    await until(() => (boxes().length === 2 ? true : null), 'two boxes', 3000, 20).catch(() => undefined);
    c.ok(boxes().length === 2, `the layout icon has ${boxes().length} boxes for two panes`);
    const l = boxOf(0)?.getBoundingClientRect();
    const r = boxOf(right)?.getBoundingClientRect();
    c.note(`left ${JSON.stringify(l)}, right ${JSON.stringify(r)}`);
    c.ok(!!l && !!r && l.right <= r.left && Math.abs(l.top - r.top) < 0.6, 'the two boxes are not side by side with a gap');
    c.ok(await inShellColor(right), `the new box is ${boxOf(right)?.style.backgroundColor}, not its shell's ${await shellColor(right)}`);
  });

  await c.step('output in a pane flips its box\'s color within the blink (250 ms; 1 s on a busy runner)', async () => {
    await sleep(600);
    const took = await flipAfterOutput(0, 1000);
    c.note(`flipped ${took} ms after the command was sent`);
    c.ok(took !== null, 'output did not flip the pane\'s box');
    await w.prompt(0);
  });

  await c.step('with Show tab activity off, output flips nothing; on again, it blinks', async () => {
    const was = getSettings().showTabActivity;
    updateSetting('showTabActivity', false);
    try {
      c.ok(await inShellColor(0), 'turning Show tab activity off did not put the box back to its shell\'s color');
      const took = await flipAfterOutput(0, 800);
      c.ok(took === null, `the box flipped ${took} ms after output with Show tab activity off`);
      await w.prompt(0);
    } finally {
      updateSetting('showTabActivity', was);
    }
    await sleep(300);
    c.ok((await flipAfterOutput(0, 1000)) !== null, 'output did not flip the box with Show tab activity on again');
    await w.prompt(0);
  });

  await c.step('the split closed: one box again', async () => {
    tree().closePane(nth(tree().getAllLeaves(), right));
    await until(() => (boxes().length === 1 ? true : null), 'one box', 3000, 20).catch(() => undefined);
    c.ok(boxes().length === 1, `the layout icon has ${boxes().length} boxes after the split closed`);
  });

  await c.step('the pane bar shows when its pane last changed with Show Time Last Modified (off by default), and nothing with it off', async () => {
    const leaf = nth(tree().getAllLeaves(), 0);
    const time = leaf.header.time;
    const was = getSettings().paneShowsTimeModified;
    c.ok(defaultSetting('paneShowsTimeModified') === false, 'Show Time Last Modified is not off by default');
    updateSetting('paneShowsTimeModified', true);
    try {
      c.ok(/^\d{1,2}:\d{2}(am|pm)$/.test(time.textContent ?? ''), `the bar's time reads "${time.textContent}"`);
      c.ok(!time.hidden && time.getClientRects().length > 0, 'the bar\'s time is not shown');
      updateSetting('paneShowsTimeModified', false);
      c.ok(time.hidden, 'the bar\'s time is shown with the setting off');
    } finally {
      updateSetting('paneShowsTimeModified', was);
    }
  });

  await c.step('the activity glyph is off: a tab not selected shows nothing in its corner, its layout icon as the selected one', async () => {
    const first = ctx.tm.activeTab!;
    await newTab(ctx);
    const second = ctx.tm.activeTab!;
    try {
      const seen = (el: Element | null | undefined) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0';
      const corner = ctx.tm.tabElementOf(first)!.querySelector<HTMLElement>('.tab-corner')!;
      c.ok(!seen(corner.querySelector('.tab-status-activity')), 'the tab not selected shows its activity glyph');
      c.ok(!seen(corner.querySelector('.tab-close')), 'the tab not selected shows its close button while the mouse is not on it');
      c.ok(seen(ctx.tm.tabElementOf(first)!.querySelector('.tab-layout-icon')), 'the tab not selected shows no layout icon');
    } finally {
      await ctx.tm.closeTab(second);
      ctx.tm.switchTab(first);
    }
  });

  return c.result();
}
