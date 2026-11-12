/**
 * Output under load (sub-project D backlog, from the freezes and rendering
 * audits): typing in one pane while another floods, a divider dragged during
 * output, a minimized window keeping pace with a build, a file holding an
 * unterminated protocol message, and many tabs against the WebGL budget.
 */
import type { SceneResult } from '../../harness/runner';
import type { ViewLeaf } from '../../split-view';
import { MAX_LIVE_CONTEXTS } from '../../pane-renderer';
import { centerOf } from '../../harness/events';
import { cdp, show, SW } from '../../harness/input';
import { paneHeadersDrawn } from '../../pane-header';
import { until } from '../../harness/wait';
import { invoke } from '../../invoke';
import { Checks, Ctx, MAIN_BOUNDS, newTab, split, writeFile } from '../app';
import { nth } from '../../bounds';

const FLOOD = 'python -u -c "while 1: print(\'y\' * 79)"';
const leavesOf = (ctx: Ctx): ViewLeaf[] => ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves();
const median = (xs: number[]) => nth([...xs].sort((a, b) => a - b), Math.floor(xs.length / 2));
/** The active tab's first two panes. */
const twoLeaves = (ctx: Ctx): [ViewLeaf, ViewLeaf] => {
  const leaves = leavesOf(ctx);
  return [nth(leaves, 0), nth(leaves, 1)];
};

/** The echo latency bounds while another pane floods (see typingDuringFlood). */
const FLOOD_MEDIAN_BOUND_MS = 1000;
const FLOOD_WORST_BOUND_MS = 2500;

/** Typed echo latency in one pane while another pane floods output. */
export async function typingDuringFlood(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('typingDuringFlood');
  await newTab(ctx);
  await split(ctx, 0, 'vertical');
  const w = ctx.main;
  /** Each key's time from being sent to its echo in pane 1's buffer. */
  const echoTimes = async (typed: string): Promise<number[]> => {
    await w.focus(1);
    const times: number[] = [];
    for (let i = 0; i < typed.length; i++) {
      const t0 = performance.now();
      await w.input.text(typed.charAt(i));
      const ok = await c.step(`"${typed.slice(0, i + 1)}" echoes`, () =>
        until(async () => (await w.text(1)).trimEnd().endsWith(typed.slice(0, i + 1).trimEnd()), 'the echo', 5000, 5));
      if (!ok) break;
      times.push(performance.now() - t0);
    }
    return times;
  };
  const quiet = await echoTimes('rem quiet');
  await w.input.key('Escape');
  await w.run(0, FLOOD);
  await c.step('the flood starts', () => w.waitForBuffer(0, /^y{79}$/m, 15000));
  const typed = 'echo latency';
  const latencies = await echoTimes(typed);
  if (latencies.length && quiet.length) {
    const med = median(latencies);
    const max = Math.max(...latencies);
    c.note(`echo latency per key: ${Math.round(median(quiet))} ms median with nothing running; while pane 0 floods ` +
      `${Math.round(med)} ms median, ${Math.round(max)} ms max (${latencies.map(Math.round).join(' ')})`);
    // Measured over 15 runs on the development machine: median 150-345 ms, worst key 190-880 ms. The bounds
    // sit about three times above that, so they fail on a stall, not on a busy moment.
    c.ok(med <= FLOOD_MEDIAN_BOUND_MS, `median echo latency ${Math.round(med)} ms is over ${FLOOD_MEDIAN_BOUND_MS} ms`);
    c.ok(max <= FLOOD_WORST_BOUND_MS, `an echo took ${Math.round(max)} ms (over ${FLOOD_WORST_BOUND_MS} ms)`);
  }
  await w.input.key('Enter');
  await c.step('the typed command runs', () => w.waitForBuffer(1, /^latency$/m, 10000));
  await w.focus(0);
  await w.input.key('Ctrl+C');
  await c.step('the flood stops on Ctrl+C', () => w.prompt(0, 15000));
  return c.result();
}

/** A divider dragged while its pane floods: the panes resize, the pty follows, output goes on. */
export async function dividerDuringOutput(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('dividerDuringOutput');
  await newTab(ctx);
  await split(ctx, 0, 'vertical');
  const w = ctx.main;
  const [a, b] = twoLeaves(ctx);
  await w.run(0, FLOOD);
  await c.step('the flood starts', () => w.waitForBuffer(0, /^y{79}$/m, 15000));
  const divider = ctx.tm.treeOf(ctx.tm.activeTab!)!.root && a.container.parentElement?.querySelector<HTMLElement>(':scope > .split-divider');
  if (!c.ok(!!divider, 'no divider between the panes')) return c.result();
  const before = { a: a.container.getBoundingClientRect().width, b: b.container.getBoundingClientRect().width, cols: a.terminal.cols };
  const from = centerOf(divider!.getBoundingClientRect());
  let parsed = 0;
  const counting = a.terminal.onWriteParsed(() => parsed++);
  await w.input.drag(from, { x: from.x + 150, y: from.y }, { steps: 15, stepMs: 20 });
  const after = await c.step('the panes resize', () => until(() => {
    const width = a.container.getBoundingClientRect().width;
    return Math.abs(width - before.a - 150) <= 12 ? width : 0;
  }, 'pane 0 to grow by 150 px', 5000, 20));
  if (after) c.note(`pane widths ${Math.round(before.a)}+${Math.round(before.b)} → ${Math.round(after)}+${Math.round(b.container.getBoundingClientRect().width)}, columns ${before.cols} → ${a.terminal.cols} (the other pane ${b.terminal.cols}x${b.terminal.rows})`);
  c.ok(a.terminal.cols > before.cols, 'the flooding pane has no more columns');
  // Narrower lines reflowed into fewer rows shrink the scroll area: the engine's clamped scrollTop is not a
  // scroll of the user's, and the flooding pane stays at the bottom (vendor/xterm PATCHES.md 21).
  c.ok(a.terminal.buffer.active.viewportY === a.terminal.buffer.active.baseY, `the drag scrolled the flooding pane back to line ${a.terminal.buffer.active.viewportY} of ${a.terminal.buffer.active.baseY}`);
  const atDrop = parsed;
  await c.step('output goes on after the drag', () => until(() => parsed > atDrop + 20, 'more output parsed', 10000, 20));
  counting.dispose();
  await w.focus(0);
  await w.input.key('Ctrl+C');
  await c.step('the flood stops', () => w.prompt(0, 15000));
  await w.run(0, 'mode con | findstr Columns');
  const cols = await c.step('the console reports its width', () => w.waitForBuffer(0, /Columns:\s+(\d+)/, 10000));
  if (cols) c.ok(Number(cols[1]) === a.terminal.cols, `the pty has ${cols[1]} columns, the pane ${a.terminal.cols}`);
  await c.step('the next command shows as the shell drew it', () => w.echoLandsCleanly(0, 'AFTER-DRAG'));
  await c.step('and in the pane made narrower', () => w.echoLandsCleanly(1, 'NARROWER'));
  return c.result();
}

/**
 * The window made smaller (both dimensions at once) past a long line: a command typed at once still lands on
 * its own line. It is typed as soon as the pane has its new size, before the pty has it (the pty's comes
 * RESIZE_DEBOUNCE_MS later): ConPTY would echo it laid out for the old size, on rows the terminal has already
 * rewrapped, so the pane holds its input until the pty has the size.
 */
export async function windowShrinkThenType(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowShrinkThenType');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = nth(leavesOf(ctx), 0);
  await w.run(0, `echo ${'L'.repeat(60)}`);
  await w.waitForBuffer(0, /^L{60}$/m, 10000);
  await w.prompt(0, 5000);
  const before = `${leaf.terminal.cols}x${leaf.terminal.rows}`;
  const scale = window.devicePixelRatio;
  const place = (width: number, height: number) => invoke('selftest_place', {
    label: null, x: Math.round(MAIN_BOUNDS.x * scale), y: Math.round(MAIN_BOUNDS.y * scale), width: Math.round(width * scale), height: Math.round(height * scale),
  });
  try {
    // Narrower only, then shorter too: a long line rewrapped either way.
    await place(480, MAIN_BOUNDS.height);
    await c.step('the pane gets narrower', () => until(() => leaf.terminal.cols < 58, 'fewer columns', 5000, 20));
    c.note(`pane ${before} → ${leaf.terminal.cols}x${leaf.terminal.rows}`);
    await c.step('narrower: the next command shows as the shell drew it', () => w.echoLandsCleanly(0, 'NARROWER'));
    await w.run(0, `echo ${'M'.repeat(50)}`);
    await w.waitForBuffer(0, /^M{50}$/m, 10000);
    await w.prompt(0, 5000);
    const rows = leaf.terminal.rows;
    await place(380, 400);
    await c.step('the pane gets narrower and shorter', () => until(() => leaf.terminal.rows < rows && leaf.terminal.cols < 46, 'fewer rows and columns', 5000, 20));
    c.note(`then ${leaf.terminal.cols}x${leaf.terminal.rows}`);
    await c.step('narrower and shorter: the next command shows as the shell drew it', () => w.echoLandsCleanly(0, 'SMALLER'));
  } finally {
    await place(MAIN_BOUNDS.width, MAIN_BOUNDS.height);
  }
  return c.result();
}

/** A pane made shorter (a horizontal divider dragged up into it): a command's output still lands on its own line. */
export async function shorterThenType(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('shorterThenType');
  await newTab(ctx);
  await split(ctx, 0, 'horizontal');
  const w = ctx.main;
  const [a, b] = twoLeaves(ctx);
  for (let i = 0; i < 2; i++) {
    await w.run(1, `echo FILL-${i}`);
    await w.waitForBuffer(1, new RegExp(`^FILL-${i}$`, 'm'), 10000);
  }
  const divider = a.container.parentElement?.querySelector<HTMLElement>(':scope > .split-divider');
  if (!c.ok(!!divider, 'no divider between the panes')) return c.result();
  const rows = b.terminal.rows;
  const from = centerOf(divider!.getBoundingClientRect());
  await w.input.drag(from, { x: from.x, y: from.y + 150 }, { steps: 10, stepMs: 20 });
  await c.step('the lower pane gets shorter', () => until(() => b.terminal.rows < rows - 3, 'fewer rows', 5000, 20));
  c.note(`lower pane ${rows} → ${b.terminal.rows} rows`);
  await w.prompt(1, 5000).catch(() => {});
  await c.step('the next command shows as the shell drew it', () => w.echoLandsCleanly(1, 'SHORTER'));
  return c.result();
}

const BUILD = `import sys, time
t = time.time()
for i in range(120000):
    sys.stdout.write("compiling unit %d of 120000: src/module_%d.c -> obj/module_%d.o\\n" % (i, i % 977, i % 977))
sys.stdout.flush()
print("BUILD-DONE", sys.argv[1], "%.2f" % (time.time() - t), flush=True)
`;

/** A long build's output keeps pace while its window is minimized (without activation). */
export async function minimizedBuild(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('minimizedBuild');
  const build = await writeFile('build.py', BUILD);
  await newTab(ctx);
  const w = ctx.main;
  const times: number[] = [];
  for (const minimized of [false, true]) {
    const marker = minimized ? 'BUILD-MIN' : 'BUILD-SHOWN';
    await w.run(0, `echo ${marker}& python "${build}" ${marker}`);
    if (minimized) {
      // At once, as the build starts (its marker line soon leaves the scrollback, so it is no condition to wait on).
      const iconic = await show(null, SW.SHOWMINNOACTIVE);
      c.ok(iconic, 'the window did not minimize');
    }
    const done = await c.step(`${marker}: the build finishes`, () => w.waitForBuffer(0, new RegExp(`^BUILD-DONE ${marker} (\\d+\\.\\d+)$`, 'm'), 120000));
    if (minimized) await show(null, SW.SHOWNOACTIVATE);
    if (!done) break;
    times.push(Number(done[1]));
    await w.prompt(0, 10000);
  }
  const [shown, minimized] = times;
  if (shown !== undefined && minimized !== undefined) {
    c.note(`build took ${shown} s shown, ${minimized} s minimized`);
    c.ok(minimized <= Math.max(shown * 1.5, shown + 2), 'the build was slower while minimized');
  }
  return c.result();
}

/** `type` of a file holding ^A1338; with no ^G: the output after it, and later commands', still show. */
export async function catUnterminated(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('catUnterminated');
  const file = await writeFile('soh-1338.txt', `before-the-message\r\n\x011338;c;i=0;h=2;${'x'.repeat(200)}\r\nafter-in-the-file\r\n`);
  await newTab(ctx);
  const w = ctx.main;
  await w.run(0, `type "${file}" & echo LATER-OUTPUT`);
  await c.step('output after the file shows', () => w.waitForBuffer(0, /^LATER-OUTPUT$/m, 10000));
  await w.run(0, 'echo NEXT-COMMAND');
  // Its output shows. Where: the hidden message's text still takes rows in ConPTY's own buffer, so ConPTY's
  // line editing can land a row off from the terminal's, a known limit (RFC 2.6, "Known limit on Windows");
  // the row is noted, not checked.
  const next = await c.step('a later command\'s output shows', () => w.waitForBuffer(0, /^NEXT-COMMAND.*$/m, 10000));
  if (next && next[0] !== 'NEXT-COMMAND') c.note(`the output landed a row off (known limit, RFC 2.6): ${JSON.stringify(next[0])}`);
  const text = await w.text(0);
  c.note(`"after-in-the-file" ${/after-in-the-file/.test(text) ? 'shown' : 'not shown (taken as part of the message)'}`);
  c.ok(/^before-the-message$/m.test(text), 'the text before the message did not show');
  return c.result();
}

/** 22 tabs switched through, then a tab of 14 panes: the window's WebGL budget and the DOM fallback. */
export async function manyTabs(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('manyTabs');
  const w = ctx.main;
  while (ctx.tm.tabCount < 22) await newTab(ctx);
  const all = () => ctx.tm.tabIds().flatMap((id) => ctx.tm.treeOf(id)!.getAllLeaves());
  const live = () => all().filter((l) => l.renderer.mode === 'webgl').length;
  let worst = 0;
  for (const [i, id] of ctx.tm.tabIds().entries()) {
    const el = ctx.tm.tabElementOf(id)!;
    el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    await w.input.click(el);
    const shown = await c.step(`tab ${i + 1} shows on WebGL`, () => until(() => ctx.tm.activeTab === id && nth(ctx.tm.treeOf(id)!.getAllLeaves(), 0).renderer.mode === 'webgl', `tab ${i + 1}`, 5000, 20));
    if (!shown) continue;
    const hidden = ctx.tm.tabIds().filter((t) => t !== id).flatMap((t) => ctx.tm.treeOf(t)!.getAllLeaves());
    c.ok(hidden.every((l) => l.renderer.mode === 'released'), `with tab ${i + 1} shown, a hidden tab holds a context`);
    worst = Math.max(worst, live());
  }
  c.note(`22 tabs: at most ${worst} WebGL context(s) at once`);
  c.ok(worst <= 1, `${worst} contexts with one pane shown`);
  // One tab of 14 panes: 12 on WebGL, the rest waiting on the DOM renderer.
  await newTab(ctx);
  const tabId = ctx.tm.activeTab!;
  for (let n = 1; n < 14; n++) await split(ctx, n - 1, n % 2 ? 'vertical' : 'horizontal');
  const panes = () => ctx.tm.treeOf(tabId)!.getAllLeaves();
  await c.step('12 panes on WebGL, 2 waiting', () => until(() => panes().filter((l) => l.renderer.mode === 'webgl').length === MAX_LIVE_CONTEXTS
    && panes().filter((l) => l.renderer.mode === 'waiting').length === 2, 'the budget to settle', 10000, 50));
  c.note(`14 panes: ${panes().map((l) => l.renderer.mode).join(' ')}`);
  const waiting = panes().find((l) => l.renderer.mode === 'waiting');
  if (waiting) {
    const rows = waiting.terminal.element?.querySelector('.xterm-rows')?.textContent ?? '';
    c.ok(/>/.test(rows), 'a waiting pane shows no text on the DOM renderer');
    await w.input.click(waiting.container);
    await c.step('a waiting pane, clicked, gets a context', () => until(() => waiting.renderer.mode === 'webgl', 'the clicked pane on WebGL', 5000, 20));
    c.ok(live() <= MAX_LIVE_CONTEXTS, `${live()} contexts, over the budget of ${MAX_LIVE_CONTEXTS}`);
    c.note(`after the click: ${panes().map((l) => l.renderer.mode).join(' ')}`);
  }
  return c.result();
}

/** The JS heap's live bytes, after collecting garbage (three passes: a closed pane's parts go in stages). */
async function heapAfterGc(): Promise<number> {
  for (let i = 0; i < 3; i++) await cdp('HeapProfiler.collectGarbage');
  return (await cdp<{ usedSize: number }>('Runtime.getHeapUsage')).usedSize;
}

/** How many tabs of three panes `paneLifecycleHeap` opens and closes, and the growth it allows. */
const LIFECYCLE_TABS = 20;
const LIFECYCLE_HEAP_LIMIT = 1.5 * 1048576;

/**
 * Tabs of three panes opened and closed, over and over: the page's heap after GC comes back near where it
 * was, and every closed pane's bar is let go. A closed pane's bar was kept by the bars' minute timer, and
 * with it the pane's terminal and session: about 0.8 MB a tab (the soak's 1-hour run of 2026-11-12).
 */
export async function paneLifecycleHeap(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('paneLifecycleHeap');
  const round = async () => {
    await newTab(ctx);
    await split(ctx, 0, 'vertical');
    await split(ctx, 1, 'horizontal');
    await ctx.tm.closeTab(ctx.tm.activeTab!);
  };
  // One round first: what is made once (code, caches) is not the panes'.
  await round();
  const bars = paneHeadersDrawn();
  const before = await heapAfterGc();
  for (let i = 0; i < LIFECYCLE_TABS; i++) await round();
  const after = await heapAfterGc();
  const grown = after - before;
  c.note(`heap after GC: ${(before / 1048576).toFixed(1)} MB, after ${LIFECYCLE_TABS} tabs of three panes ${(after / 1048576).toFixed(1)} MB`);
  c.ok(grown < LIFECYCLE_HEAP_LIMIT, `the heap grew ${(grown / 1048576).toFixed(1)} MB over ${LIFECYCLE_TABS} tabs of three panes (at most ${LIFECYCLE_HEAP_LIMIT / 1048576} MB)`);
  c.ok(paneHeadersDrawn() === bars, `${paneHeadersDrawn() - bars} closed panes' bars are still drawn`);
  return c.result();
}
