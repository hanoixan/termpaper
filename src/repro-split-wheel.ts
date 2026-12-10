/**
 * TERMPAPER_REPRO_SPLIT_WHEEL=1 (window_platform): the split pane wheel-up (a wheel burst at a
 * pane's bottom that opened the mini split and lost turns), run by the app itself where no input can be sent
 * from outside (a Linux box, the Mac). In the main window: an H split, `ls -la` in the lower pane, then, in cycles, the pane back at the bottom and a burst of
 * wheel events at its bottom rows, two to a frame, as a high-resolution wheel or a touchpad sends them: the
 * first scrolls the pane back and opens the mini split there, the second lands on the strip at once. A
 * line a second goes to termpaper.log; after RUN_MS (60 s), "repro: done".
 *
 * The events are the page's own (untrusted): xterm takes them as it takes the user's.
 */
import type { TabManager } from './tab-manager';
import { nth } from './bounds';
import { log } from './log';

const RUN_MS = 60_000;
const NOTCHES = 20;
const FRAME_MS = 16;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `runMs`: how long the bursts go on (the app suite's splitWheel scene runs it shorter). */
export async function reproSplitWheel(tm: TabManager, runMs = RUN_MS): Promise<void> {
  const tab = tm.activeTab;
  const tree = tab ? tm.treeOf(tab) : undefined;
  if (!tree) {
    log.warn('repro', 'the split pane wheel-up did not run: the window has no active tab');
    return;
  }
  const leaf = await tree.split(nth(tree.getAllLeaves(), 0), 'horizontal');
  await sleep(3000);
  // Scrollback whatever the folder's listing: 200 lines written to the pane's terminal, then the listing.
  leaf.terminal.write(Array.from({ length: 200 }, (_, i) => `repro line ${i + 1}`).join('\r\n') + '\r\n');
  leaf.input.send('ls -la\r');
  await sleep(2000);
  const start = performance.now();
  let opens = 0;
  let wasOpen = false;
  let longest = 0;
  let last = performance.now();
  let notches = 0;
  const memory = () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  const report = setInterval(() => {
    const b = leaf.terminal.buffer.normal;
    const heap = memory();
    log.warn('repro', `t=${((performance.now() - start) / 1000).toFixed(0)}s notches=${notches} strip opens=${opens} open=${leaf.miniSplit.isOpen} `
      + `y=${b.viewportY}/${b.baseY} longest step ${Math.round(longest)} ms${heap ? ` heap ${(heap.usedJSHeapSize / 1048576).toFixed(0)} MB` : ''}`);
    longest = 0;
  }, 1000);
  const wheel = () => {
    const screen = leaf.container.querySelector('.xterm-screen')!.getBoundingClientRect();
    const cell = screen.height / leaf.terminal.rows;
    const x = screen.left + screen.width / 2;
    const y = screen.bottom - 1.5 * cell;
    const target = document.elementFromPoint(x, y);
    target?.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    notches++;
  };
  try {
    while (performance.now() - start < runMs) {
      leaf.terminal.scrollToBottom();
      await sleep(300);
      wasOpen = leaf.miniSplit.isOpen;
      for (let i = 0; i < NOTCHES; i++) {
        wheel();
        if (leaf.miniSplit.isOpen && !wasOpen) opens++;
        wasOpen = leaf.miniSplit.isOpen;
        wheel();
        await sleep(FRAME_MS);
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      }
      await sleep(1000);
      last = performance.now();
    }
  } finally {
    clearInterval(report);
    log.warn('repro', `done: ${notches} notches, ${opens} strip opens`);
  }
}
