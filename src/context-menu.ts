/**
 * No browser surface (reference/designs/no-browser-surface.md): the app's
 * document shows no menu, gesture or drag of the web engine under it. A
 * right click shows the app's own menu (a pane's at Shift+right click or the
 * menu key, or Termpaper's Cut / Copy / Paste / Select All in a text field)
 * or nothing: a plain right click in a pane is the terminal's (a program
 * reading the mouse gets it); a middle press starts no
 * autoscroll; the mouse's back and forward buttons step no history; nothing
 * in the chrome can be dragged out (an image, a link, selected text). Content
 * frames are documents of their own: their page runtime does the same there.
 * On Windows the engine's menus and keys are also off at the source
 * (src-tauri/src/engine.rs).
 *
 * A text field takes the copy and paste keys a pane takes (keys/clipboard-keys.ts), so they are the same
 * everywhere in Termpaper: on Windows and Linux Ctrl+Shift+C and Ctrl+Insert copy, Ctrl+Shift+V and
 * Shift+Insert paste, besides the engine's own Ctrl+C and Ctrl+V; on the Mac Ctrl+Shift+V pastes, and Cmd+C, Cmd+V and Cmd+A are
 * the Edit menu's (its Select All is the app's: `selectAllInField`).
 */

import { copyText, pasteNatively, readClipboard } from './clipboard';
import { clipboardKeyOf, keyPlatform } from './keys/clipboard-keys';
import { invoke } from './invoke';
import { log, warnWith } from './log';

/** Whether `target` is a text field of the app's (not xterm's helper textarea, which is the terminal). */
function editable(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset'].includes(target.type);
  // xterm's helper textarea is the terminal, not a text field.
  return target instanceof HTMLTextAreaElement && !target.classList.contains('xterm-helper-textarea');
}

/**
 * The web engine's own shortcuts: reload, find, print, save page, view source,
 * devtools, zoom, caret browsing, back and forward, new window or tab,
 * downloads, history and favourites. The terminal sends most of these keys to
 * its program (xterm prevents their default itself); anywhere else in the
 * app's document they do nothing (`suppressBrowserMenus`).
 * @internal Exported for its tests.
 */
export function isBrowserKey(e: KeyboardEvent): boolean {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (['F3', 'F5', 'F7', 'F12', 'BrowserBack', 'BrowserForward', 'BrowserRefresh', 'BrowserSearch', 'BrowserHome'].includes(k)) return true;
  if (e.altKey && !e.ctrlKey && (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Home')) return true;
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
  if (e.shiftKey) return ['r', 'i', 'j', 'c', 'n', 't', 'delete', '+', '='].includes(k);
  return ['r', 'f', 'g', 'p', 's', 'u', 'n', 't', 'j', 'h', 'd', 'o', '=', '+', '-', '_', '0', 'w'].includes(k);
}

const isTerminal = (target: EventTarget | null) => target instanceof HTMLTextAreaElement && target.classList.contains('xterm-helper-textarea');

/** The engine's look, styled out of the app's chrome: selection, drag images, focus rings, scrollbars. */
const CHROME_CSS = `
body { user-select: none; -webkit-user-select: none; }
input, textarea, [contenteditable="true"] { user-select: text; -webkit-user-select: text; }
img, a { -webkit-user-drag: none; }
/* The keyboard's place, shown wherever it is (keyboard navigation): a ring on any control it reaches by Tab or the
   arrows, over the controls' own outline: none. Not on a panel focused to take the keys (tabindex -1), a page's
   frame (its own), the terminal's input (the cursor shows it), or a settings field being typed in (its caret
   and border show it: settings-keynav.ts). */
:focus-visible:not([tabindex="-1"]):not(.xterm-helper-textarea):not(iframe):not([data-keynav="typing"]) {
  outline: 2px solid var(--tp-focus-ring) !important;
  outline-offset: -2px !important;
}
::-webkit-scrollbar { width: 7px; height: 7px; }
::-webkit-scrollbar-thumb { background: var(--tp-faint); border-radius: 4px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
`;

/** A field's text, its selection and the clipboard: Termpaper's, never the engine's API, whose read asks in its own prompt. */
function fieldOps(field: HTMLElement) {
  const doc = field.ownerDocument;
  const input = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : null;
  const selected = () => (input ? input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0) : doc.getSelection()?.toString() ?? '');
  const insert = (text: string) => {
    field.focus();
    if (input) input.setRangeText(text, input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end');
    else doc.execCommand('insertText', false, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  return {
    cut: () => { const t = selected(); if (t) { copyText(t, 'cut'); insert(''); } },
    copy: () => { const t = selected(); if (t) copyText(t); },
    paste: () => { if (!pasteNatively(field, (text) => log.warn('clipboard', text))) readClipboard().then((t) => { if (t) insert(t); }).catch(warnWith('clipboard', 'Could not paste:')); },
    selectAll: () => { field.focus(); if (input) input.select(); else doc.execCommand('selectAll'); },
  };
}

/**
 * The Mac's Edit menu's Select All (src-tauri/src/edit_menu.rs), for what has the keyboard: a text field of the
 * app's, all of its text; a program's page (its frame), all of the page's own, by its runtime
 * (protocol/page-runtime.ts); else the focused pane (`pane`), unless something else has the keyboard.
 */
export function editMenuSelectAll(doc: Document, pane: { container: HTMLElement; terminal: { selectAll(): void } } | null): void {
  const has = doc.activeElement;
  if (editable(has)) {
    fieldOps(has).selectAll();
    return;
  }
  if (has instanceof HTMLIFrameElement) {
    has.contentWindow?.postMessage({ type: 'termpaper', name: '_select_all' }, '*');
    return;
  }
  if (pane && (!has || has === doc.body || pane.container.contains(has))) pane.terminal.selectAll();
}

/**
 * A copy or paste key in a text field, as a pane takes it (keys/clipboard-keys.ts): done here, through
 * Termpaper's clipboard, where the engine would do something else or nothing (Ctrl+Shift+C opens no devtools,
 * Ctrl+Shift+V, the Mac's too, and Ctrl+Insert paste and copy the same in every engine). Shift+Insert pastes in
 * a field on Windows and Linux as in a native one, though it is no longer one of a pane's Paste keys by default:
 * WebView2 does not paste with it in Termpaper's fields (the harness's copy-paste search-shift-insert). Ctrl+C,
 * Ctrl+V and the Mac's Cmd keys are the engine's own (the Mac's through its Edit menu), which do the same. True
 * when it was done here.
 */
function fieldClipboardKey(e: KeyboardEvent, field: HTMLElement, platform = keyPlatform()): boolean {
  if (e.type !== 'keydown') return false;
  if (platform === 'mac' && !(e.ctrlKey && e.shiftKey && !e.metaKey)) return false;
  if (e.ctrlKey && !e.shiftKey && e.key !== 'Insert') return false;
  const shiftInsert = platform !== 'mac' && e.key === 'Insert' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
  const action = shiftInsert ? 'paste' : clipboardKeyOf(e, { platform, hasSelection: true });
  if (!action || action === 'selectAll') return false;
  e.preventDefault();
  // The press is the field's: no program's page in this window may take it for a request of its own
  // (page-clipboard.ts), a held key's repeats included.
  invoke('clipboard_key_taken').catch(() => {});
  if (!e.repeat) fieldOps(field)[action]();
  return true;
}

let fieldMenu: HTMLElement | null = null;

/** The item the keyboard is on in a field's menu (as the pane menu's, pane-menu.ts). */
const FOCUSED = 'split-menu-item-focused';
/** While a field's menu shows: its keys (below). */
let fieldMenuKeys: AbortController | null = null;

/** Hide a text field's menu. */
export function hideFieldMenu(): void {
  if (fieldMenu) fieldMenu.style.display = 'none';
  fieldMenuKeys?.abort();
  fieldMenuKeys = null;
}

/**
 * A field's menu from the keyboard: ↓ and ↑ (Home, End) move along its items, Enter or Space chooses one,
 * Esc closes it; the field keeps the keyboard (and its selection) throughout. Any other key closes the menu
 * and goes to the field.
 */
function fieldMenuKeysOn(doc: Document, menu: HTMLElement): void {
  fieldMenuKeys?.abort();
  fieldMenuKeys = new AbortController();
  doc.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll<HTMLElement>('.split-menu-item')];
    const at = items.findIndex((i) => i.classList.contains(FOCUSED));
    const go = (i: number) => items.forEach((item, j) => item.classList.toggle(FOCUSED, j === i));
    const own = () => { e.preventDefault(); e.stopPropagation(); };
    switch (e.key) {
      case 'ArrowDown': own(); go((at + 1) % items.length); break;
      case 'ArrowUp': own(); go((at - 1 + items.length) % items.length); break;
      case 'Home': own(); go(0); break;
      case 'End': own(); go(items.length - 1); break;
      case 'Enter': case ' ':
        if (at < 0) { hideFieldMenu(); break; }
        own();
        items[at]!.click();
        break;
      case 'Escape': own(); hideFieldMenu(); break;
      default:
        if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) hideFieldMenu();
    }
  }, { capture: true, signal: fieldMenuKeys.signal });
}

/** Whether a text field's menu shows now. */
export function fieldMenuShown(): boolean {
  return !!fieldMenu && fieldMenu.isConnected && fieldMenu.style.display === 'block';
}

/**
 * Whether `target` is in a text field's menu. The menu is the field's, wherever it is drawn (the page's body):
 * a panel that closes at a press outside it (Settings, Pane Settings) takes a press on its fields' menu as its
 * own, so the menu's command finds the field, its text and its selection as they were.
 */
export function inFieldMenu(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('.termpaper-field-menu');
}

/** Termpaper's menu for a text field, at (x, y). */
function showFieldMenu(doc: Document, field: HTMLElement, x: number, y: number, keyboard = false): void {
  if (!fieldMenu || !fieldMenu.isConnected) {
    fieldMenu = doc.createElement('div');
    fieldMenu.className = 'split-context-menu termpaper-field-menu';
    doc.body.appendChild(fieldMenu);
  }
  const menu = fieldMenu;
  menu.replaceChildren();
  const ops = fieldOps(field);
  const actions: [string, () => void][] = [['Cut', ops.cut], ['Copy', ops.copy], ['Paste', ops.paste], ['Select All', ops.selectAll]];
  for (const [label, act] of actions) {
    const item = doc.createElement('div');
    item.className = 'split-menu-item';
    item.textContent = label;
    item.addEventListener('mousedown', (e) => e.preventDefault()); // the field keeps its selection
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      hideFieldMenu();
      act();
    });
    menu.appendChild(item);
  }
  Object.assign(menu.style, { display: 'block', left: `${x}px`, top: `${y}px` });
  fieldMenuKeysOn(doc, menu);
  // Opened from the keyboard (the menu key, Shift+F10): on its first item at once.
  if (keyboard) menu.querySelector('.split-menu-item')?.classList.add(FOCUSED);
}

/** A field's selection (its caret where nothing is selected), to be put back (`putBack`). */
function fieldSelection(field: HTMLElement): () => void {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = field;
    return () => {
      if (start === null || end === null) return;
      if (field.selectionStart !== start || field.selectionEnd !== end) field.setSelectionRange(start, end, direction ?? undefined);
    };
  }
  const selection = field.ownerDocument.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  return () => {
    if (!selection) return;
    selection.removeAllRanges();
    for (const r of ranges) selection.addRange(r);
  };
}

/** Keeps the engine's menus, autoscroll, history buttons and drags off `doc`; the returned function stops it. */
export function suppressBrowserMenus(doc: Document): () => void {
  // A right click in a text field leaves its selection and caret as they were: the engine's own press moves
  // the caret to the click (Chromium, WebKitGTK), and WebKit on the Mac selects the word under it before the
  // menu event (all of a one-word search). Taken at the press that opens the menu, put back at the menu.
  let before: { field: HTMLElement; putBack: () => void } | null = null;
  const onPress = (e: MouseEvent) => {
    const opensMenu = e.button === 2 || (e.button === 0 && e.ctrlKey && keyPlatform() === 'mac');
    before = opensMenu && editable(e.target) ? { field: e.target, putBack: fieldSelection(e.target) } : null;
  };
  const onMenu = (e: MouseEvent) => {
    const pressed = before;
    before = null;
    if (e.defaultPrevented) return; // the app's own menu (a pane's) is showing
    e.preventDefault();
    if (editable(e.target)) {
      if (pressed?.field === e.target) pressed.putBack();
      // From the keyboard (no right button, no Mac Control+click): at the field, on its first item.
      const keyboard = e.button !== 2 && !e.ctrlKey;
      const box = e.target.getBoundingClientRect();
      if (keyboard) showFieldMenu(doc, e.target, box.left + 8, box.bottom, true);
      else showFieldMenu(doc, e.target, e.clientX, e.clientY);
    } else hideFieldMenu();
  };
  const onButton = (e: MouseEvent) => {
    // Middle: autoscroll. Back and forward (3, 4): a step in the page's history.
    if (e.button === 1 || e.button === 3 || e.button === 4) e.preventDefault();
  };
  const onDrag = (e: DragEvent) => e.preventDefault();
  // A file dragged over the app where no content takes it: no drop (the engine would open the file in the
  // window, ending its shells). Content takes its drops first, and prevents the default itself.
  const onDragOver = (e: DragEvent) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
  };
  const onDrop = (e: DragEvent) => e.preventDefault();
  const onClick = () => hideFieldMenu();
  // The page itself never scrolls (base.css): a scroll that comes anyway (a focus bringing a field into view,
  // in an engine without overflow: clip) is put back, so the window never shifts, its tab strip with it.
  const onPageScroll = (e: Event) => {
    if (e.target !== doc && e.target !== doc.documentElement && e.target !== doc.body) return;
    for (const el of [doc.scrollingElement, doc.documentElement, doc.body]) {
      if (el && (el.scrollTop !== 0 || el.scrollLeft !== 0)) {
        el.scrollTop = 0;
        el.scrollLeft = 0;
      }
    }
  };
  // A text field takes the keyboard: no spellcheck squiggles, autocorrect or autofill of the engine.
  const onFocusIn = (e: FocusEvent) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) || isTerminal(t)) return;
    t.spellcheck = false;
    for (const name of ['autocomplete', 'autocorrect', 'autocapitalize']) t.setAttribute(name, 'off');
  };
  const style = doc.createElement('style');
  style.id = 'termpaper-no-browser-surface';
  style.textContent = CHROME_CSS;
  doc.head.appendChild(style);
  doc.addEventListener('focusin', onFocusIn);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') hideFieldMenu();
    // The terminal's keys are its program's: xterm takes them (and prevents their default) itself.
    if (!isTerminal(e.target) && isBrowserKey(e)) e.preventDefault();
  };
  // A field's copy and paste keys, as a pane's: in capture, so a dialog that keeps its keys to itself has them too.
  const onFieldKey = (e: KeyboardEvent) => { if (editable(e.target)) fieldClipboardKey(e, e.target); };
  doc.addEventListener('keydown', onFieldKey, true);
  // Bubbling, so a menu the app shows itself (it prevents the default) is seen as such.
  doc.addEventListener('contextmenu', onMenu);
  doc.addEventListener('mousedown', onPress, true);
  doc.addEventListener('mousedown', onButton);
  doc.addEventListener('mouseup', onButton);
  doc.addEventListener('auxclick', onButton);
  doc.addEventListener('dragstart', onDrag);
  doc.addEventListener('dragenter', onDragOver);
  doc.addEventListener('dragover', onDragOver);
  doc.addEventListener('drop', onDrop);
  doc.addEventListener('click', onClick);
  doc.addEventListener('keydown', onKey);
  doc.addEventListener('scroll', onPageScroll, true);
  return () => {
    doc.removeEventListener('scroll', onPageScroll, true);
    doc.removeEventListener('contextmenu', onMenu);
    doc.removeEventListener('mousedown', onPress, true);
    doc.removeEventListener('mousedown', onButton);
    doc.removeEventListener('mouseup', onButton);
    doc.removeEventListener('auxclick', onButton);
    doc.removeEventListener('dragstart', onDrag);
    doc.removeEventListener('dragenter', onDragOver);
    doc.removeEventListener('dragover', onDragOver);
    doc.removeEventListener('drop', onDrop);
    doc.removeEventListener('click', onClick);
    doc.removeEventListener('keydown', onKey);
    doc.removeEventListener('keydown', onFieldKey, true);
    doc.removeEventListener('focusin', onFocusIn);
    style.remove();
    fieldMenu?.remove();
    fieldMenu = null;
  };
}
