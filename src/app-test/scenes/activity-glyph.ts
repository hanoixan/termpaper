/**
 * activityGlyph: the activity glyph on a pane's bar and on its tab, computed from the screen's text
 * (src/activity-glyph.ts).
 *
 * - A program on the alternate screen, cleared, writes one red "a" (code 97: odd) in the screen's bottom
 *   left cell, and waits: the bar's and the tab's glyph is dot 7 alone, the bottom left (97 + 0 + 0 +
 *   flipflop odd: U+2840 at flipflop 0; at 1, U+2800), the
 *   bar's in the terminal's red, the tab's in the chrome's; it comes a quarter second or so after the
 *   output, at full opacity.
 * - The same in yellow, in yellow. With a red character beside it: red.
 * - The row counter counts the lines scrolled up modulo Hd4, the flipflop turning over at each wrap,
 *   and a clear (cls) does not set them back.
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, sleep, writeFile } from '../app';
import { nth } from '../../bounds';
import { chromeGlyphColours } from '../../chrome';

/** Writes on the alternate screen, cleared: `cells` (ESC sequences and text), then waits for Ctrl+C. */
const program = (cells: string) => `import sys, time
sys.stdout.write('\\x1b[?1049h\\x1b[2J${cells}')
sys.stdout.flush()
try:
    time.sleep(60)
except KeyboardInterrupt:
    pass
finally:
    sys.stdout.write('\\x1b[0m\\x1b[?1049l')
    sys.stdout.flush()
`;

/** The CSS colour `c` as the engine writes it. */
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
  const bar = leaf.header.activity;
  const tab = () => document.querySelector<HTMLElement>('.titlebar-tab.active .tab-activity')!;
  const theme = leaf.terminal.options.theme ?? {};

  const shows = async (name: string, cells: string, colour: 'red' | 'yellow') => {
    const file = await writeFile(`glyph-${name}.py`, program(cells));
    const t0 = performance.now();
    await w.run(0, `python "${file}"`);
    try {
      // The bottom left dot alone, as (97 + 0 + 0 + flipflop) & 1 has it; the other dots have no characters.
      const want = String.fromCodePoint(leaf.glyph.flipflop ? 0x2800 : 0x2840);
      await until(() => (bar.textContent === want && bar.style.color === css(theme[colour] ?? '') ? true : null), `the bar's glyph ${want} in ${colour}`, 10000, 20)
        .catch(() => undefined);
      c.note(`${name}: the bar shows U+${(bar.textContent?.codePointAt(0) ?? 0).toString(16)} in ${bar.style.color} after ${Math.round(performance.now() - t0)} ms (opacity ${bar.style.opacity})`);
      c.ok(bar.textContent === want, `${name}: the bar's glyph is U+${(bar.textContent?.codePointAt(0) ?? 0).toString(16)}, not U+${want.codePointAt(0)!.toString(16)}`);
      c.ok(bar.style.color === css(theme[colour] ?? ''), `${name}: the bar's glyph is ${bar.style.color}, not the terminal's ${colour} ${theme[colour]}`);
      c.ok(tab().textContent === want, `${name}: the tab's glyph is U+${(tab().textContent?.codePointAt(0) ?? 0).toString(16)}, not the pane's`);
      c.ok(tab().style.color === css(chromeGlyphColours()[colour]), `${name}: the tab's glyph is ${tab().style.color}, not the chrome's ${colour}`);
      c.ok(Number(bar.style.opacity) > 0.9, `${name}: the bar's glyph is at opacity ${bar.style.opacity} just after output`);
    } finally {
      await w.input.key('Ctrl+C');
      await w.prompt(0);
    }
  };

  await c.step('one red character in the bottom left cell: its dot alone, in red, on the bar and the tab', async () => {
    await shows('red', '\\x1b[999;1H\\x1b[31ma', 'red');
  });

  await c.step('in yellow: yellow; with a red character as well: red', async () => {
    await shows('yellow', '\\x1b[999;1H\\x1b[33ma', 'yellow');
    // "b" (98, even) beside it in red: the sum stays odd, and the red wins over the yellow.
    await shows('both', '\\x1b[999;1H\\x1b[33ma\\x1b[31mb', 'red');
  });

  await c.step('the row counter counts the lines scrolled up modulo Hd4, the flipflop turning at each wrap; a clear leaves them', async () => {
    const g = leaf.glyph;
    const band = Math.floor(leaf.terminal.rows / 4);
    const before = { counter: g.rowCounter, wraps: g.wraps };
    const n = leaf.terminal.rows * 2;
    await w.run(0, `for /L %i in (1,1,${n}) do @echo glyph line %i`);
    await w.waitForBuffer(0, new RegExp(`^glyph line ${n}$`, 'm'));
    await w.prompt(0);
    const after = { counter: g.rowCounter, wraps: g.wraps };
    // The lines scrolled, from the counter and its wraps: the first lines may fill rows still empty, so
    // at least those past a screenful.
    const scrolled = (after.wraps - before.wraps) * band + after.counter - before.counter;
    c.note(`Hd4 ${band}: the row counter went from ${JSON.stringify(before)} to ${JSON.stringify(after)} for ${n} lines (${scrolled} scrolled)`);
    c.ok(after.counter >= 0 && after.counter < band, `the row counter is ${after.counter}, outside 0..${band - 1}`);
    c.ok(scrolled >= n - leaf.terminal.rows, `${scrolled} lines counted for ${n} lines echoed`);
    c.ok(g.flipflop === (after.wraps & 1), `the flipflop is ${g.flipflop} after ${after.wraps} wraps`);
    await w.run(0, 'cls');
    await w.prompt(0);
    await sleep(300);
    // Not set back: at most the line or two ConPTY's redraw after a clear scrolls.
    const moved = (g.wraps - after.wraps) * band + g.rowCounter - after.counter;
    c.ok(moved >= 0 && moved <= 2, `cls moved the row counter from ${JSON.stringify(after)} to ${JSON.stringify({ counter: g.rowCounter, wraps: g.wraps })}`);
  });

  return c.result();
}
