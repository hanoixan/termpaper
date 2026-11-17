/**
 * The self-test's input: trusted keys, text, clicks, drags and drops sent
 * through WebView2's DevTools protocol (`selftest_cdp`), delivered inside the
 * renderer like a user's own, with no OS input. The window never becomes the
 * foreground window and the user's mouse and keyboard are never moved.
 *
 * Page focus is not OS focus: the first input event makes Chromium treat the
 * page as focused (document.hasFocus(), a focus event, xterm's focus report)
 * while the OS window stays inactive.
 *
 * Only in a --self-test run: the commands exist only there (src-tauri/src/self_test.rs).
 */
import { invoke } from '../invoke';
import { centerOf, chordEvents, clickEvents, dragEvents, heldKeyEvents, textEvents } from './events';
import type { ClickOptions, Point } from './events';

export type { Point } from './events';

type Json = Record<string, unknown>;

/** One DevTools method on window `label` (this window when null), or on an attached session. */
export function cdp<T = Json>(method: string, params: Json = {}, label: string | null = null, session: string | null = null): Promise<T> {
  return invoke<T>('selftest_cdp', { label, method, params, session });
}

/** Where to act: a point (client pixels of the window), an element of this window, or a selector. */
type Target = Point | Element | string;

/** `expression` evaluated in window `label`'s page (awaited); its value, or the exception it threw. */
export async function evalIn<T = unknown>(label: string | null, expression: string): Promise<T> {
  const reply = await cdp<{ result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
    'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, label,
  );
  if (reply.exceptionDetails) {
    throw new Error(`in ${label ?? 'this window'}: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? 'exception'}`);
  }
  return reply.result?.value as T;
}

interface DragOptions {
  steps?: number;
  /** A pause between moves, as a hand would make: some handlers throttle moves (the tab drag sends one per 50 ms). */
  stepMs?: number;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A paste event carrying `text`, at the focused element. Self-contained: it is also sent to other windows as source. */
function pasteInto(doc: Document, text: string): string {
  const data = new DataTransfer();
  data.setData('text/plain', text);
  const target = doc.activeElement || doc.body;
  target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  return target.tagName;
}

/**
 * Makes window `label`'s page count as focused (DevTools focus emulation), as
 * every window of a self-test run is from its start. A trusted click on a page
 * that is not focused gives it a user activation with which a frame's
 * `window.focus()` activates the OS window: the foreground moves. Focused, the
 * page's own focus calls stay inside it. Throws if the page still does not
 * report focus, so no trusted click is ever sent to it.
 */
export async function emulateFocus(label: string | null): Promise<void> {
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }, label);
  // A page whose focused element is an out-of-process frame reports no focus of its own: the frame has it.
  const expression = 'document.hasFocus() || document.activeElement instanceof HTMLIFrameElement';
  const focused = label === null ? document.hasFocus() || document.activeElement instanceof HTMLIFrameElement : await evalIn<boolean>(label, expression);
  if (!focused) throw new Error(`the page of ${label ?? 'this window'} does not report focus: no trusted mouse input is sent to it`);
}

/** Input to one window: `label`, or this window when null. */
export class Input {
  constructor(readonly label: string | null = null) {}

  /** Before any mouse input or drop: the page counts as focused (`emulateFocus`), or nothing is sent. */
  private mouseReady(): Promise<void> {
    return emulateFocus(this.label);
  }

  /** A chord: "Ctrl+A", "Alt+Shift+ArrowLeft", "Escape", "Enter". */
  async key(chord: string): Promise<void> {
    for (const e of chordEvents(chord)) await cdp('Input.dispatchKeyEvent', { ...e }, this.label);
  }

  /** The key `name` held for `presses` presses, the keyboard's repeats `everyMs` apart, then released. */
  async hold(name: string, presses: number, everyMs: number): Promise<void> {
    const events = heldKeyEvents(name, presses);
    for (const [i, e] of events.entries()) {
      if (i > 0 && e.type !== 'keyUp') await pause(everyMs);
      await cdp('Input.dispatchKeyEvent', { ...e }, this.label);
    }
  }

  /** `text` typed key by key (key down with its text, key up). */
  async type(text: string): Promise<void> {
    for (const e of textEvents(text)) await cdp('Input.dispatchKeyEvent', { ...e }, this.label);
  }

  /** `text` inserted at once (as an input method commits it): what xterm sends on as typed input. */
  async text(text: string): Promise<void> {
    await cdp('Input.insertText', { text }, this.label);
  }

  /**
   * A paste of `text` into the focused element. Not trusted: a trusted paste
   * reads the OS clipboard, which a self-test must not touch. xterm's paste
   * handling does not look at isTrusted, so this is its paste path (bracketed
   * paste, line endings) as a user's Ctrl+V reaches it.
   */
  async paste(text: string): Promise<void> {
    if (this.label === null) {
      pasteInto(document, text);
      return;
    }
    await evalIn(this.label, `(${pasteInto.toString()})(document, ${JSON.stringify(text)})`);
  }

  /** Client point of a target. A selector in another window is looked up there. */
  async point(target: Target): Promise<Point> {
    if (typeof target === 'object' && 'x' in target && 'y' in target && !(target instanceof Element)) return target;
    if (target instanceof Element) return centerOf(target.getBoundingClientRect());
    if (this.label === null) {
      const el = document.querySelector(target);
      if (!el) throw new Error(`no element matches ${target}`);
      return centerOf(el.getBoundingClientRect());
    }
    const r = await evalIn<{ left: number; top: number; width: number; height: number } | null>(this.label,
      `(() => { const el = document.querySelector(${JSON.stringify(target)}); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
    if (!r) throw new Error(`no element matches ${target} in ${this.label}`);
    return centerOf(r);
  }

  async click(target: Target, opts: ClickOptions = {}): Promise<void> {
    const p = await this.point(target);
    await this.mouseReady();
    for (const e of clickEvents(p, opts)) await cdp('Input.dispatchMouseEvent', { ...e }, this.label);
  }

  async drag(from: Target, to: Target, opts: DragOptions = {}): Promise<void> {
    const a = await this.point(from);
    const b = await this.point(to);
    await this.mouseReady();
    for (const e of dragEvents(a, b, opts.steps ?? 8)) {
      await cdp('Input.dispatchMouseEvent', { ...e }, this.label);
      if (opts.stepMs && e.type === 'mouseMoved' && e.buttons) await pause(opts.stepMs);
    }
  }

  /** Mouse button down at `target` (the start of a drag the scene goes on with `moveTo` and `release`). */
  async press(target: Target): Promise<Point> {
    const p = await this.point(target);
    await this.mouseReady();
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0, clickCount: 0 }, this.label);
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 }, this.label);
    return p;
  }

  async moveTo(p: Point, held = true): Promise<void> {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: held ? 'left' : 'none', buttons: held ? 1 : 0, clickCount: 0 }, this.label);
  }

  async release(p: Point): Promise<void> {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 }, this.label);
  }

  /** A wheel turn of `deltaY` pixels (positive: down) at `target`, with the mouse moved there first. */
  async wheel(target: Target, deltaY: number): Promise<void> {
    const p = await this.point(target);
    await this.mouseReady();
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0, clickCount: 0 }, this.label);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, button: 'none', buttons: 0, deltaX: 0, deltaY }, this.label);
  }

  /** Files dragged from outside and dropped at `target`, at the renderer (Input.dispatchDragEvent). */
  async dropFiles(target: Target, paths: string[]): Promise<void> {
    const p = await this.point(target);
    await this.mouseReady();
    // As a drag from Explorer carries them: the files, and their file: URLs (what the engine would open).
    const urls = paths.map((path) => `file:///${path.split('\\').join('/')}`).join('\r\n');
    const data = { items: [{ mimeType: 'text/uri-list', data: urls }], files: paths, dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp('Input.dispatchDragEvent', { type, x: p.x, y: p.y, data }, this.label);
  }
}

/** ShowWindow commands that never activate a window. */
export const SW = { SHOWNOACTIVATE: 4, SHOWMINNOACTIVE: 7, SHOWNA: 8 } as const;

/** Minimizes (or restores) window `label` without activating any window; whether it is minimized after. */
export function show(label: string | null, cmd: (typeof SW)[keyof typeof SW]): Promise<boolean> {
  return invoke<boolean>('selftest_show', { label, cmd });
}

/** Kills window `label`'s renderer (Page.crash). The call itself never answers: its 2 s timeout is the reply. */
export async function crashRenderer(label: string): Promise<void> {
  await cdp('Page.crash', {}, label).catch(() => {});
}

interface Foreground {
  hwnd: number;
  pid: number;
  title: string;
  ours: boolean;
}

export function foreground(): Promise<Foreground> {
  return invoke<Foreground>('selftest_foreground');
}

/** Null, or why the run failed its promise: a window of this app is the foreground window. */
export async function foregroundProblem(): Promise<string | null> {
  try {
    const fg = await foreground();
    return fg.ours ? `a Termpaper window became the foreground window ("${fg.title}")` : null;
  } catch (e) {
    return `the foreground window could not be read: ${String(e)}`;
  }
}
