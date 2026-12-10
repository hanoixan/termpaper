/**
 * Pages (sub-project D backlog): clicks into line feed content (calc, edit)
 * and into a canvas page (paint), files dropped on content (drop), and
 * pages under first focus and modal focus (RFC 7.4: firstFocus).
 */
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import type { ViewLeaf } from '../../split-view';
import { cellMetrics } from '../../cell-metrics';
import { chordEvents, textEvents } from '../../harness/events';
import { cdp } from '../../harness/input';
import { wheelGesture } from '../../wheel-gesture';
import { until } from '../../harness/wait';
import { Checks, Ctx, examples, newTab, sleep, split, writeFile } from '../app';
import { elementInFrame, frameEval, frameEvalAll, frameKeys } from '../frames';
import { nth } from '../../bounds';

const leafOf = (ctx: Ctx, pane = 0): ViewLeaf => nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), pane);

/** The pane's (last) line feed frame, once its page has `selector`. */
async function contentFrame(leaf: ViewLeaf, selector: string): Promise<HTMLIFrameElement> {
  const frame = await until(() => {
    const frames = leaf.container.querySelectorAll('iframe');
    return frames[frames.length - 1] ?? null;
  }, 'a content frame', 20000, 50);
  await until(() => frameEval<boolean>(null, `!!document.querySelector(${JSON.stringify(selector)}) || null`), `${selector} in the frame`, 10000, 100);
  return frame;
}

/**
 * calc.py, under first focus (RFC 7.4): clicks on its buttons work out 7+8 with no click first, and keys typed
 * at the terminal work out 2*3; the page never takes the keyboard. The program prints each.
 */
export async function clickCalc(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('clickCalc');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  await w.run(0, `python ${examples()}\\calc.py`);
  const frame = await c.step('the calculator shows', () => contentFrame(leaf, '.calc'));
  if (!frame) return c.result();
  const button = async (key: string) => {
    const p = await elementInFrame(null, frame.getBoundingClientRect(), `button[onclick="press('${key}')"]`);
    if (!p) throw new Error(`no ${key} button`);
    return p;
  };
  // Its key handler is registered once the page has run: the pane's key page is outlined then.
  await c.step('it is offered the keys', () => until(() => frame.closest('.termpaper-key-page') ?? null, 'the key page outline', 10000, 50));
  for (const key of ['7', '+', '8', '=']) await w.input.click(await button(key));
  await c.step('clicks on its buttons reach the program: it prints 7+8 = 15', () => w.waitForBuffer(0, /7\s*\+\s*8\s*=\s*15/, 10000));
  c.ok(document.activeElement !== frame, 'a click on a button gave the page the keyboard');
  leaf.terminal.focus();
  await w.input.type('2*3=');
  await c.step('keys typed at the terminal reach it: it prints 2×3 = 6', () => w.waitForBuffer(0, /2\s*×\s*3\s*=\s*6/, 10000));
  await w.input.key('Ctrl+C');
  return c.result();
}

/** edit.py: a click into the editor, typing and Ctrl+S save the file. */
export async function clickEdit(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('clickEdit');
  const file = await writeFile('edit-target.txt', 'first line\r\n');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  await w.run(0, `python ${examples()}\\edit.py "${file}"`);
  const frame = await c.step('the editor shows the file', () => contentFrame(leaf, '#content:not([readonly])'));
  if (!frame) return c.result();
  const content = await elementInFrame(null, frame.getBoundingClientRect(), '#content');
  await w.input.click(content!);
  await c.step('the click gives the editor the keyboard', () => until(() => document.activeElement === frame, 'the frame focused', 3000, 20));
  await w.input.key('Ctrl+End');
  await w.input.type('hello-edit');
  await w.input.key('Ctrl+S');
  await split(ctx, 0, 'horizontal');
  const check = async () => {
    await w.run(1, `type "${file}"`);
    return w.waitForBuffer(1, /hello-edit/, 3000).then(() => true, () => false);
  };
  await c.step('Ctrl+S saved what was typed', () => until(check, 'the file to hold the typing', 15000, 500));
  return c.result();
}

/**
 * paint.py, under first focus (RFC 7.4): a press on the picture goes to the page and gives it no keyboard,
 * keys typed at the terminal are offered to it, and a press beside it goes to the program.
 */
export async function clickPaint(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('clickPaint');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  await w.run(0, `python ${examples()}\\canvas\\paint.py --mouse`);
  await c.step('the picture shows', () => w.waitForBuffer(0, /^\.{60}$/m, 20000));
  await until(() => leaf.canvas.handler.host.liveRecords().length > 0, 'a live canvas page', 10000, 50).catch(() => null);
  const t = leaf.terminal;
  const b = t.buffer.active;
  let first = -1;
  for (let i = 0; i < b.length; i++) if (/^\.{60}$/.test(b.getLine(i)?.translateToString(true) ?? '')) { first = i; break; }
  const cell = cellMetrics(t)!;
  const screen = t.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
  const at = (row: number, col: number) => ({ x: screen.left + (col + 0.5) * cell.width, y: screen.top + (row - b.viewportY + 0.5) * cell.height });
  const reports = async () => ((await w.text(0)).match(/program got mouse press at/g) ?? []).length;
  const before = await reports();
  // The page has a key handler once it has run (and announced it): the pane's screen is outlined then.
  await c.step('it is offered the keys', () => until(() => t.element!.querySelector('.termpaper-key-page-box'), 'the key page outline', 10000, 50));
  // A hook of the test's, beside the page's own: it hears every key offered, and leaves each to the page's.
  await frameEvalAll(null, '(window.__keys = [], termpaper.onKey((k) => { window.__keys.push(k.key); return false; }), true)');
  t.focus();
  await w.input.click(at(first + 5, 30));
  c.ok((await reports()) === before, 'the press on the picture was reported to the program');
  c.ok(document.activeElement === t.textarea && !leaf.canvas.router?.focusedCanvas, 'a press on the picture gave its page the keyboard');
  // Keys typed at the terminal are offered to the page: no click, no Escape.
  await w.input.type('xyz');
  const heard = await until(() => frameEval<string[]>(null, 'window.__keys && window.__keys.length >= 3 ? window.__keys : null'), 'the page to hear xyz', 3000, 50).catch(() => null);
  c.ok(JSON.stringify(heard) === '["x","y","z"]', `the page heard ${JSON.stringify(heard)}`);
  await w.input.click(at(first + 11, 5));
  await c.step('a press beside it goes to the program', () => until(async () => (await reports()) > before, 'a reported press', 5000, 50));
  await w.input.key('Ctrl+C');
  return c.result();
}

/**
 * First focus and modal focus (RFC 7.4), with harness/checks/assets/focus_pages.py and trusted input: a
 * first-focus page keeps the key x and leaves the rest, takes the click on its button without the keyboard,
 * keeps wheel turns down and leaves those up (the pane scrolls); a modal page lets the wheel scroll the pane,
 * takes the keyboard with a click and gives it back on Escape; a first-focus canvas page takes a press on its
 * cells without the keyboard.
 */
export async function firstFocus(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('firstFocus');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  const t = leaf.terminal;
  const b = t.buffer.active;
  await w.run(0, `python ${examples()}\\..\\harness\\checks\\assets\\focus_pages.py`);
  await c.step('the pages show', () => w.waitForBuffer(0, /^focus-pages ready/m, 30000));
  const frames = await c.step('two content frames', () => until(() => {
    const found = [...leaf.container.querySelectorAll<HTMLIFrameElement>('.termpaper-content-item iframe')];
    return found.length >= 2 ? found : null;
  }, 'two content frames', 10000, 50));
  if (!frames) return c.result();
  const [first, modal] = [frames[0]!, frames[1]!];
  await c.step('the first page is the key page, outlined', () => until(() => first.closest('.termpaper-key-page'), 'the key page outline', 10000, 50));
  const shown = (re: RegExp) => w.waitForBuffer(0, re, 10000);
  t.focus();
  await w.input.type('x');
  await c.step('x is kept by the page', () => shown(/^heard key x/m));
  await w.input.type('y');
  await c.step('y is left: the program reads it as typed', () => shown(/^typed 'y'/m));
  c.ok(!/typed 'x'/.test(await w.text(0)), 'the page kept x, but the program read it too');
  await w.input.click(first);
  await c.step('a click on its button reaches the page', () => shown(/^heard click/m));
  c.ok(document.activeElement === t.textarea, 'the click gave the page the keyboard');
  await w.input.type('z');
  await c.step('keys still reach the program after the click', () => shown(/^typed 'z'/m));
  await w.input.wheel(first, 120);
  await c.step('a wheel turn down is the page\'s', () => shown(/^heard wheel down/m));
  c.ok(b.viewportY === b.baseY, 'a turn the page kept scrolled the pane');
  await w.input.wheel(first, -40);
  await c.step('a turn up is left: the pane scrolls back', () => until(() => b.viewportY < b.baseY || null, 'the pane scrolled back', 5000, 20));
  // Typing while scrolled back (the mini split has the keyboard) is offered to the key page as ever: x is
  // kept by the page, and q reaches the program (review I2).
  const heardX = async () => ((await w.text(0)).match(/^heard key x/gm) ?? []).length;
  const before = await heardX();
  await w.input.type('x');
  await c.step('x typed while scrolled back is kept by the page', () => until(async () => (await heardX()) > before || null, 'heard key x again', 10000, 50));
  await w.input.type('q');
  await c.step('typing still reaches the program', () => shown(/^typed 'q'/m));
  // The modal page leaves the wheel to the terminal: a turn down over it brings the pane to its end.
  await w.input.wheel(modal, 4000);
  await c.step('the pane back at its end', () => until(() => b.viewportY === b.baseY || null, 'the pane at its end', 5000, 20));
  await w.input.wheel(modal, -40);
  await c.step('the wheel over a modal page scrolls the pane', () => until(() => b.viewportY < b.baseY || null, 'the pane scrolled back', 5000, 20));
  await w.input.wheel(modal, 4000);
  await c.step('and back to its end', () => until(() => b.viewportY === b.baseY || null, 'the pane at its end', 5000, 20));
  await w.input.click(modal);
  await c.step('a click on a modal page reaches it', () => shown(/^heard modal click/m));
  await c.step('and gives it the keyboard', () => until(() => document.activeElement === modal || null, 'the modal frame focused', 3000, 20));
  await frameKeys(null, chordEvents('Escape'));
  await c.step('Escape gives the keyboard back', () => until(() => document.activeElement === t.textarea || null, 'the terminal focused', 3000, 20));
  let row = -1;
  for (let i = 0; i < b.length; i++) if (/^\.{20}$/.test(b.getLine(i)?.translateToString(true) ?? '')) { row = i; break; }
  const cell = cellMetrics(t)!;
  const screen = t.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
  c.ok(row >= 0, 'the canvas page\'s cells are not in the buffer');
  await w.input.click({ x: screen.left + 10.5 * cell.width, y: screen.top + (row - b.viewportY + 0.5) * cell.height });
  await c.step('a press on the canvas page\'s cells reaches it', () => shown(/^heard canvas press at \d+,\d+/m));
  c.ok(document.activeElement === t.textarea && !leaf.canvas.router?.focusedCanvas, 'the press gave the canvas page the keyboard');
  // Two panes: with the other pane focused, a click on the page's button gives its pane the keyboard (the
  // pane's terminal, never the page), so the next key reaches this program, not the other pane's shell (review I1).
  const other = await split(ctx, 0, 'vertical');
  const otherLeaf = leafOf(ctx, other);
  await w.focus(other);
  c.ok(document.activeElement === otherLeaf.terminal.textarea, 'the other pane does not have the keyboard');
  await w.input.click(first);
  await c.step('the click activates the page\'s pane', () => until(() => document.activeElement === t.textarea || null, 'the first pane focused', 3000, 20));
  await w.input.type('v');
  await c.step('the next key reaches this pane\'s program', () => shown(/^typed 'v'/m));
  c.ok(!/>v\s*$/m.test(await w.text(other)), 'the key went to the other pane');
  // Ctrl+C is offered like any key (RFC 7.4): the page keeps the first, and the program runs on; it leaves the
  // second, which the client raises as the system would have, and the program ends.
  await w.input.key('Ctrl+C');
  await c.step('the page keeps the first Ctrl+C', () => shown(/^heard ctrl\+c kept/m));
  await w.input.type('r');
  await c.step('and the program runs on', () => shown(/^typed 'r'/m));
  await w.input.key('Ctrl+C');
  await c.step('the next is left by the pages, and ends the program', () => shown(/^focus-pages done/m));
  return c.result();
}

/**
 * drop.py: files dropped on the content reach the program (twice
 * running, and one of 7 MB), and one of 8 MB is refused with the page saying
 * so. A DevTools drop is a drag at the renderer, as WebView2's own drop from
 * the desktop is now that Tauri's drop handler is off.
 */
export async function fileDrop(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('fileDrop');
  const tiny = await writeFile('drop-tiny.txt', 'a file to drop');
  const seven = await writeFile('drop-7mb.bin', new Uint8Array(7 * 1024 * 1024).fill(65));
  const eight = await writeFile('drop-8mb.bin', new Uint8Array(8 * 1024 * 1024).fill(66));
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  await w.run(0, `python ${examples()}\\drop.py`);
  const frame = await c.step('the drop area shows', () => contentFrame(leaf, '#out'));
  if (!frame) return c.result();
  const r = frame.getBoundingClientRect();
  const centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  const shown = () => frameEval<string>(null, "(document.getElementById('out') || {}).textContent || null");
  // With Tauri's drop handler off (every window), a drop from the desktop is WebView2's own: a drag at the
  // renderer, as this one is. A real Explorer drag is still a person's check.
  const received = async () => ((await w.text(0)).match(/^drop-tiny\.txt {2}14 bytes/gm) ?? []).length;
  const before = await received();
  await w.input.dropFiles(centre, [tiny]);
  await c.step('a file dropped on the content (a drag at the renderer) reaches the program',
    () => until(async () => (await received()) > before, 'the program to get the file', 10000, 100));
  const again = await received();
  await w.input.dropFiles(centre, [tiny]);
  await c.step('a second drop reaches it too',
    () => until(async () => (await received()) > again, 'the program to get the file again', 10000, 100));
  await w.input.dropFiles(centre, [seven]);
  const progress = () => invoke<{ accepted: number; done: number }>('pty_input_progress', { sessionId: leaf.sessionId });
  const p0 = await progress();
  const t0 = performance.now();
  const got = await c.step('a 7 MB file reaches the program', () => w.waitForBuffer(0, /^drop-7mb\.bin {2}7340032 bytes/m, 180000));
  const p1 = await progress();
  c.note(`the 7 MB drop: ${got ? `reached the program in ${Math.round(performance.now() - t0)} ms` : 'did not reach the program'}; ` +
    `input to the pty meanwhile ${p1.accepted - p0.accepted} bytes accepted, ${p1.done - p0.done} written`);
  await w.input.dropFiles(centre, [eight]);
  await c.step('an 8 MB file is refused, and the page says so', () =>
    until(() => shown().then((t) => (t && /too large/.test(t) ? t : null)), 'the page to say it is too large', 10000, 200));
  c.note(`the page shows: ${JSON.stringify((await shown()) ?? '')}`);
  c.ok(!/^drop-8mb\.bin /m.test(await w.text(0)), 'the 8 MB file reached the program');
  await w.input.key('Ctrl+C');
  return c.result();
}

/** A canvas page that hands each dropped file to its program, which prints its name and size. */
const CANVAS_DROP = `import sys
sys.path.insert(0, sys.argv[1])
from _common import draw_in_place, page, start, wait, write
tp = start()
tp.canvas(1, page("g.fillStyle = '#246'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate();"), 320, 160)
tp.texture(1, 1, rows=6, cols=30, scale="stretch", interactive=True)
def draw():
    with tp.drawing(1):
        write("\\n".join("#" * 30 for _ in range(6)) + "\\n")
draw_in_place(tp, draw, rows=6, lines_under=0)
tp.on("@drop", lambda d: print("CANVAS-DROP", d["name"], d["size"], flush=True), canvas=True)
print("CANVAS-DROP-UP", flush=True)
wait(tp)
`;

/** A file dropped on a canvas page's picture reaches the page, and through it the program. */
export async function canvasDrop(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('canvasDrop');
  const program = await writeFile('canvas_drop.py', CANVAS_DROP);
  const file = await writeFile('drop-canvas.txt', 'dropped on a canvas page');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  await w.run(0, `python "${program}" "${examples()}\\canvas"`);
  await c.step('the picture shows', () => w.waitForBuffer(0, /^#{30}$/m, 20000));
  await until(() => leaf.canvas.handler.host.liveRecords().length > 0, 'a live canvas page', 10000, 50).catch(() => null);
  const t = leaf.terminal;
  const b = t.buffer.active;
  let first = -1;
  for (let i = 0; i < b.length; i++) if (/^#{30}$/.test(b.getLine(i)?.translateToString(true) ?? '')) { first = i; break; }
  const cell = cellMetrics(t)!;
  const screen = t.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
  await w.input.dropFiles({ x: screen.left + 10.5 * cell.width, y: screen.top + (first - b.viewportY + 2.5) * cell.height }, [file]);
  await c.step('the program hears the drop', () => w.waitForBuffer(0, /^CANVAS-DROP drop-canvas\.txt 24$/m, 15000));
  await w.input.key('Ctrl+C');
  return c.result();
}

/**
 * The focus check's by-hand step, as a user's hand does it (trusted mouse moves, wheel turns and presses
 * through DevTools, which never take the OS focus; the owner's Windows retest): the key page's outline is a dotted
 * border over the page's box, seen on screen; the canvas page's cells show no glyph over it; wheel turns outside a
 * page are never the page's, right after turns over it or once the pointer comes over it; and a modal page's first
 * click gives it the keyboard and the solid outline, and keeps it when the terminal is focused right after (as a
 * window's activation does in WebView2), so Escape reaches the page, not the program.
 */
export async function focusByHand(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('focusByHand');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  const t = leaf.terminal;
  const b = t.buffer.active;
  await w.run(0, `python ${examples()}\\..\\harness\\checks\\assets\\focus_pages.py`);
  await c.step('the pages show', () => w.waitForBuffer(0, /^focus-pages ready/m, 30000));
  const frames = await c.step('two content frames', () => until(() => {
    const found = [...leaf.container.querySelectorAll<HTMLIFrameElement>('.termpaper-content-item iframe')];
    return found.length >= 2 ? found : null;
  }, 'two content frames', 10000, 50));
  if (!frames) return c.result();
  const [first, modal] = [frames[0]!, frames[1]!];
  const screenEl = t.element!.querySelector<HTMLElement>('.xterm-screen')!;
  const screen = () => screenEl.getBoundingClientRect();
  const centre = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const count = async (re: RegExp) => ((await w.text(0)).match(re) ?? []).length;
  const shown = (re: RegExp) => w.waitForBuffer(0, re, 10000);
  t.focus();
  // A point on the terminal's text, outside every page: the screen's first row (filler).
  const outside = () => ({ x: screen().left + 40, y: screen().top + 8 });
  await w.input.moveTo(outside(), false);

  // 1. The key page's outline is drawn around its box, over the page (the owner saw none on the blue page, and the
  //    canvas page's was the pane's whole screen). Its edge's pixels change with it: it is seen.
  const wrapper = first.closest<HTMLElement>('.termpaper-content-item')!;
  await c.step('the blue page is the key page', () => until(() => wrapper.classList.contains('termpaper-key-page') || null, 'the key page', 10000, 50));
  const after = getComputedStyle(wrapper, '::after');
  c.ok(after.borderTopStyle === 'dotted' && after.position === 'absolute' && Number(after.zIndex) > 0,
    `the key page's outline is not a dotted border over the page: ${after.borderTopStyle} ${after.position} z ${after.zIndex}`);
  const edge = (r: DOMRect) => ({ x: Math.round(r.left) + 2, y: Math.round(r.top), width: Math.round(r.width) - 4, height: 1 });
  const seen = async (el: HTMLElement, toggle: (on: boolean) => void) => {
    const with_ = await pixels(edge(el.getBoundingClientRect()));
    toggle(false);
    await sleep(100);
    const without = await pixels(edge(el.getBoundingClientRect()));
    toggle(true);
    await sleep(100);
    return with_ !== without;
  };
  c.ok(await seen(wrapper, (on) => wrapper.classList.toggle('termpaper-key-page', on)), 'the blue page\'s key page outline cannot be seen on screen');
  // The canvas page (which has no key handler, so is never the key page here; its outline's place is
  // tests/canvas/input-router.test.ts's): its cells show the page only, no glyph of the program's over it (the
  // dotted rows the owner saw). Its right end, past its text, is its background alone.
  const record = leaf.canvas.handler.host.liveRecords()[0];
  const area = record ? leaf.canvas.router?.areaOf(record) : null;
  c.ok(!!area, 'the canvas page is not on screen');
  if (area) {
    const colours = await colourCount({ x: Math.round(area.right) - 28, y: Math.round(area.top) + 3, width: 24, height: Math.round(area.bottom - area.top) - 6 });
    c.ok(colours <= 2, `the canvas page's background shows ${colours} colours: glyphs are drawn over it`);
  }
  await w.input.moveTo(outside(), false);

  // 2. Wheel turns outside the blue page never reach it: right after turns over it (the engine keeps a turn's
  //    target for a moment), and once the pointer comes over it after turns outside.
  let before = await count(/^heard wheel down/gm);
  await w.input.wheel(first, 120);
  await c.step('a turn over the blue page reaches it', () => until(async () => (await count(/^heard wheel down/gm)) > before || null, 'heard wheel down', 5000, 50));
  // The same gesture going on with the pointer off the page is still the page's (final review F4) ...
  before = await count(/^heard wheel down/gm);
  await w.input.wheel(outside(), 120);
  await c.step('the gesture begun on the blue page stays its own off it', () => until(async () => (await count(/^heard wheel down/gm)) > before || null, 'heard wheel down', 5000, 50));
  // ... and a new one, after a pause, begun off it, is not.
  await sleep(700);
  before = await count(/^heard wheel down/gm);
  for (let i = 0; i < 4; i++) await w.input.wheel(outside(), 120);
  await sleep(700);
  c.ok(await count(/^heard wheel down/gm) === before, `turns begun outside the blue page reached it: ${(await count(/^heard wheel down/gm)) - before}`);
  before = await count(/^heard wheel down/gm);
  await w.input.moveTo(centre(first.getBoundingClientRect()), false);
  await sleep(1000);
  c.ok(await count(/^heard wheel down/gm) === before, `the pointer coming over the blue page after turns outside brought it turns: ${(await count(/^heard wheel down/gm)) - before}`);

  // 2b. The owner's own: the wheel spun over the text below the pages, with the pane at its bottom (nothing can
  //     scroll), then the pointer put on the blue page while the spun wheel still turns (a free-spinning wheel
  //     goes on sending turns after the finger leaves it). Those turns are the spin's, which began off the page:
  //     none is offered to it, and the pane does not scroll. A new turn there, after a pause, is the page's.
  await until(() => b.viewportY === b.baseY || null, 'the pane at its bottom', 5000, 20);
  const cellH = cellMetrics(t)!.height;
  const blueBottom = Math.max(...frames.map((f) => f.getBoundingClientRect().bottom), area ? area.bottom : 0);
  const spun = { x: screen().left + 60, y: Math.min(blueBottom + cellH * 1.5, screen().bottom - cellH * 0.5) };
  before = await count(/^heard wheel down/gm);
  for (let i = 0; i < 6; i++) await w.input.wheel(spun, 120);
  for (let i = 0; i < 4; i++) await w.input.wheel(first, 120); // the spin's last turns, with the pointer over the page
  await sleep(1500);
  const replayed = (await count(/^heard wheel down/gm)) - before;
  c.ok(replayed === 0, `turns of a spin begun below the pages reached the blue page: ${replayed}`);
  c.ok(b.viewportY === b.baseY, 'the pane scrolled at its bottom');
  before = await count(/^heard wheel down/gm);
  await w.input.wheel(first, 120);
  await c.step('a new turn over the blue page, after the spin, is its', () => until(async () => (await count(/^heard wheel down/gm)) > before || null, 'heard wheel down', 5000, 50));
  // The same from the mini split, with the pane scrolled back: a spin begun over the strip reaches no page above it.
  await w.input.wheel(first, -40);
  await until(() => b.viewportY < b.baseY || null, 'scrolled back', 5000, 20);
  const strip = leaf.container.querySelector<HTMLElement>('.mini-split');
  if (strip && first.getBoundingClientRect().height > 0) {
    before = await count(/^heard wheel down/gm);
    const heard: string[] = [];
    const hear = (e: Event) => {
      const g = wheelGesture(e);
      const o = g.origin as Element | null;
      heard.push(`${(e.target as Element).className.toString().split(' ')[0]} t${Math.round(e.timeStamp)} g${g.id}${g.first ? '*' : ''} from ${o?.className?.toString().split(' ')[0]}`);
    };
    window.addEventListener('wheel', hear, { capture: true, passive: true });
    await sleep(500); // the turn that scrolled back is a gesture of its own
    const sr = strip.getBoundingClientRect();
    await w.input.wheel({ x: sr.left + 60, y: sr.top + sr.height / 2 }, 1);
    for (let i = 0; i < 3; i++) await w.input.wheel(first, 120);
    await sleep(1000);
    window.removeEventListener('wheel', hear, { capture: true });
    c.ok((await count(/^heard wheel down/gm)) === before, `turns of a spin begun over the mini split reached the blue page: ${heard.join('; ')}`);
  } else c.note('scrolled back: no strip with the blue page above it to try');
  await sleep(500);
  await w.input.wheel(outside(), 4000); // back to the bottom, over text
  await until(() => b.viewportY === b.baseY || null, 'the pane at its bottom again', 5000, 20);

  // 3. A modal page's first click gives it the keyboard and the strong outline at once, and keeps it when the window's
  //    activation then puts the keyboard back on the terminal (WebView2 restores the element focused before).
  await w.input.wheel(modal, 4000);
  await until(() => b.viewportY === b.baseY || null, 'the pane at its end', 5000, 20);
  await sleep(700);
  const restore = () => setTimeout(() => t.focus(), 0);
  modal.closest('.termpaper-content-item')!.addEventListener('pointerdown', restore, { once: true, capture: true });
  await w.input.click(modal);
  await c.step('the click reaches the modal page', () => shown(/^heard modal click/m));
  await sleep(500);
  c.ok(document.activeElement === modal, `the first click left the keyboard with ${document.activeElement?.tagName}.${document.activeElement?.className}`);
  const modalWrapper = modal.closest<HTMLElement>('.termpaper-content-item')!;
  const strong = getComputedStyle(modalWrapper, '::after');
  c.ok(modalWrapper.classList.contains('termpaper-iframe-focused') && strong.borderTopStyle === 'solid',
    `the modal page with the keyboard has no strong outline: ${strong.borderTopStyle}`);
  await w.input.key('Escape');
  await c.step('Escape after the first click reaches the modal page', () => shown(/^heard modal key Escape/m));
  c.ok(!/typed '\\x1b'/.test(await w.text(0)), 'Escape after the first click reached the program');
  await c.step('Escape gives the keyboard back', () => until(() => document.activeElement === t.textarea || null, 'the terminal focused', 3000, 20));
  await w.input.key('Ctrl+C');
  await c.step('the page keeps the first Ctrl+C', () => shown(/^heard ctrl\+c kept/m));
  await w.input.key('Ctrl+C');
  await c.step('the program ends', () => shown(/^focus-pages done/m));
  return c.result();
}

/** How many colours the screen shows in `clip` (client pixels). */
async function colourCount(clip: { x: number; y: number; width: number; height: number }): Promise<number> {
  const png = await pixels(clip);
  const bytes = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmap, 0, 0);
  const d = g.getImageData(0, 0, bitmap.width, bitmap.height).data;
  const seen = new Set<number>();
  for (let i = 0; i < d.length; i += 4) seen.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!);
  return seen.size;
}

/** The screen's pixels in `clip` (client pixels), as a string to compare. */
async function pixels(clip: { x: number; y: number; width: number; height: number }): Promise<string> {
  const { data } = await cdp<{ data: string }>('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
  return data;
}

/**
 * Content under the text (RFC 8.4): masked.py places a page under a coloured bar. Its frame lies under the
 * pane's canvas, whose default background is transparent meanwhile; whatever is topmost where the page is, is its
 * shield (over the WebGL addon's link layer, a canvas at z-index 2 that took real presses before: focus.json
 * by-hand).
 */
export async function underText(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('underText');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  await w.run(0, `python ${examples()}\\masked.py`);
  await c.step('the program ends', () => w.waitForBuffer(0, /^more plain text/m, 30000));
  const items = await c.step('two items under the text', () => until(() => {
    const found = [...leaf.container.querySelectorAll<HTMLElement>('.termpaper-content-item.termpaper-content-under')];
    return found.length >= 2 ? found : null;
  }, 'two items under the text', 10000, 50));
  if (!items) return c.result();
  const picture = items[1]!.querySelector<HTMLElement>('.termpaper-content-frame')!;
  c.ok(getComputedStyle(picture).zIndex === '-1', 'the page is not under the canvas');
  c.ok(leaf.renderer.transparentBackground, 'the pane\'s default background is not transparent');
  // A live page, in a tab of its own: the topmost element over it is its shield.
  await newTab(ctx);
  const live = leafOf(ctx);
  await w.run(0, `python ${examples()}\\..\\harness\\checks\\assets\\focus_pages.py`);
  await c.step('the focus pages show', () => w.waitForBuffer(0, /^focus-pages ready/m, 30000));
  const shield = await c.step('a live page\'s shield', () => until(() => {
    const all = [...live.container.querySelectorAll<HTMLElement>('.termpaper-content-under [data-termpaper-shield]')];
    return all[all.length - 1] ?? null;
  }, 'a shield', 10000, 50));
  if (shield) {
    const r = shield.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    c.ok(top === shield, `the topmost element over the page is ${top?.className || top?.tagName}, not its shield`);
  }
  await w.input.key('Ctrl+C');
  await w.input.key('Ctrl+C');
  return c.result();
}
