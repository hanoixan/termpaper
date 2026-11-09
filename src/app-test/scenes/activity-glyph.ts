/**
 * activityGlyph: the activity glyph on a pane's bar and on its tab, computed from the screen's text
 * (src/activity-glyph.ts).
 *
 * - A program on the alternate screen, cleared, writes one red "a" (code 97: odd) in the screen's bottom
 *   left cell, and waits: the bar's and the tab's glyph is U+2840 (dot 7, the bottom left dot alone), the
 *   bar's in the terminal's red, the tab's in the chrome's; it comes a quarter second or so after the
 *   output, at full opacity.
 * - The same in yellow: U+2840 in yellow. With a red character beside it: red.
 * - The row counter counts the lines the buffer scrolls up, and a clear (cls) leaves it as it was.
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
      const want = String.fromCodePoint(0x2840);
      await until(() => (bar.textContent === want && bar.style.color === css(theme[colour] ?? '') ? true : null), `the bar's glyph ${want} in ${colour}`, 10000, 20)
        .catch(() => undefined);
      c.note(`${name}: the bar shows U+${(bar.textContent?.codePointAt(0) ?? 0).toString(16)} in ${bar.style.color} after ${Math.round(performance.now() - t0)} ms (opacity ${bar.style.opacity})`);
      c.ok(bar.textContent === want, `${name}: the bar's glyph is U+${(bar.textContent?.codePointAt(0) ?? 0).toString(16)}, not U+2840`);
      c.ok(bar.style.color === css(theme[colour] ?? ''), `${name}: the bar's glyph is ${bar.style.color}, not the terminal's ${colour} ${theme[colour]}`);
      c.ok(tab().textContent === want, `${name}: the tab's glyph is U+${(tab().textContent?.codePointAt(0) ?? 0).toString(16)}, not the pane's`);
      c.ok(tab().style.color === css(chromeGlyphColours()[colour]), `${name}: the tab's glyph is ${tab().style.color}, not the chrome's ${colour}`);
      c.ok(Number(bar.style.opacity) > 0.9, `${name}: the bar's glyph is at opacity ${bar.style.opacity} just after output`);
    } finally {
      await w.input.key('Ctrl+C');
      await w.prompt(0);
    }
  };

  await c.step('one red character in the bottom left cell: U+2840 in red, on the bar and the tab', async () => {
    await shows('red', '\\x1b[999;1H\\x1b[31ma', 'red');
  });

  await c.step('in yellow: yellow; with a red character as well: red', async () => {
    await shows('yellow', '\\x1b[999;1H\\x1b[33ma', 'yellow');
    // "b" (98, even) beside it in red: the sum stays odd, and the red wins over the yellow.
    await shows('both', '\\x1b[999;1H\\x1b[33ma\\x1b[31mb', 'red');
  });

  await c.step('the row counter counts the lines scrolled up, and a clear leaves it', async () => {
    const before = leaf.glyph.rowCounter;
    const n = leaf.terminal.rows * 2;
    await w.run(0, `for /L %i in (1,1,${n}) do @echo glyph line %i`);
    await w.waitForBuffer(0, new RegExp(`^glyph line ${n}$`, 'm'));
    await w.prompt(0);
    const after = leaf.glyph.rowCounter;
    c.note(`the row counter went from ${before} to ${after} for ${n} lines`);
    // The first lines may fill rows still empty: at least the lines past a screenful scroll.
    c.ok(after - before >= n - leaf.terminal.rows, `the row counter went up ${after - before} for ${n} lines echoed`);
    await w.run(0, 'cls');
    await w.prompt(0);
    await sleep(300);
    c.ok(leaf.glyph.rowCounter - after <= 2, `cls moved the row counter from ${after} to ${leaf.glyph.rowCounter}`);
  });

  return c.result();
}
