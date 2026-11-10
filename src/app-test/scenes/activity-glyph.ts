/**
 * activityGlyph: the activity glyph on a pane's bar and on its tab, version 2: where the pane's screen
 * changed (src/activity-glyph.ts, src/screen-summary.ts).
 *
 * - A program clears the alternate screen, waits more than a frame, then writes one red "a" in the
 *   screen's bottom left cell, and waits: once quiet, the bar's and the tab's glyph is the last changed
 *   frame's dots alone, the bottom left cell's (dot 7, U+2840), the bar's in the terminal's red, the
 *   tab's in the title bar's.
 * - The same in yellow, in yellow. With a red character beside it in the same cell: red.
 * - While output keeps coming the glyph moves: two frames a frame apart show different patterns (the
 *   checkerboard turns with the flipflop).
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, writeFile } from '../app';
import { nth } from '../../bounds';
import { chromeGlyphColours } from '../../chrome';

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
  const want = String.fromCodePoint(0x2840);
  const code = (el: HTMLElement) => `U+${(el.textContent?.codePointAt(0) ?? 0).toString(16)}`;

  const shows = async (name: string, cells: string, colour: 'red' | 'yellow') => {
    const file = await writeFile(`glyph-${name}.py`, program(cells));
    await w.run(0, `python "${file}"`);
    try {
      await until(() => (bar.textContent === want && bar.style.color === css(theme[colour] ?? '') ? true : null), `the bar's glyph ${want} in ${colour}`, 10000, 20)
        .catch(() => undefined);
      c.note(`${name}: the bar shows ${code(bar)} in ${bar.style.color}`);
      c.ok(bar.textContent === want, `${name}: the bar's glyph is ${code(bar)}, not U+2840`);
      c.ok(bar.style.color === css(theme[colour] ?? ''), `${name}: the bar's glyph is ${bar.style.color}, not the terminal's ${colour} ${theme[colour]}`);
      c.ok(tab().textContent === want, `${name}: the tab's glyph is ${code(tab())}, not the pane's`);
      c.ok(tab().style.color === css(chromeGlyphColours()[colour]), `${name}: the tab's glyph is ${tab().style.color}, not the title bar's ${colour}`);
    } finally {
      await w.input.key('Ctrl+C');
      await w.prompt(0);
    }
  };

  await c.step('one red character in the bottom left cell, alone changed: its dot alone, in red, on the bar and the tab', async () => {
    await shows('red', '\\x1b[999;1H\\x1b[31ma', 'red');
  });

  await c.step('in yellow: yellow; with a red character beside it: red', async () => {
    await shows('yellow', '\\x1b[999;1H\\x1b[33ma', 'yellow');
    await shows('both', '\\x1b[999;1H\\x1b[33ma\\x1b[31mb', 'red');
  });

  await c.step('output that keeps coming keeps the glyph moving', async () => {
    const file = await writeFile('glyph-stream.py', STREAM);
    const seen = new Set<string>();
    const watch = new MutationObserver(() => seen.add(bar.textContent ?? ''));
    watch.observe(bar, { childList: true, characterData: true, subtree: true });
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

  return c.result();
}
