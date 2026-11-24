/**
 * The question before a multi-line paste: text with a line break, pasted into a program that has not asked
 * for bracketed paste (DECSET 2004), reaches it as typed, so a shell runs each line as it comes. Termpaper
 * asks first (Settings' "Warn before a multi-line paste", on by default): a dialog over the window, in the
 * window set manager's look as Open Link's (link-confirm.ts), with the text's first lines, Paste and Cancel.
 * Cancel has the keyboard, so an Enter typed on is no Paste; Escape and a press outside it cancel too. One
 * question at a time: a new one cancels the one before. The keyboard goes back where it was when it closes.
 *
 * Every paste into a pane comes here: the copy and paste keys, the pane menu's Paste, Linux's middle click
 * (`pasteChecked`), and a paste the engine makes itself in the pane's textarea (the Mac's native paste, the
 * Edit menu's Paste: `wirePasteWarning`).
 */
import type { Terminal } from '@xterm/xterm';
import { getSettings } from './settings';

/** How many of the text's lines the question shows, and how much of each. */
const SHOWN_LINES = 8;
const SHOWN_CHARS = 200;

/** The text's lines, as the program would get them (CRLF, CR and LF each end one). */
function linesOf(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/**
 * Whether pasting `text` asks first: the setting is on, the program has not asked for bracketed paste, and the
 * text has a line break (a trailing one too: it runs the line).
 * @internal Exported for its tests.
 */
export function asksBeforePaste(text: string, bracketed: boolean, warn: boolean): boolean {
  return warn && !bracketed && /[\r\n]/.test(text);
}

/** The question showing now: its answer, given when it goes. */
let showing: { overlay: HTMLElement; answer: (paste: boolean) => void } | null = null;

/** Whether the question shows (for the dev harness). */
export function pasteWarningShown(): boolean {
  return showing !== null;
}

/**
 * Asks whether to paste `text`, of more than one line: true for Paste.
 * @internal Exported for its tests.
 */
export function confirmMultiLinePaste(text: string): Promise<boolean> {
  showing?.answer(false);
  return new Promise<boolean>((resolve) => {
    const active = document.activeElement;
    const returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
    const overlay = document.createElement('div');
    overlay.className = 'wsm-overlay paste-warning-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'wsm-dialog paste-warning';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-label', 'Paste multiple lines');
    dialog.tabIndex = -1;

    const head = document.createElement('div');
    head.className = 'wsm-head';
    const title = document.createElement('span');
    title.className = 'wsm-title';
    title.textContent = 'Paste Multiple Lines';
    head.appendChild(title);

    const lines = linesOf(text);
    // A last line break ends the text: it is no line of its own.
    const count = lines.length - (lines[lines.length - 1] === '' ? 1 : 0);
    const words = document.createElement('div');
    words.className = 'wsm-text';
    words.textContent = count > 1
      ? `The text has ${count} lines. The program has not asked for bracketed paste, so each line may run as it is pasted. Paste it?`
      : 'The text ends in a line break. The program has not asked for bracketed paste, so it may run as it is pasted. Paste it?';
    const shown = document.createElement('div');
    shown.className = 'paste-warning-text';
    const preview = lines.slice(0, SHOWN_LINES).map((l) => (l.length > SHOWN_CHARS ? `${l.slice(0, SHOWN_CHARS)}…` : l));
    if (lines.length > SHOWN_LINES) preview.push('…');
    shown.textContent = preview.join('\n');

    const buttons = document.createElement('div');
    buttons.className = 'wsm-buttons';
    const button = (label: string, cls: string, paste: boolean) => {
      const b = document.createElement('button');
      b.className = `wsm-button ${cls}`;
      b.textContent = label;
      b.addEventListener('click', () => answer(paste));
      return b;
    };
    const paste = button('Paste', 'paste-warning-paste', true);
    const cancel = button('Cancel', 'paste-warning-cancel', false);
    buttons.append(paste, cancel);
    dialog.append(head, words, shown, buttons);
    overlay.appendChild(dialog);

    const answer = (yes: boolean) => {
      if (showing?.overlay !== overlay) return;
      showing = null;
      overlay.remove();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      resolve(yes);
    };
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) answer(false);
    });
    // The question's keys are its own: none reaches the pane or the app's shortcuts.
    overlay.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Escape') return;
      e.preventDefault();
      answer(false);
    });
    overlay.addEventListener('keyup', (e) => e.stopPropagation());
    showing = { overlay, answer };
    document.body.appendChild(overlay);
    cancel.focus({ preventScroll: true });
  });
}

/** What a paste needs of the terminal it goes into. */
type PasteTarget = Pick<Terminal, 'paste'> & { modes: Pick<Terminal['modes'], 'bracketedPasteMode'> };

/**
 * Pastes `text` into `terminal` through its paste (bracketed when the program asks, then the pane's input),
 * asking first when it is more than one line and the program has not asked for bracketed paste. Whether it
 * was pasted.
 */
export async function pasteChecked(terminal: PasteTarget, text: string): Promise<boolean> {
  if (!text) return false;
  if (asksBeforePaste(text, terminal.modes.bracketedPasteMode, getSettings().warnMultiLinePaste) && !(await confirmMultiLinePaste(text))) return false;
  terminal.paste(text);
  return true;
}

/**
 * A paste the engine makes in one of the pane's terminals (its helper textarea: the Mac's native paste, the Edit
 * menu's Paste) asks first as `pasteChecked` does: held back from xterm, and pasted through `terminalOf`'s paste
 * once the user says so. Listened for in capture, ahead of xterm, until `signal` aborts.
 */
export function wirePasteWarning(container: HTMLElement, terminalOf: (target: EventTarget | null) => PasteTarget | null, signal: AbortSignal): void {
  container.addEventListener('paste', (e) => {
    const terminal = terminalOf(e.target);
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!terminal || !asksBeforePaste(text, terminal.modes.bracketedPasteMode, getSettings().warnMultiLinePaste)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    confirmMultiLinePaste(text).then((yes) => { if (yes) terminal.paste(text); }, () => {});
  }, { capture: true, signal });
}
