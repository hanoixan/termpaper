/**
 * The dev harness's click on a link in a pane (pane.link): the pointer brought over text on the pane's
 * screen, then pressed and released there as the user's own press (src/trusted.ts actAsUser), with Ctrl
 * (Cmd on the Mac) held unless `modifier` is false; with `drag` (cells), the pointer goes that many cells to
 * the right between the press and the release. With no window focused and no system input.
 *
 * While it is handled, the engine's own dialogs and windows (`alert`, `confirm`, `prompt`, `window.open`)
 * are recorded instead of shown (`engine`): a check sees whether anything asked the engine, and nothing of
 * the engine's shows on the desktop or holds the page. What came of it: whether xterm took the text for a
 * link (`hovered`: its pointer cursor), the cell pressed, the engine's calls, Termpaper's question
 * (`dialog`: its text, link and buttons) when it shows, and whether a rectangle selection was left
 * (`rectangle`: it would take the next Ctrl+C from the program). Which links were handed to the system is the app's
 * to say (app.links).
 */
import type { Terminal } from '@xterm/xterm';
import { actAsUser } from '../trusted';
import { until } from '../harness/wait';

type Params = Record<string, unknown>;

/** The engine's calls a page could make for a link, recorded while a click is handled. */
const ENGINE_CALLS = ['alert', 'confirm', 'prompt', 'open'] as const;

/** The first cell of the screen's text matching `re`, as its row and column on the screen (its middle). */
function cellOf(terminal: Terminal, re: RegExp): { row: number; col: number } | null {
  const buffer = terminal.buffer.active;
  for (let row = 0; row < terminal.rows; row++) {
    const line = buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '';
    const m = re.exec(line);
    if (m) return { row, col: m.index + Math.floor(m[0].length / 2) };
  }
  return null;
}

/** Termpaper's question before a link, when it shows. */
function dialogState(): { scheme: string; text: string; url: string; buttons: string[]; opens: string | null } | null {
  const dialog = document.querySelector<HTMLElement>('.link-confirm');
  if (!dialog) return null;
  return {
    buttons: [...dialog.querySelectorAll('button')].map((b) => b.textContent ?? ''),
    opens: dialog.querySelector<HTMLElement>('.link-confirm-handler:not([hidden])')?.textContent ?? null,
    scheme: dialog.querySelector('.link-confirm-scheme')?.textContent ?? '',
    text: dialog.querySelector('.wsm-text')?.textContent ?? '',
    url: dialog.querySelector('.link-confirm-url')?.textContent ?? '',
  };
}

export async function paneLink(terminal: Terminal, container: HTMLElement, params: Params, rectangle: () => string | null = () => null): Promise<unknown> {
  if (typeof params.text !== 'string') throw new Error('text is not a string');
  const re = new RegExp(params.text);
  const screen = container.querySelector<HTMLElement>('.xterm-screen');
  if (!screen) throw new Error('the pane has no screen');
  const at = cellOf(terminal, re);
  if (!at) throw new Error(`/${re.source}/ is not on the pane's screen`);
  const box = screen.getBoundingClientRect();
  const x = box.left + (at.col + 0.5) * (box.width / terminal.cols);
  const y = box.top + (at.row + 0.5) * (box.height / terminal.rows);
  const mac = /Mac/.test(navigator.platform);
  const held = params.modifier !== false;
  const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, ctrlKey: held && !mac, metaKey: held && mac };
  const fire = (type: string, buttons: number, dx = 0) => screen.dispatchEvent(actAsUser(new MouseEvent(type, { ...base, clientX: x + dx, buttons })));
  const drag = typeof params.drag === 'number' ? params.drag * (box.width / terminal.cols) : 0;

  const engine: { call: string; arg: string }[] = [];
  const saved = ENGINE_CALLS.map((name) => [name, window[name]] as const);
  for (const name of ENGINE_CALLS) {
    (window as unknown as Record<string, unknown>)[name] = (arg?: unknown) => {
      engine.push({ call: name, arg: String(arg ?? '') });
      return name === 'confirm' ? false : name === 'prompt' || name === 'open' ? null : undefined;
    };
  }
  try {
    fire('mousemove', 0);
    // xterm finds the link under the pointer as it moves (its providers may answer later): its pointer shows.
    const hovered = await until(() => screen.classList.contains('xterm-cursor-pointer') || null, 'the link under the pointer', 1500, 20).then(() => true, () => false);
    fire('mousedown', 1);
    if (drag) fire('mousemove', 1, drag);
    fire('mouseup', 0, drag);
    fire('click', 0, drag);
    await new Promise((resolve) => setTimeout(resolve, typeof params.settleMs === 'number' ? params.settleMs : 300));
    const left = rectangle() !== null;
    fire('mousemove', 0);
    return { at, dialog: dialogState(), engine, hovered, modifier: held ? (mac ? 'meta' : 'ctrl') : 'none', rectangle: left };
  } finally {
    for (const [name, fn] of saved) (window as unknown as Record<string, unknown>)[name] = fn;
  }
}
