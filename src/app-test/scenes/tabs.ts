/**
 * Tabs between windows (from the sessions audit):
 * tearing off a 3-pane tab, dropping a tab on another window and where two
 * windows overlap, tearing off while a program writes (nothing lost), and a
 * pane's Allow carried with its tab. Every drag is trusted DevTools input in
 * the main window; points outside it carry their screen coordinates.
 */
import type { SceneResult } from '../../harness/runner';
import { centerOf, toClient } from '../../harness/events';
import type { Point } from '../../harness/events';
import { evalIn } from '../../harness/input';
import { until } from '../../harness/wait';
import { updateSetting } from '../../settings';
import { Checks, Ctx, examples, newTab, openWindow, SIDE, split, TEAR_OFF_DROP, Win, windowLabels, writeFile } from '../app';
import { sessions } from './windows';
import { frameEval } from '../frames';
import { nth } from '../../bounds';

/** Drags main-window tab `index` to `screen` (logical screen pixels), as a hand would: moves 60 ms apart. */
async function dragTab(ctx: Ctx, index: number, screen: Point): Promise<void> {
  const origin = await ctx.main.call<{ x: number; y: number }>('origin');
  const rect = await ctx.main.call<{ left: number; top: number; width: number; height: number }>('tabRect', index);
  await ctx.main.input.drag(centerOf(rect), toClient(screen, origin), { steps: 12, stepMs: 60 });
}

function sessionIdsOfActiveTab(ctx: Ctx): string[] {
  return ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves().map((l) => l.sessionId);
}

async function waitNewWindow(before: string[]): Promise<Win> {
  const label = await until(async () => (await windowLabels()).find((l) => !before.includes(l)) ?? null, 'a new window', 15000, 100);
  await until(() => evalIn<boolean>(label, '!!window.__termpaperTest').catch(() => false), `window ${label} to load`, 20000, 100);
  return new Win(label);
}

/** A tab of 3 panes torn off onto the desktop: a new window (unfocused) with all 3, their shells and their output. */
export async function tearOff3Pane(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('tearOff3Pane');
  const index = await newTab(ctx);
  await split(ctx, 0, 'vertical');
  await split(ctx, 1, 'horizontal');
  for (let i = 0; i < 3; i++) {
    await ctx.main.run(i, `echo PANE-${i}`);
    await ctx.main.waitForBuffer(i, new RegExp(`^PANE-${i}$`, 'm'), 10000);
  }
  const ids = sessionIdsOfActiveTab(ctx);
  const sizes = (await ctx.main.panes()).map((p) => `${p.cols}x${p.rows}`);
  const before = await windowLabels();
  await dragTab(ctx, index, TEAR_OFF_DROP);
  const w = await c.step('a new window opens for the tab', () => waitNewWindow(before));
  if (!w) return c.result();
  await c.step('it has the tab\'s 3 panes', () => until(async () => (await w.panes()).length === 3, '3 panes', 15000, 100));
  for (let i = 0; i < 3; i++) {
    const texts = await Promise.all([0, 1, 2].map((p) => w.text(p)));
    c.ok(texts.some((t) => new RegExp(`^PANE-${i}$`, 'm').test(t)), `pane ${i}'s output did not come`);
  }
  c.note(`pane sizes ${sizes.join(' ')} here, ${(await w.panes()).map((p) => `${p.cols}x${p.rows}`).join(' ')} there`);
  const owners = await sessions();
  c.ok(ids.every((id) => owners.some((s) => s.id === id && s.owner === w.label && !s.moving)), `the shells are not the new window's: ${JSON.stringify(owners)}`);
  c.ok(ctx.tm.tabCount === 1, `the main window has ${ctx.tm.tabCount} tabs`);
  await c.step('a carried shell takes commands, shown as the shell drew them', () => w.echoLandsCleanly(1, 'ALIVE-THERE'));
  return c.result();
}

/** A tab dropped on another window's tab bar joins it, with its shell. */
export async function tabOntoWindow(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('tabOntoWindow');
  const w = await openWindow('target', SIDE);
  const index = await newTab(ctx);
  await ctx.main.run(0, 'echo CARRIED-TAB');
  await ctx.main.waitForBuffer(0, /^CARRIED-TAB$/m, 10000);
  const [id] = sessionIdsOfActiveTab(ctx);
  const before = await windowLabels();
  await dragTab(ctx, index, { x: SIDE.x + 250, y: SIDE.y + 15 });
  await c.step('the target window takes the tab', () => until(async () => (await w.tabs()).length === 2, 'two tabs there', 10000, 100));
  const active = (await w.tabs()).findIndex((t) => t.active);
  c.ok(/^CARRIED-TAB$/m.test(await w.text(0, active)), 'the carried pane\'s output is not there');
  c.ok((await sessions()).some((s) => s.id === id && s.owner === 'target'), 'the shell is not the target\'s');
  c.ok(ctx.tm.tabCount === 1, `the main window has ${ctx.tm.tabCount} tabs`);
  c.ok((await windowLabels()).length === before.length, 'a window was opened for it as well');
  return c.result();
}

/**
 * A tab dropped where two windows overlap goes to exactly one of them. Both try and the first to claim it
 * takes it (window/drag.ts), so the drop is on both windows' tab strips: either one takes it as a tab. (With
 * `over` lower, the point was in `under`'s panes, and an `under` that won took it as a split, its tabs one.)
 */
export async function tabOntoOverlap(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('tabOntoOverlap');
  const a = await openWindow('under', SIDE);
  const b = await openWindow('over', { ...SIDE, x: SIDE.x + 220 });
  const index = await newTab(ctx);
  const [id] = sessionIdsOfActiveTab(ctx);
  const before = await windowLabels();
  await dragTab(ctx, index, { x: SIDE.x + 320, y: SIDE.y + 15 });
  await c.step('one window takes it', () => until(async () => (await a.tabs()).length + (await b.tabs()).length === 3, 'the tab in one of them', 10000, 100));
  const counts = [(await a.tabs()).length, (await b.tabs()).length];
  c.note(`tabs: under ${counts[0]}, over ${counts[1]}`);
  c.ok(counts.includes(2) && counts.includes(1), `tabs: under ${counts[0]}, over ${counts[1]}`);
  const owner = (await sessions()).find((s) => s.id === id)?.owner;
  c.ok(owner === (counts[0] === 2 ? 'under' : 'over'), `the shell went to ${owner}`);
  c.ok(ctx.tm.tabCount === 1, `the main window has ${ctx.tm.tabCount} tabs`);
  c.ok((await windowLabels()).length === before.length, 'a window was opened for it as well');
  return c.result();
}

const last = (xs: number[]): number | undefined => xs[xs.length - 1];

const TICKS = `import itertools, sys, time
for i in itertools.count():
    print("tick", i, flush=True)
    time.sleep(0.02)
`;

/** Torn off while one pane counts and another pings: every count arrives once, in order, and both go on. */
export async function tearOffDuringOutput(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('tearOffDuringOutput');
  const ticks = await writeFile('ticks.py', TICKS);
  const w = await openWindow('receiver', SIDE);
  const index = await newTab(ctx);
  await split(ctx, 0, 'vertical');
  await ctx.main.run(0, `python "${ticks}"`);
  await ctx.main.run(1, 'ping -t 127.0.0.1');
  await ctx.main.waitForBuffer(0, /^tick 20$/m, 10000);
  await ctx.main.waitForBuffer(1, /Reply from 127\.0\.0\.1/, 10000);
  await dragTab(ctx, index, { x: SIDE.x + 250, y: SIDE.y + 15 });
  await c.step('the receiver takes the tab', () => until(async () => (await w.tabs()).length === 2, 'two tabs there', 10000, 100));
  const tab = (await w.tabs()).findIndex((t) => t.active);
  const counted = async () => [...(await w.text(0, tab)).matchAll(/^tick (\d+)$/gm)].map((m) => Number(m[1]));
  const atMove = last(await counted()) ?? 0;
  await c.step('the count goes on there', () => until(async () => (last(await counted()) ?? 0) > atMove + 50, 'more ticks', 10000, 100));
  const seen = await counted();
  const gaps = seen.filter((n, i) => i > 0 && n !== nth(seen, i - 1) + 1).length;
  c.ok(seen[0] === 0 && gaps === 0, `the count has ${gaps} gap(s) or repeat(s) from ${seen[0]} to ${last(seen)}`);
  c.note(`ticks 0..${last(seen)} in order, moved at about ${atMove}`);
  const replies = async () => ((await w.text(1, tab)).match(/Reply from 127\.0\.0\.1/g) ?? []).length;
  const r0 = await replies();
  await c.step('ping goes on there', () => until(async () => (await replies()) >= r0 + 2, 'more replies', 10000, 200));
  await w.focus(0);
  await w.input.key('Ctrl+C');
  await w.focus(1);
  await w.input.key('Ctrl+C');
  return c.result();
}

const CONTENT = `import sys, time
from termpaper import Termpaper
tp = Termpaper()
tp.content(0, '<div style="color:#cdd6f4;font:14px monospace">consent probe %s</div>' % sys.argv[1], cb=1)
print("CONTENT-SENT", sys.argv[1], flush=True)
# With a second argument, a second content that many seconds on, in the same run.
if len(sys.argv) > 2:
    time.sleep(float(sys.argv[2]))
    tp.content(1, '<div style="color:#cdd6f4;font:14px monospace">consent probe %s later</div>' % sys.argv[1], cb=1)
    print("CONTENT-SENT", sys.argv[1], "later", flush=True)
time.sleep(1)
`;

/**
 * Allow, given in one window, goes with the tab for the program's run (Allow Page Content's Ask First asks
 * once each time a program runs): the run's next content, sent once the tab is in the other window, shows
 * there without asking.
 */
export async function consentCarried(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentCarried');
  updateSetting('allowPageContent', 'ask');
  const program = await writeFile('consent_probe.py', CONTENT);
  const w = await openWindow('allowed', SIDE);
  const index = await newTab(ctx);
  const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
  await ctx.main.run(0, `python "${program}" 1 12`);
  const bar = await c.step('the pane asks', () => until(() => leaf.container.querySelector<HTMLElement>('.consent-bar'), 'the consent bar', 15000, 50));
  if (!bar) return c.result();
  const allow = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Allow')!;
  await ctx.main.input.click(allow);
  await c.step('Allow takes the bar away', () => until(() => !leaf.container.querySelector('.consent-bar'), 'the bar to go', 5000, 50));
  c.ok(leaf.protocol.userConsent() === 'y', `the pane's consent is ${leaf.protocol.userConsent()}`);
  await c.step('content shows in this window', () => until(() => leaf.container.querySelectorAll('iframe').length > 0, 'a frame', 15000, 50));
  // The program still running (its second content 12 s on): the tab to the other window.
  await dragTab(ctx, index, { x: SIDE.x + 250, y: SIDE.y + 15 });
  await c.step('the other window takes the tab', () => until(async () => (await w.tabs()).length === 2, 'two tabs there', 10000, 100));
  const tab = (await w.tabs()).findIndex((t) => t.active);
  const framesBefore = nth(await w.panes(tab), 0).frames;
  await c.step('the run sends its next content there', () => w.waitForBuffer(0, /^CONTENT-SENT 1 later$/m, 20000));
  await c.step('its content shows there, not asked again', () => until(() =>
    frameEval<boolean>('allowed', "/consent probe 1 later/.test(document.body && document.body.textContent || '') || null"), 'the new content', 10000, 200));
  const after = nth(await w.panes(tab), 0);
  c.note(`frames in the carried pane: ${framesBefore} before, ${after.frames} after`);
  c.ok(!after.consentBar, 'the other window asked again');
  return c.result();
}

/**
 * A tab torn off while its pane's consent bar waits: the held output goes with it, the other window asks
 * again, and Allow there shows the content and the output after it.
 */
export async function consentHeldCarried(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentHeldCarried');
  updateSetting('allowPageContent', 'ask');
  const w = await openWindow('held', SIDE);
  const index = await newTab(ctx);
  const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
  await ctx.main.run(0, `type "${examples()}\\hello-world.tans" & echo HELLO-DONE`);
  const bar = await c.step('the pane asks', () => until(() => leaf.container.querySelector<HTMLElement>('.consent-bar'), 'the consent bar', 15000, 50));
  if (!bar) {
    c.note(`the pane ends: ${JSON.stringify((await ctx.main.text(0)).trimEnd().slice(-300))}`);
    return c.result();
  }
  await dragTab(ctx, index, { x: SIDE.x + 250, y: SIDE.y + 15 });
  await c.step('the other window takes the tab', () => until(async () => (await w.tabs()).length === 2, 'two tabs there', 10000, 100));
  const tab = (await w.tabs()).findIndex((t) => t.active);
  const carried = await c.step('it asks again there, showing nothing yet', () =>
    until(async () => { const p = nth(await w.panes(tab), 0); return p.consentBar ? p : null; }, 'the consent bar there', 10000, 100));
  c.ok(!!carried && carried.frames === 0, `frames in the carried pane before Allow: ${carried?.frames}`);
  c.ok(!/^HELLO-DONE$/m.test(await w.text(0)), 'the held output showed there before Allow');
  const pressed = await evalIn<boolean>('held', "(() => { const b = [...document.querySelectorAll('.consent-bar button')].find((b) => b.textContent === 'Allow'); if (!b) return false; b.click(); return true; })()");
  c.ok(pressed, 'no Allow button there');
  // Shown, then frozen to a still at cmd.exe's next prompt (its OSC 9;9 is a prompt mark): an item either way.
  await c.step('Allow there shows the content', () => until(() =>
    evalIn<boolean>('held', "document.querySelectorAll('.termpaper-content-item').length > 0 || null"), 'the content', 15000, 200));
  await c.step('and the output after it, and the prompt', async () => {
    await w.waitForBuffer(0, /^HELLO-DONE$/m, 10000);
    return w.prompt(0, 10000);
  });
  return c.result();
}
