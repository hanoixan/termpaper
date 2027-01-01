/**
 * settingsPanel: the Settings panel with trusted mouse and keyboard input.
 *
 * - Its settings scroll under its header, which stays where it is.
 * - A slider dragged fast, one way and back, follows the pointer to the end;
 *   after the release, moves (with or without the button held) change nothing,
 *   and the next slider pressed is the one that moves.
 * - A double click on a slider gives it its default (the preview above it keeps its height as the size changes).
 * - Its search, typed, shows only the settings it finds ("color" finds the colors), a divider between
 *   sections; Esc ends the typing, and a second Esc clears it, the panel staying open.
 * - It takes the keyboard as it opens; its X and Esc close it and give the keyboard back to the pane
 *   that had it, and that Esc never reaches the shell.
 * - A press of the left, middle or right button outside it closes it, and the
 *   press goes on: a right click on a pane reaches the pane (its terminal's: no menu shows).
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, SETTLE, sleep } from '../app';
import { getSettings, updateSetting } from '../../settings';
import { hidePaneMenu } from '../../pane-menu';
import { nth } from '../../bounds';
import type { Point } from '../../harness/input';

const panelOpen = () => !!document.querySelector('.settings-panel-open');

function sliderOf(label: string): HTMLInputElement {
  const lbl = [...document.querySelectorAll('.settings-panel .settings-label')].find((e) => e.textContent === label);
  const input = lbl?.closest('.settings-block')?.querySelector<HTMLInputElement>('input[type="range"]');
  if (!input) throw new Error(`no slider "${label}"`);
  return input;
}

/** The point on `input`'s track at `share` of the way (0 to 1). */
function along(input: HTMLInputElement, share: number): Point {
  const r = input.getBoundingClientRect();
  return { x: r.left + 6 + share * (r.width - 12), y: r.top + r.height / 2 };
}

export async function settingsPanel(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('settingsPanel');
  const w = ctx.main;
  const input = w.input;
  const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
  const keep = { ...getSettings() };
  const terminalHasKeyboard = () => document.activeElement === leaf.terminal.textarea;
  try {
    await w.prompt(0);
    await w.focus(0);
    const open = async () => {
      await input.click('#titlebar-settings');
      await until(() => panelOpen(), 'the Settings panel open', 5000, 50);
      // The panel's slide (0.2 s), so points are where they will stay.
      await sleep(300);
    };

    await c.step('the header stays while the settings scroll', async () => {
      await open();
      c.ok(!!document.activeElement?.closest('.settings-panel'), 'the panel did not take the keyboard as it opened');
      const panel = document.querySelector<HTMLElement>('.settings-panel')!;
      const header = panel.querySelector<HTMLElement>('.settings-header')!;
      const body = panel.querySelector<HTMLElement>('.settings-body')!;
      const top = header.getBoundingClientRect().top;
      body.scrollTop = body.scrollHeight;
      await sleep(SETTLE.nothingHappens);
      c.ok(body.scrollTop > 0, 'the settings did not scroll');
      c.ok(header.getBoundingClientRect().top === top && panel.scrollTop === 0, 'the header scrolled with the settings');
      body.scrollTop = 0;
    });

    await c.step('a slider follows a fast drag each way, and stops at the release', async () => {
      const size = sliderOf('Font size');
      size.scrollIntoView({ block: 'center' });
      const before = getSettings().fontSize;
      const p = await input.press(along(size, 0.5));
      // Fast, far past the end, back the other way past the start and off the slider, then to three quarters.
      await input.moveTo(along(size, 1.4));
      await input.moveTo({ x: along(size, -0.5).x, y: p.y + 40 });
      const end = along(size, 0.75);
      await input.moveTo(end);
      await input.release(end);
      const threeQuarters = 8 + Math.round(0.75 * 24);
      c.ok(getSettings().fontSize === threeQuarters, `the drag ended at font size ${getSettings().fontSize}, not ${threeQuarters} (from ${before})`);
      // After the release: moves held or not change nothing.
      await input.moveTo(along(size, 0.9), false);
      await input.moveTo(along(size, 0.1), false);
      await sleep(SETTLE.nothingHappens);
      c.ok(getSettings().fontSize === threeQuarters, `a move after the release changed the font size to ${getSettings().fontSize}`);
      // The next slider pressed moves, not this one.
      const padding = sliderOf('Terminal padding');
      await input.drag(along(padding, 0.5), along(padding, 0.75));
      c.ok(getSettings().fontSize === threeQuarters, 'dragging another slider moved the one before');
      c.ok(getSettings().terminalPadding === 24, `Terminal padding dragged to ${getSettings().terminalPadding}, not 24`);
    });

    await c.step('a double click gives a slider its default', async () => {
      await input.click(sliderOf('Font size'), { count: 2 });
      await until(() => getSettings().fontSize === 14, 'font size 14 after the double click', 3000, 50);
      await input.click(sliderOf('Terminal padding'), { count: 2 });
      await until(() => getSettings().terminalPadding === 8, 'terminal padding 8 after the double click', 3000, 50);
      c.ok(sliderOf('Font size').value === '14', `the slider shows ${sliderOf('Font size').value}`);
    });

    await c.step('the search shows what it finds, by a synonym too, and Esc clears it', async () => {
      const search = document.querySelector<HTMLInputElement>('.settings-panel .settings-search')!;
      const shownLabels = () => [...document.querySelectorAll<HTMLElement>('.settings-panel [data-search-label]')]
        .filter((el) => el.getClientRects().length > 0).map((el) => el.dataset.searchLabel);
      const dividers = () => [...document.querySelectorAll<HTMLElement>('.settings-panel .settings-separator')].filter((el) => el.getClientRects().length > 0).length;
      const all = shownLabels().length;
      await input.click(search);
      await input.type('color');
      await until(() => shownLabels().length < all || null, 'the search to leave settings out', 3000, 50);
      const found = shownLabels();
      c.note(`"color" finds ${JSON.stringify(found)}, ${dividers()} divider(s)`);
      c.ok(found.includes('Background color') && found.includes('Window chrome color') && !found.includes('Font size'), `"color" found ${JSON.stringify(found)}`);
      // A divider between each two sections it found in (Colors, Tabs, Window).
      const sections = new Set([...document.querySelectorAll<HTMLElement>('.settings-panel [data-search-label]')]
        .filter((el) => el.getClientRects().length > 0).map((el) => el.closest<HTMLElement>('.settings-group')?.dataset.section));
      c.ok(sections.size >= 2 && dividers() === sections.size - 1, `${dividers()} dividers between what "color" found in ${sections.size} sections (${[...sections].join(', ')})`);
      // Typing in the search, Esc ends the typing first, the phrase kept (settings-keynav.ts); the next clears it.
      await input.key('Escape');
      await until(() => (search.dataset.keynav === 'selected' && document.activeElement === search) || null, 'the search selected after the first Esc', 3000, 50);
      c.ok(search.value === 'color' && panelOpen(), 'the first Esc in the search cleared the phrase, or closed the panel');
      await input.key('Escape');
      await until(() => shownLabels().length === all || null, 'every setting again after the second Esc', 3000, 50);
      c.ok(panelOpen() && search.value === '', 'Esc in the search with a phrase closed the panel, or left the phrase');
    });

    await c.step('Esc that closes the panel never reaches the shell', async () => {
      // A command typed but not run: cmd clears the line at an Esc.
      await input.key('Escape');
      await until(() => !panelOpen(), 'the panel closed by Esc', 3000, 50);
      await w.focus(0);
      await input.text('echo TPKEPT');
      await open();
      await input.key('Escape');
      await until(() => !panelOpen(), 'the panel closed by Esc', 3000, 50);
      await until(() => terminalHasKeyboard(), 'the pane\'s keyboard back after Esc', 3000, 50);
      await input.key('Enter');
      await w.waitForBuffer(0, /^TPKEPT$/m, 10000, 'the typed command run after the Esc (the Esc reached the shell)');
      await w.prompt(0);
      await open();
    });

    await c.step('Esc and the X give the keyboard back to the pane', async () => {
      await input.key('Escape');
      await until(() => !panelOpen(), 'the panel closed by Esc', 3000, 50);
      await until(() => terminalHasKeyboard(), 'the pane\'s keyboard back after Esc', 3000, 50);
      await open();
      // In view first: a press where it is not (below the panel's fold) is a press outside, which closes it.
      sliderOf('Font size').scrollIntoView({ block: 'center' });
      await input.click(sliderOf('Font size'));
      c.ok(panelOpen(), 'the click on the Font size slider closed the panel');
      await input.click('.settings-close');
      await until(() => !panelOpen(), 'the panel closed by its X', 3000, 50);
      await until(() => terminalHasKeyboard(), 'the pane\'s keyboard back after the X', 3000, 50);
      await input.click(sliderOf('Font size'), { count: 2 });
    });

    await c.step('a press of any button outside closes it, and goes on', async () => {
      const r = leaf.container.getBoundingClientRect();
      const inPane: Point = { x: r.left + 40, y: r.top + r.height / 2 };
      for (const button of ['left', 'middle', 'right'] as const) {
        await open();
        await input.click(sliderOf('Font size'), { count: 2 });
        let reached = 0;
        const count = (e: Event) => { if (e.target instanceof Node && leaf.container.contains(e.target)) reached++; };
        window.addEventListener('contextmenu', count, true);
        try {
          await input.click(inPane, { button });
          await until(() => !panelOpen(), `the panel closed by a ${button} press on the pane`, 3000, 50);
          if (button === 'left') await until(() => terminalHasKeyboard(), 'the clicked pane with the keyboard', 3000, 50);
          if (button === 'right') {
            await until(() => reached > 0 || null, 'the right click to reach the pane', 3000, 50);
            await sleep(SETTLE.menu);
            const menu = document.querySelector<HTMLElement>('.split-context-menu:not(.termpaper-field-menu)');
            c.ok(!menu || menu.style.display === 'none', 'a right click on the pane opened the pane menu');
          }
        } finally {
          window.removeEventListener('contextmenu', count, true);
        }
      }
    });
  } finally {
    hidePaneMenu();
    if (panelOpen()) document.getElementById('titlebar-settings')?.click();
    for (const key of ['fontSize', 'terminalPadding'] as const) if (getSettings()[key] !== keep[key]) updateSetting(key, keep[key]);
  }
  return c.result();
}
