/**
 * splitWheel: a wheel scroll up in the lower pane of an H split, after a listing (the user's runaway of
 * nov7: a 10 s hang on Windows, the memory of the machine taken on Linux).
 *
 * Diagnostic for now: a sample a second of the page's heap, DOM nodes, canvases, WebGL contexts made and
 * lost, and the mini split's opens and closes, written into the scene's notes.
 */
import type { SceneResult } from '../../harness/runner';
import { cdp, emulateFocus } from '../../harness/input';
import { until } from '../../harness/wait';
import { invoke } from '../../invoke';
import { Checks, Ctx, examples, MAIN_BOUNDS, sleep } from '../app';
import { updateSetting } from '../../settings';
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

async function metrics(): Promise<Record<string, number>> {
  const { metrics: list } = await cdp<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics');
  return Object.fromEntries(list.map((m) => [m.name, m.value]));
}

export async function splitWheel(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('splitWheel');
  const w = ctx.main;
  const env = async (name: string, fallback: number) => Number(await invoke<string | null>('selftest_env', { name })) || fallback;
  const notches = await env('TERMPAPER_SELFTEST_WHEEL_NOTCHES', 40);
  const gapMs = await env('TERMPAPER_SELFTEST_WHEEL_GAP_MS', 16);
  const watchS = await env('TERMPAPER_SELFTEST_WHEEL_WATCH_S', 15);
  const overStrip = (await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_AT' })) === 'strip';
  await emulateFocus(null);
  await cdp('Performance.enable');
  const guard = (await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_GUARD' })) === '1';
  const { counters, undo } = count(guard);
  try {
    if ((await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_HOOK' })) === '1') {
      // The app's own repro (TERMPAPER_REPRO_SPLIT_WHEEL on perfbox and the Mac), here for 15 s.
      const { reproSplitWheel } = await import('../../repro-split-wheel');
      await reproSplitWheel(ctx.tm, 15000);
      c.note(`hook: contexts=${counters.contexts} lost=${counters.lost} opens=${counters.opens} closes=${counters.closes}; strip wheel conversions: ${counters.strip.join(', ')}`);
      return c.result();
    }
    const setup = ((await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WHEEL_SETUP' })) ?? '').split(',');
    if (setup.includes('image')) {
      updateSetting('backgroundImagePath', `${examples()}\\..\\art\\termpaper_icon.png`);
      updateSetting('backgroundImageOpacity', 10);
    }
    if (setup.includes('padding')) {
      updateSetting('terminalPadding', 8);
      updateSetting('paneHeaderHeight', 15);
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
    const probe = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last - 100);
      last = now;
    }, 100);
    const sample = async (label: string) => {
      const m = await metrics();
      const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      samples.push(`${label} t=${((performance.now() - start) / 1000).toFixed(1)}s heap=${((mem?.usedJSHeapSize ?? m.JSHeapUsedSize ?? 0) / 1048576).toFixed(1)}MB `
        + `nodes=${m.Nodes} listeners=${m.JSEventListeners} canvases=${document.querySelectorAll('canvas').length} `
        + `contexts=${counters.contexts} lost=${counters.lost} live=${windowContexts.live} opens=${counters.opens} closes=${counters.closes} `
        + `open=${leaf.miniSplit.isOpen} y=${buffer().viewportY}/${buffer().baseY} held=${Math.round(longest)}ms`);
      longest = 0;
    };
    await sample('before');
    // The wheel, sent as a hand's notches are (not waiting for each to be handled).
    const sent: Promise<unknown>[] = [];
    let nextSample = performance.now() + 1000;
    for (let i = 0; i < notches; i++) {
      sent.push(cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -100, button: 'none', buttons: 0 }).catch(() => {}));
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
    clearInterval(probe);
    c.note(samples.join(' | '));
    leaf.terminal.scrollToBottom();
    await until(() => !leaf.miniSplit.isOpen || null, 'the mini split to close', 5000, 20);
    await sleep(2000);
    await cdp('HeapProfiler.collectGarbage').catch(() => {});
    await sample('closed+gc');
    c.note(samples[samples.length - 1]!);
    c.note(`strip wheel conversions${guard ? ' (guarded)' : ''}: ${counters.strip.join(', ') || 'none'}`);
  } finally {
    undo();
    const scale = window.devicePixelRatio;
    await invoke('selftest_place', {
      label: null, x: Math.round(MAIN_BOUNDS.x * scale), y: Math.round(MAIN_BOUNDS.y * scale), width: Math.round(MAIN_BOUNDS.width * scale), height: Math.round(MAIN_BOUNDS.height * scale),
    });
    updateSetting('backgroundImagePath', '');
    updateSetting('terminalPadding', 8);
    updateSetting('paneHeaderHeight', 18);
  }
  return c.result();
}
