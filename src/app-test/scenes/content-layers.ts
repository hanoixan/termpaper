/**
 * The plan's Task 1 spike (tmp/line-feed-features-plan.md), as a measurement: it passes when it could measure,
 * and its detail carries the numbers for the plan's notes. A page under the text as tall as a long output
 * (harness/checks/assets/spike_pages.py): its frame's height, the frames' times while it grows by a row a frame
 * (and the longest), the JS heap where the engine says, whether a canvas sized to innerHeight could draw, and
 * how far the frame and the renderer's cover drift apart while 200 lines scroll by (the cover is resolved at
 * the render; the frame is placed at onRender).
 */
import type { SceneResult } from '../../harness/runner';
import type { ViewLeaf } from '../../split-view';
import { until } from '../../harness/wait';
import { Checks, Ctx, examples, newTab } from '../app';
import { nth } from '../../bounds';
import { frameEval } from '../frames';

const leafOf = (ctx: Ctx): ViewLeaf => nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);

export async function contentLayersSpike(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('contentLayersSpike');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  const heap = () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;
  const before = heap();
  const frames: number[] = [];
  let last = performance.now();
  let measuring = true;
  const tick = (now: number) => {
    frames.push(now - last);
    last = now;
    if (measuring) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  // Drift: each render, the item's wrapper top against the cover's first covered row, in rows.
  let drift = 0;
  const watch = leaf.terminal.onRender(() => {
    const wrapper = leaf.container.querySelector<HTMLElement>('.termpaper-content-item');
    const cover = leaf.segmentManager.contentLayers().cover();
    if (!wrapper || !cover || wrapper.style.display === 'none') return;
    const first = cover.mask.findIndex((m) => m >= 0);
    if (first < 0) return;
    const rowHeight = leaf.segmentManager.getRowHeight();
    const wrapperRow = Math.max(0, parseFloat(wrapper.style.top) / rowHeight);
    drift = Math.max(drift, Math.abs(Math.floor(first / cover.cols) - Math.floor(wrapperRow + 1e-6)));
  });
  await w.run(0, `python ${examples()}\\..\\harness\\checks\\assets\\spike_pages.py`);
  await c.step('the output ends', () => w.waitForBuffer(0, /^spike-done/m, 120000));
  measuring = false;
  watch.dispose();
  const wrapper = await c.step('the item', () => until(() => leaf.container.querySelector<HTMLElement>('.termpaper-content-item'), 'the item', 5000, 50));
  const height = wrapper ? parseFloat(wrapper.style.height) : 0;
  const sorted = [...frames].sort((a, b) => a - b);
  const p = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0);
  const after = heap();
  // The page's own reading: its innerHeight, and whether a canvas of that height could draw (CDP: Windows only).
  const page = await frameEval<string>(null, 'window.spike ? JSON.stringify(window.spike) : null').catch(() => null);
  const detail = `frame height ${Math.round(height)} px; frames ${frames.length}, median ${p(0.5)} ms, p95 ${p(0.95)} ms, max ${p(1)} ms; `
    + `heap ${before === null || after === null ? 'n/a' : `${Math.round(before / 1e6)} -> ${Math.round(after / 1e6)} MB`}; drift ${drift} rows; page ${page ?? 'n/a'}`;
  c.ok(height > 12000, `the page is ${Math.round(height)} px tall, not past 12,000: ${detail}`);
  await w.input.key('Ctrl+C');
  const result = c.result();
  return { ...result, detail: `${result.detail ?? ''} ${detail}`.trim() };
}
