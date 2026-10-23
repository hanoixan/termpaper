/**
 * Pages (sub-project D backlog): clicks into line feed content (calc, edit)
 * and into a canvas page (paint), and files dropped on content (drop_demo).
 */
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import type { ViewLeaf } from '../../split-view';
import { cellMetrics } from '../../cell-metrics';
import { chordEvents, textEvents } from '../../harness/events';
import { until } from '../../harness/wait';
import { Checks, Ctx, examples, newTab, split, writeFile } from '../app';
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

/** calc.py: a click gives the content the keyboard, clicks on its buttons work out 7+8, and the program prints it. */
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
  const display = await elementInFrame(null, frame.getBoundingClientRect(), '.display');
  await w.input.click(display!);
  await c.step('the click gives the content the keyboard', () => until(() => document.activeElement === frame, 'the frame focused', 3000, 20));
  for (const key of ['7', '+', '8', '=']) await w.input.click(await button(key));
  await c.step('clicks on its buttons reach the program: it prints 7+8 = 15', () => w.waitForBuffer(0, /7\s*\+\s*8\s*=\s*15/, 10000));
  await w.input.key('Escape');
  await c.step('Escape gives the keyboard back', () => until(() => document.activeElement === leaf.terminal.textarea, 'the terminal focused', 3000, 20));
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
  const frame = await c.step('the editor shows', () => contentFrame(leaf, '#content'));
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

/** paint.py: a press on the picture goes to the page (and gives it the keyboard), one beside it to the program. */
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
  await w.input.click(at(first + 5, 30));
  // Termpaper gave the page the keyboard: its frame is the focused element, and the router holds the page.
  const pageFocused = () => until(() => document.activeElement instanceof HTMLIFrameElement && !!leaf.canvas.router?.focusedCanvas,
    'the page to have the keyboard', 3000, 20);
  await c.step('a press on the picture gives its page the keyboard', pageFocused);
  c.ok((await reports()) === before, 'the press on the picture was reported to the program');
  // Keys go to the page's own frame (see frameKeys): typed letters reach the page, not the terminal.
  await frameEvalAll(null, "(window.__keys = [], addEventListener('keydown', (e) => window.__keys.push(e.key)), true)");
  await frameKeys(null, textEvents('xyz'));
  const heard = await until(() => frameEval<string[]>(null, 'window.__keys && window.__keys.length >= 3 ? window.__keys : null'), 'the page to hear xyz', 3000, 50).catch(() => null);
  c.ok(JSON.stringify(heard) === '["x","y","z"]', `the page heard ${JSON.stringify(heard)}`);
  c.ok(!/xyz/.test(await w.text(0)), 'keys typed into the page reached the terminal');
  // Escape, pressed in the page, gives the keyboard back (the page's runtime traps it).
  await frameKeys(null, chordEvents('Escape'));
  await c.step('Escape gives the keyboard back', () => until(() => document.activeElement === t.textarea, 'the terminal focused', 3000, 20));
  t.focus();
  await w.input.click(at(first + 11, 5));
  await c.step('a press beside it goes to the program', () => until(async () => (await reports()) > before, 'a reported press', 5000, 50));
  await w.input.key('Ctrl+C');
  return c.result();
}

/**
 * drop_demo.py: files dropped on the content reach the program (twice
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
  await w.run(0, `python ${examples()}\\drop_demo.py`);
  const frame = await c.step('the drop area shows', () => contentFrame(leaf, '#out'));
  if (!frame) return c.result();
  const r = frame.getBoundingClientRect();
  const centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  const shown = () => frameEval<string>(null, "(document.getElementById('out') || {}).textContent || null");
  // With Tauri's drop handler off (every window), a drop from the desktop is WebView2's own: a drag at the
  // renderer, as this one is. A real Explorer drag is still a person's check.
  const received = async () => ((await w.text(0)).match(/Received: drop-tiny\.txt/g) ?? []).length;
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
  const got = await c.step('a 7 MB file reaches the program', () => w.waitForBuffer(0, /Size: 7340032 bytes/, 180000));
  const p1 = await progress();
  c.note(`the 7 MB drop: ${got ? `reached the program in ${Math.round(performance.now() - t0)} ms` : 'did not reach the program'}; ` +
    `input to the pty meanwhile ${p1.accepted - p0.accepted} bytes accepted, ${p1.done - p0.done} written`);
  await w.input.dropFiles(centre, [eight]);
  await c.step('an 8 MB file is refused, and the page says so', () =>
    until(() => shown().then((t) => (t && /too large/.test(t) ? t : null)), 'the page to say it is too large', 10000, 200));
  c.note(`the page shows: ${JSON.stringify((await shown()) ?? '')}`);
  c.ok(!/Received: drop-8mb\.bin/.test(await w.text(0)), 'the 8 MB file reached the program');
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
tp.on("drop", lambda d: print("CANVAS-DROP", d["name"], d["size"], flush=True), canvas=True)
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
