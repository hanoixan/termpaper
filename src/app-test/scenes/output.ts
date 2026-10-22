/**
 * Output under load (sub-project D backlog, from the freezes and rendering
 * audits): typing in one pane while another floods, a divider dragged during
 * output, a minimized window keeping pace with a build, a file holding an
 * unterminated protocol message, and many tabs against the WebGL budget.
 */
import type { SceneResult } from '../../canvas/self-test/index';
import type { ViewLeaf } from '../../split-view';
import { MAX_LIVE_CONTEXTS } from '../../pane-renderer';
import { centerOf } from '../../harness/events';
import { show, SW } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, newTab, split, writeFile } from '../app';

const FLOOD = 'python -u -c "while 1: print(\'y\' * 79)"';
const leavesOf = (ctx: Ctx): ViewLeaf[] => ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves();
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Typed echo latency in one pane while another pane floods output. */
export async function typingDuringFlood(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('typingDuringFlood');
  await newTab(ctx);
  await split(ctx, 0, 'vertical');
  const w = ctx.main;
  await w.run(0, FLOOD);
  await c.step('the flood starts', () => w.waitForBuffer(0, /^y{79}$/m, 15000));
  await w.focus(1);
  const typed = 'echo latency';
  const latencies: number[] = [];
  for (let i = 0; i < typed.length; i++) {
    const t0 = performance.now();
    await w.input.text(typed[i]);
    const ok = await c.step(`"${typed.slice(0, i + 1)}" echoes`, () =>
      until(async () => (await w.text(1)).trimEnd().endsWith(typed.slice(0, i + 1).trimEnd()), 'the echo', 5000, 5));
    if (!ok) break;
    latencies.push(performance.now() - t0);
  }
  if (latencies.length) {
    const med = median(latencies);
    const max = Math.max(...latencies);
    c.note(`echo latency over ${latencies.length} keys while pane 0 floods: median ${Math.round(med)} ms, max ${Math.round(max)} ms`);
    c.ok(med <= 250, `median echo latency ${Math.round(med)} ms is over 250 ms`);
    c.ok(max <= 1000, `an echo took ${Math.round(max)} ms (over 1000 ms)`);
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
  const [a, b] = leavesOf(ctx);
  await w.run(0, FLOOD);
  await c.step('the flood starts', () => w.waitForBuffer(0, /^y{79}$/m, 15000));
  const divider = ctx.tm.treeOf(ctx.tm.activeTab!)!.root && a.container.parentElement?.querySelector<HTMLElement>(':scope > .split-divider');
  if (!c.ok(!!divider, 'no divider between the panes')) return c.result();
  const before = { a: a.container.getBoundingClientRect().width, b: b.container.getBoundingClientRect().width, cols: a.terminal.cols };
  const from = centerOf(divider!.getBoundingClientRect());
  const lengthBefore = a.terminal.buffer.active.length + a.terminal.buffer.active.baseY;
  await w.input.drag(from, { x: from.x + 150, y: from.y }, { steps: 15, stepMs: 20 });
  const after = await c.step('the panes resize', () => until(() => {
    const width = a.container.getBoundingClientRect().width;
    return Math.abs(width - before.a - 150) <= 12 ? width : 0;
  }, 'pane 0 to grow by 150 px', 5000, 20));
  if (after) c.note(`pane widths ${Math.round(before.a)}+${Math.round(before.b)} → ${Math.round(after)}+${Math.round(b.container.getBoundingClientRect().width)}, columns ${before.cols} → ${a.terminal.cols}`);
  c.ok(a.terminal.cols > before.cols, 'the flooding pane has no more columns');
  const grew = await c.step('output goes on after the drag', () => until(() => a.terminal.buffer.active.baseY + a.terminal.buffer.active.length > lengthBefore + 100, 'more output', 10000, 20));
  void grew;
  await w.focus(0);
  await w.input.key('Ctrl+C');
  await c.step('the flood stops', () => w.prompt(0, 15000));
  await w.run(0, 'mode con | findstr Columns');
  const cols = await c.step('the console reports its width', () => w.waitForBuffer(0, /Columns:\s+(\d+)/, 10000));
  if (cols) c.ok(Number(cols[1]) === a.terminal.cols, `the pty has ${cols[1]} columns, the pane ${a.terminal.cols}`);
  return c.result();
}

const BUILD = `import sys, time
t = time.time()
for i in range(120000):
    sys.stdout.write("compiling unit %d of 120000: src/module_%d.c -> obj/module_%d.o\\n" % (i, i % 977, i % 977))
sys.stdout.flush()
print("BUILD-DONE %.2f" % (time.time() - t), flush=True)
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
    await w.run(0, `echo ${marker}& python "${build}"`);
    if (minimized) {
      await w.waitForBufferAfter(0, marker, /compiling unit/, 15000);
      const iconic = await show(null, SW.SHOWMINNOACTIVE);
      c.ok(iconic, 'the window did not minimize');
    }
    const done = await c.step(`${marker}: the build finishes`, () => w.waitForBufferAfter(0, marker, /^BUILD-DONE (\d+\.\d+)$/m, 120000));
    if (minimized) await show(null, SW.SHOWNOACTIVATE);
    if (!done) break;
    times.push(Number(done[1]));
    await w.prompt(0, 10000);
  }
  if (times.length === 2) {
    c.note(`build took ${times[0]} s shown, ${times[1]} s minimized`);
    c.ok(times[1] <= Math.max(times[0] * 1.5, times[0] + 2), 'the build was slower while minimized');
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
  await c.step('a later command\'s output shows', () => w.waitForBuffer(0, /^NEXT-COMMAND$/m, 10000));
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
    const shown = await c.step(`tab ${i + 1} shows on WebGL`, () => until(() => ctx.tm.activeTab === id && ctx.tm.treeOf(id)!.getAllLeaves()[0].renderer.mode === 'webgl', `tab ${i + 1}`, 5000, 20));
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
