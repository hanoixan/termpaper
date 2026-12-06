/**
 * splitWheel: a wheel scroll up in the lower pane of an H split, after a listing (the user's runaway of
 * nov7: a 10 s hang on Windows, the memory of the machine taken on Linux).
 *
 * Bursts of trusted notches at the strip's rows, a pane put back at the bottom between them, under bounds:
 * the main thread's longest hold, keys reaching the shell, the pane scrolled back, WebGL contexts made and
 * lost, the heap's peak during the wheel and what is kept after, and the DOM given back. Each cycle's
 * sample of the heap, DOM nodes, canvases, contexts and the strip's opens and closes goes in the notes.
 * The TERMPAPER_SELFTEST_WHEEL_* variables make it a diagnostic run instead (scripts/repro/split-wheel-windows.ps1).
 *
 * Windows only, as the app suite is (cmd.exe): WebKit's side of the wheel is guarded by the jsdom tests
 * (tests/mini-split-renderer.test.ts, tests/wheel-unmeasured.test.ts) and the perfbox and Mac runs
 * (scripts/repro/split-wheel-linux.sh, split-wheel-macos.sh), which are not in CI.
 */
import type { SceneResult } from '../../harness/runner';
import { cdp, emulateFocus } from '../../harness/input';
import { until } from '../../harness/wait';
import { invoke } from '../../invoke';
import { Checks, Ctx, examples, MAIN_BOUNDS, sleep } from '../app';
import { getSettings, updateSetting } from '../../settings';
import { nth } from '../../bounds';
import { MiniSplit } from '../../mini-split';
import { windowContexts } from '../../terminal';

const CMD = 'C:\\Windows\\System32\\cmd.exe';
const WSL_BASH = 'C:\\Windows\\system32\\bash.exe';

interface Counters {
  contexts: number;
  lost: number;
  opens: number;
  closes: number;
  /** The strip's wheel conversions (xterm's getLinesScrolled): its row height then, and the lines. */
  strip: string[];
}

/** Counts WebGL contexts made and lost and the mini split's opens and closes; undo restores all. */
function count(guard: boolean): { counters: Counters; undo: () => void } {
  const counters: Counters = { contexts: 0, lost: 0, opens: 0, closes: 0, strip: [] };
  const proto = HTMLCanvasElement.prototype;
  const getContext = proto.getContext;
  proto.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
    if (kind === 'webgl2' || kind === 'webgl') counters.contexts++;
    return (getContext as (...a: unknown[]) => unknown).call(this, kind, ...rest);
  } as typeof proto.getContext;
  const onLost = () => { counters.lost++; };
  window.addEventListener('webglcontextlost', onLost, true);
  const mini = MiniSplit.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const make = mini.make!;
  const shut = mini.shut!;
  mini.make = function (this: { term: unknown }, ...a: unknown[]) {
    counters.opens++;
    const made = make.apply(this, a);
    type Vp = { _currentRowHeight: number; getLinesScrolled(ev: WheelEvent): number };
    const vp = (this.term as { _core?: { viewport?: Vp } } | null)?._core?.viewport;
    if (vp) {
      const lines = vp.getLinesScrolled.bind(vp);
      vp.getLinesScrolled = (ev: WheelEvent) => {
        const height = vp._currentRowHeight;
        if (guard) {
          const amount = lines(ev);
          if (counters.strip.length < 40) counters.strip.push(`h=${height.toFixed(2)} dy=${ev.deltaY} mode=${ev.deltaMode} lines=${amount}`);
          return Number.isFinite(amount) ? amount : 0;
        }
        if (counters.strip.length < 40) counters.strip.push(`h=${height.toFixed(2)} dy=${ev.deltaY} mode=${ev.deltaMode}`);
        return lines(ev);
      };
    }
    return made;
  };
  mini.shut = function (this: unknown, ...a: unknown[]) { counters.closes++; return shut.apply(this, a); };
  return {
    counters,
    undo: () => {
      proto.getContext = getContext;
      window.removeEventListener('webglcontextlost', onLost, true);
      mini.make = make;
      mini.shut = shut;
    },
  };
}

/** The bursts of the regression run, and its bounds. */
const CYCLES = 6;
const LONGEST_HOLD_MS = 1000;
const HEAP_GROWTH_MB = 64;
const HEAP_KEPT_MB = 16;
const NODES_KEPT = 30;

async function metrics(): Promise<Record<string, number>> {
  const { metrics: list } = await cdp<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics');
  return Object.fromEntries(list.map((m) => [m.name, m.value]));
}

export async function splitWheel(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('splitWheel');
  const w = ctx.main;
  const env = async (name: string, fallback: number) => Number(await invoke<string | null>('selftest_env', { name })) || fallback;
  const notchesAsked = !!(await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_NOTCHES' }));
  const notches = await env('TERMPAPER_SELFTEST_WHEEL_NOTCHES', 40);
  const gapMs = await env('TERMPAPER_SELFTEST_WHEEL_GAP_MS', 16);
  const watchS = await env('TERMPAPER_SELFTEST_WHEEL_WATCH_S', 15);
  const overStrip = (await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_AT' })) === 'strip';
  await emulateFocus(null);
  await cdp('Performance.enable');
  const guard = (await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_GUARD' })) === '1';
  const { counters, undo } = count(guard);
  const setup = ((await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_SETUP' })) ?? '').split(',');
  const kept = (['backgroundImagePath', 'backgroundImageOpacity', 'terminalPadding', 'paneBarTextSizePt'] as const).map((k) => [k, getSettings()[k]] as const);
  try {
    if ((await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_HOOK' })) === '1') {
      // The app's own repro (TERMPAPER_REPRO_SPLIT_WHEEL on perfbox and the Mac), here for 15 s.
      const { reproSplitWheel } = await import('../../repro-split-wheel');
      await reproSplitWheel(ctx.tm, 15000);
      c.note(`hook: contexts=${counters.contexts} lost=${counters.lost} opens=${counters.opens} closes=${counters.closes}; strip wheel conversions: ${counters.strip.join(', ')}`);
      return c.result();
    }
    if (setup.includes('image')) {
      updateSetting('backgroundImagePath', `${examples()}\\..\\art\\termpaper_icon.png`);
      updateSetting('backgroundImageOpacity', 10);
    }
    if (setup.includes('padding')) {
      updateSetting('terminalPadding', 8);
      // 8 pt: a 16 px bar (it was a 15 px height before the text size was set).
      updateSetting('paneBarTextSizePt', 8);
    }
    if (setup.includes('small')) {
      const scale = window.devicePixelRatio;
      await invoke('selftest_place', {
        label: null, x: Math.round(MAIN_BOUNDS.x * scale), y: Math.round(MAIN_BOUNDS.y * scale), width: Math.round(894 * scale), height: Math.round(564 * scale),
      });
      await sleep(500);
    }
    const bash = setup.includes('bash');
    const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
    const made = await tree.split(nth(tree.getAllLeaves(), 0), 'horizontal', bash ? WSL_BASH : CMD);
    const lower = tree.getAllLeaves().indexOf(made);
    const leaf = made;
    if (bash) {
      await w.waitForBuffer(lower, /[$#]\s*$/, 20000);
      await w.run(lower, 'cd ~ && ls -la /etc && echo LISTED');
      await w.waitForBuffer(lower, /^LISTED$/m);
    } else {
      await w.prompt(lower);
      await w.run(lower, 'dir /a C:\\Windows');
      await w.waitForBuffer(lower, /bytes free/);
      await w.prompt(lower);
    }
    await sleep(500);
    const buffer = () => leaf.terminal.buffer.normal;
    c.note(`lower pane ${leaf.terminal.cols}x${leaf.terminal.rows}, baseY ${buffer().baseY}`);
    const r = leaf.container.getBoundingClientRect();
    const at = { x: Math.round(r.left + r.width / 2), y: Math.round(overStrip ? r.bottom - 30 : r.top + r.height / 2) };

    const samples: string[] = [];
    const start = performance.now();
    let last = start;
    let longest = 0;
    let longestAll = 0;
    let peakHeap = 0;
    const probe = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last - 100);
      longestAll = Math.max(longestAll, longest);
      last = now;
      // The heap's peak, without a GC: the runaway's string is garbage once its handler throws.
      const used = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
      if (used) peakHeap = Math.max(peakHeap, used / 1048576);
    }, 100);
    const heap = async () => (await metrics()).JSHeapUsedSize! / 1048576;
    const sample = async (label: string) => {
      const m = await metrics();
      peakHeap = Math.max(peakHeap, m.JSHeapUsedSize! / 1048576);
      samples.push(`${label} t=${((performance.now() - start) / 1000).toFixed(1)}s heap=${(m.JSHeapUsedSize! / 1048576).toFixed(1)}MB `
        + `nodes=${m.Nodes} listeners=${m.JSEventListeners} canvases=${document.querySelectorAll('canvas').length} `
        + `contexts=${counters.contexts} lost=${counters.lost} live=${windowContexts.live} opens=${counters.opens} closes=${counters.closes} `
        + `open=${leaf.miniSplit.isOpen} y=${buffer().viewportY}/${buffer().baseY} held=${Math.round(longest)}ms`);
      longest = 0;
    };
    const wheelAt = (p: { x: number; y: number }) => cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY: -100, button: 'none', buttons: 0 });
    await cdp('HeapProfiler.collectGarbage').catch(() => {});
    const heapBefore = await heap();
    const nodesBefore = (await metrics()).Nodes!;
    await sample('before');
    const contextsBefore = counters.contexts;

    if (notchesAsked) {
      // Diagnostic: notches as a hand sends them (not waiting for each to be handled), then a watch.
      const sent: Promise<unknown>[] = [];
      let nextSample = performance.now() + 1000;
      for (let i = 0; i < notches; i++) {
        sent.push(wheelAt(at).catch(() => {}));
        await sleep(gapMs);
        if (performance.now() >= nextSample) {
          nextSample += 1000;
          await sample('wheel');
        }
      }
      await Promise.all(sent);
      for (let s = 0; s < watchS; s++) {
        await sleep(1000);
        await sample('after');
      }
    } else {
      // The pane at the bottom, then a wheel at its bottom rows, two notches to a frame as a high-resolution
      // wheel or a touchpad sends them: the first scrolls the pane back and opens the strip there, the next
      // lands on the strip before it has drawn. Then more notches on the strip, a frame apart.
      const strip = { x: at.x, y: Math.round(r.bottom - 30) };
      const textBefore = await w.text(lower);
      for (let cycle = 0; cycle < CYCLES; cycle++) {
        leaf.terminal.scrollToBottom();
        await until(() => !leaf.miniSplit.isOpen || null, 'the mini split to close at the bottom', 15000, 20);
        await sleep(200);
        await Promise.all([wheelAt(strip), wheelAt(strip)]);
        for (let i = 0; i < 10; i++) {
          await wheelAt(strip);
          await sleep(16);
        }
        await sample(`cycle ${cycle + 1}`);
      }
      await sleep(500);
      c.ok(longestAll < LONGEST_HOLD_MS, `the main thread was held ${Math.round(longestAll)} ms (at most ${LONGEST_HOLD_MS})`);
      c.ok(counters.strip.length === 0, `the strip's terminal turned the wheel into keys for the shell ${counters.strip.length} times: ${counters.strip.slice(0, 4).join(', ')}`);
      c.ok(await w.text(lower) === textBefore, "the pane's buffer changed during the wheel (keys reached the shell)");
      c.ok(buffer().viewportY < buffer().baseY - 10, `the wheel over the strip did not scroll the pane back (${buffer().viewportY}/${buffer().baseY})`);
      c.ok(counters.lost === 0, `${counters.lost} WebGL contexts lost`);
      c.ok(counters.contexts - contextsBefore <= counters.opens, `${counters.contexts - contextsBefore} WebGL contexts made for ${counters.opens} strip opens`);
      c.ok(windowContexts.live <= 3, `${windowContexts.live} WebGL contexts live with two panes and a strip`);
      const grown = peakHeap - heapBefore;
      c.ok(grown < HEAP_GROWTH_MB, `the page's heap peaked ${grown.toFixed(1)} MB above its start during the wheel (at most ${HEAP_GROWTH_MB})`);
    }
    clearInterval(probe);
    c.note(samples.join(' | '));
    leaf.terminal.scrollToBottom();
    await until(() => !leaf.miniSplit.isOpen || null, 'the mini split to close', 5000, 20);
    await sleep(1000);
    await cdp('HeapProfiler.collectGarbage').catch(() => {});
    await sample('closed+gc');
    c.note(samples[samples.length - 1]!);
    c.note(`strip wheel conversions${guard ? ' (guarded)' : ''}: ${counters.strip.join(', ') || 'none'}`);
    if (!notchesAsked) {
      const kept = await heap() - heapBefore;
      c.ok(counters.opens === counters.closes, `${counters.opens} strip opens, ${counters.closes} closes`);
      c.ok(windowContexts.live === 2, `${windowContexts.live} WebGL contexts live after the strip closed, with two panes`);
      c.ok(kept < HEAP_KEPT_MB, `the page kept ${kept.toFixed(1)} MB of heap after the strip closed (at most ${HEAP_KEPT_MB})`);
      // The strips' terminals are gone with them: a closed one kept its DOM (some 40 nodes) for a while.
      const nodes = (await metrics()).Nodes! - nodesBefore;
      c.ok(nodes <= NODES_KEPT, `the page kept ${nodes} more DOM nodes after ${counters.opens} strips closed (at most ${NODES_KEPT})`);
    }
  } finally {
    undo();
    // What the setup changed, back as it was.
    if (setup.includes('small')) {
      const scale = window.devicePixelRatio;
      await invoke('selftest_place', {
        label: null, x: Math.round(MAIN_BOUNDS.x * scale), y: Math.round(MAIN_BOUNDS.y * scale), width: Math.round(MAIN_BOUNDS.width * scale), height: Math.round(MAIN_BOUNDS.height * scale),
      });
    }
    for (const [key, value] of kept) updateSetting(key, value as never);
  }
  return c.result();
}

/**
 * memoryFootprint (diagnostic, with scripts/repro/sample-procs.ps1 sampling the processes): the page at
 * rest with one pane, with four, with a pane scrolled back (its mini split open), after the strip closes,
 * and after three panes close, each a mark with the time, for the samples taken meanwhile.
 */
export async function memoryFootprint(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('memoryFootprint');
  // Opt-in (scripts/repro/split-wheel-windows.ps1 -Scenes memoryFootprint): a minute of waits for the sampler.
  if ((await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_FOOTPRINT' })) !== '1') return c.skip('TERMPAPER_SELFTEST_FOOTPRINT is not 1');
  const w = ctx.main;
  await emulateFocus(null);
  await cdp('Performance.enable');
  const marks: string[] = [];
  const mark = async (what: string) => {
    await cdp('HeapProfiler.collectGarbage').catch(() => {});
    await sleep(3000);
    const m = await metrics();
    marks.push(`${new Date().toISOString().slice(11, 19)} ${what}: heap ${(m.JSHeapUsedSize! / 1048576).toFixed(1)} MB of ${(m.JSHeapTotalSize! / 1048576).toFixed(1)}, nodes ${m.Nodes}, listeners ${m.JSEventListeners}, canvases ${document.querySelectorAll('canvas').length}, contexts ${windowContexts.live}`);
  };
  const tree = ctx.tm.treeOf(ctx.tm.activeTab!)!;
  await sleep(8000);
  await mark('one pane, at rest');
  for (const [pane, direction] of [[0, 'vertical'], [0, 'horizontal'], [1, 'horizontal']] as const) {
    const made = await tree.split(nth(tree.getAllLeaves(), pane), direction, CMD);
    await w.prompt(tree.getAllLeaves().indexOf(made));
  }
  await sleep(8000);
  await mark('four panes, at rest');
  const leaf = nth(tree.getAllLeaves(), 0);
  await w.run(0, 'for /L %i in (1,1,2000) do @echo line %i');
  await w.waitForBuffer(0, /^line 2000$/m, 30000);
  await w.prompt(0);
  await sleep(3000);
  await mark('four panes, 2000 lines in one');
  const r = leaf.container.getBoundingClientRect();
  for (let i = 0; i < 20; i++) {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 20), deltaX: 0, deltaY: -100, button: 'none', buttons: 0 });
    await sleep(50);
  }
  c.ok(leaf.miniSplit.isOpen, 'the mini split did not open');
  await mark('scrolled back, the mini split open');
  leaf.terminal.scrollToBottom();
  await until(() => !leaf.miniSplit.isOpen || null, 'the mini split to close', 5000, 20);
  await sleep(2000);
  await mark('back at the bottom, the mini split closed');
  for (const l of tree.getAllLeaves().slice(1)) tree.closePane(l);
  await sleep(3000);
  await mark('three panes closed, one left');
  // Again, twice: what a pane keeps after it closes shows as growth from one round to the next.
  for (let round = 2; round <= 3; round++) {
    for (const [pane, direction] of [[0, 'vertical'], [0, 'horizontal'], [1, 'horizontal']] as const) {
      const made = await tree.split(nth(tree.getAllLeaves(), pane), direction, CMD);
      await w.prompt(tree.getAllLeaves().indexOf(made));
    }
    for (const l of tree.getAllLeaves().slice(1)) tree.closePane(l);
    await sleep(3000);
    await mark(`round ${round}: three panes opened and closed`);
  }
  c.note(marks.join(' | '));
  return c.result();
}
