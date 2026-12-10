/**
 * The copy and paste keys inside a program's page, when its frame has the keyboard (modal focus, or a field of
 * its own): the same as a pane's on Windows and Linux (keys/clipboard-keys.ts). The page runtime
 * (protocol/page-runtime.ts) takes Ctrl+Shift+C and Ctrl+Insert, Ctrl+Shift+V and Shift+Insert, where the page's
 * own handlers left them, and asks the terminal to copy its selection (`_copy`) or to paste into its field
 * (`_paste`). The clipboard is Termpaper's (clipboard.ts), never the engine's API. On the Mac a page's Cmd+C
 * and Cmd+V are the Edit menu's, which reach its field natively, and its Select All is passed on to it (window/actions.ts).
 *
 * A page gets no clipboard read, nor write, it controls. Termpaper answers a request only
 * - while this window has the keyboard (document.hasFocus, and Rust's own check of the window), and in it the
 *   frame that asks (frame-focus.ts focusedFrameOf), and
 * - for the user's own press of that key in this window (src-tauri/src/clipboard.rs `clipboard_key_pressed`):
 *   the engine's key events for this window's view, which only the keyboard makes (WebView2's
 *   AcceleratorKeyPressed on Windows, GTK's key-press on Linux), noted per window and taken by the one request
 *   it answers, within a second and a half. A press another app or another Termpaper window had answers
 *   nothing here, and a press the pane took itself is let go (`clipboard_key_taken`). A page's script can post
 *   a request, or make up a KeyboardEvent, but cannot press the user's keys.
 * The text goes back only to that frame, whose runtime inserts it into the field the key was pressed in, if
 * that field still has the keyboard: what any paste gives the page it is pasted into, and no more.
 */
import { copyText, readClipboard } from './clipboard';
import { focusedFrameOf } from './frame-focus';
import { invoke } from './invoke';
import { warnWith } from './log';

/** The most text a page's copy takes, in characters. */
const MAX_COPY_CHARS = 16 << 20;

interface PageClipboardIO {
  /** Whether the user just pressed `key` (Rust's `clipboard_key_pressed`). */
  pressed(key: 'copy' | 'paste'): Promise<boolean>;
  read(): Promise<string | null>;
  copy(text: string): void;
  focusedFrame(source: MessageEventSource | null): HTMLIFrameElement | null;
  /** Whether this window has the keyboard (document.hasFocus). */
  hasFocus(): boolean;
}

const real: PageClipboardIO = {
  pressed: (key) => invoke<boolean>('clipboard_key_pressed', { key }),
  read: readClipboard,
  copy: (text) => copyText(text, 'copy (a page)'),
  focusedFrame: (source) => focusedFrameOf(source),
  hasFocus: () => document.hasFocus(),
};

/** The dev harness's checks stand in for the user's key press, in a window they never focus: only its build ever sets this. */
let checksPressKeys = false;

/** The dev harness: a page's copy or paste request is taken as the user's own key press (its keys are made up). */
export function pageClipboardForChecks(on: boolean): void {
  if (__DEV_HARNESS__) checksPressKeys = on;
}

/** Listens for pages' copy and paste requests in `win`, until `signal` aborts. */
export function wirePageClipboard(win: Window, signal: AbortSignal, io: PageClipboardIO = real): void {
  win.addEventListener('message', (event: MessageEvent) => {
    const { type, name, data } = (event.data ?? {}) as { type?: string; name?: string; data?: { text?: unknown } };
    if (type !== 'termpaper' || (name !== '_paste' && name !== '_copy')) return;
    // This window has the keyboard, and in it this frame.
    if (!(checksPressKeys || io.hasFocus()) || !io.focusedFrame(event.source)) return;
    const source = event.source as Window;
    const key = name === '_copy' ? 'copy' : 'paste';
    const pressed = checksPressKeys ? Promise.resolve(true) : io.pressed(key);
    pressed.then(async (yes) => {
      // The window or the frame may have lost the keyboard meanwhile.
      if (!yes || !(checksPressKeys || io.hasFocus()) || !io.focusedFrame(source)) return;
      if (key === 'copy') {
        const text = data?.text;
        if (typeof text === 'string' && text && text.length <= MAX_COPY_CHARS) io.copy(text);
        return;
      }
      const text = await io.read();
      if (text) source.postMessage({ type: 'termpaper', name: '_paste_text', data: { text } }, '*');
    }).catch(warnWith('clipboard', `Could not ${key} for a page:`));
  }, { signal });
}
