import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => null));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
import { editMenuSelectAll, isBrowserKey, suppressBrowserMenus } from '../src/context-menu';
import { useClipboardForChecks } from '../src/clipboard';

const fire = (target: Element, type: string, init: MouseEventInit = {}) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e.defaultPrevented;
};
const menu = () => document.querySelector<HTMLElement>('.termpaper-field-menu');
const items = () => [...(menu()?.querySelectorAll<HTMLElement>('.split-menu-item') ?? [])].map((i) => i.textContent);

describe('suppressBrowserMenus', () => {
  let stop: () => void;
  beforeEach(() => { stop = suppressBrowserMenus(document); });
  afterEach(() => { stop(); document.body.innerHTML = ''; });

  it('keeps the engine\'s own menu (Reload, Share, Inspect) off the app\'s chrome, such as a tab', () => {
    const tab = document.createElement('div');
    tab.className = 'titlebar-tab';
    document.body.appendChild(tab);
    expect(fire(tab, 'contextmenu', { button: 2 })).toBe(true);
    expect(menu()?.style.display ?? 'none').toBe('none');
  });

  it('starts no autoscroll on a middle press, and no history step on the mouse\'s back and forward buttons', () => {
    const tab = document.createElement('div');
    document.body.appendChild(tab);
    expect(fire(tab, 'mousedown', { button: 1 })).toBe(true);
    for (const button of [3, 4]) {
      expect(fire(tab, 'mousedown', { button })).toBe(true);
      expect(fire(tab, 'mouseup', { button })).toBe(true);
      expect(fire(tab, 'auxclick', { button })).toBe(true);
    }
  });

  it('gives a text field Termpaper\'s own menu: Cut, Copy, Paste, Select All', () => {
    const field = document.createElement('input');
    field.value = 'hello';
    document.body.appendChild(field);
    expect(fire(field, 'contextmenu', { button: 2, clientX: 10, clientY: 20 })).toBe(true);
    expect(menu()?.style.display).not.toBe('none');
    expect(items()).toEqual(['Cut', 'Copy', 'Paste', 'Select All']);
    [...menu()!.querySelectorAll<HTMLElement>('.split-menu-item')].find((i) => i.textContent === 'Select All')!.click();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
    expect(menu()!.style.display).toBe('none');
  });

  it("leaves a field's selection and caret as they were at a right click, whatever the engine did between press and menu", () => {
    const field = document.createElement('input');
    field.value = 'colour';
    document.body.appendChild(field);
    // A caret, then a selection, each kept: the engine moves the caret to the click (Chromium, WebKitGTK), or
    // selects the word under it (WebKit on the Mac: all of a one-word search) before the menu event.
    for (const [start, end] of [[3, 3], [1, 4]] as const) {
      field.setSelectionRange(start, end);
      fire(field, 'mousedown', { button: 2, buttons: 2 });
      field.setSelectionRange(0, 6);
      expect(fire(field, 'contextmenu', { button: 2 })).toBe(true);
      expect([field.selectionStart, field.selectionEnd]).toEqual([start, end]);
      expect(menu()?.style.display).toBe('block');
    }
  });

  it("keeps the Mac's Control+click's selection too, and leaves a left press alone", () => {
    const field = document.createElement('input');
    field.value = 'colour panel';
    document.body.appendChild(field);
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
    try {
      field.setSelectionRange(2, 2);
      fire(field, 'mousedown', { button: 0, ctrlKey: true });
      field.setSelectionRange(0, 6);
      fire(field, 'contextmenu', { button: 0, ctrlKey: true });
      expect([field.selectionStart, field.selectionEnd]).toEqual([2, 2]);
    } finally {
      delete (navigator as { platform?: string }).platform;
    }
    // A left press moves the caret as it should; a menu from the keyboard (no press) keeps what is there.
    field.setSelectionRange(2, 2);
    fire(field, 'mousedown', { button: 0 });
    field.setSelectionRange(5, 5);
    fire(field, 'contextmenu', { button: 0 });
    expect([field.selectionStart, field.selectionEnd]).toEqual([5, 5]);
  });

  it("cuts, copies and pastes through Termpaper's clipboard, never the engine's API (its read asks in its own prompt)", async () => {
    const field = document.createElement('input');
    field.value = 'hello world';
    document.body.appendChild(field);
    let held = 'pasted';
    const clipboard = { read: vi.fn(async () => held), write: vi.fn(async (t: string) => { held = t; }) };
    const webApi = { readText: vi.fn(), writeText: vi.fn() };
    Object.defineProperty(navigator, 'clipboard', { value: webApi, configurable: true });
    useClipboardForChecks(clipboard);
    try {
      const choose = (label: string) => {
        fire(field, 'contextmenu', { button: 2, clientX: 10, clientY: 20 });
        [...menu()!.querySelectorAll<HTMLElement>('.split-menu-item')].find((i) => i.textContent === label)!.click();
      };
      field.setSelectionRange(0, 5);
      choose('Copy');
      expect(clipboard.write).toHaveBeenLastCalledWith('hello');
      choose('Cut');
      expect(clipboard.write).toHaveBeenLastCalledWith('hello');
      expect(field.value).toBe(' world');
      field.setSelectionRange(0, 0);
      choose('Paste');
      await vi.waitFor(() => expect(field.value).toBe('hello world'));
      expect(webApi.readText).not.toHaveBeenCalled();
      expect(webApi.writeText).not.toHaveBeenCalled();
    } finally {
      useClipboardForChecks(null);
    }
  });

  it('leaves a menu the app shows itself to the app (it prevents the default already)', () => {
    const pane = document.createElement('div');
    let opened = false;
    pane.addEventListener('contextmenu', (e) => { e.preventDefault(); opened = true; });
    document.body.appendChild(pane);
    expect(fire(pane, 'contextmenu', { button: 2 })).toBe(true);
    expect(opened).toBe(true);
    expect(menu()?.style.display ?? 'none').toBe('none');
  });

  it('lets nothing in the app\'s chrome be dragged out (an image, a link, selected text)', () => {
    const img = document.createElement('img');
    document.body.appendChild(img);
    const e = new Event('dragstart', { bubbles: true, cancelable: true });
    img.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});

describe('isBrowserKey', () => {
  const key = (key: string, mods: Partial<KeyboardEventInit> = {}) => new KeyboardEvent('keydown', { key, ...mods });
  it('names the engine\'s own shortcuts: reload, find, print, save, source, devtools, zoom, caret browsing, history, new window', () => {
    const browser = [
      key('F5'), key('r', { ctrlKey: true }), key('R', { ctrlKey: true, shiftKey: true }), key('f', { ctrlKey: true }), key('F3'),
      key('p', { ctrlKey: true }), key('s', { ctrlKey: true }), key('u', { ctrlKey: true }), key('F12'),
      key('I', { ctrlKey: true, shiftKey: true }), key('J', { ctrlKey: true, shiftKey: true }), key('C', { ctrlKey: true, shiftKey: true }),
      key('=', { ctrlKey: true }), key('+', { ctrlKey: true }), key('-', { ctrlKey: true }), key('0', { ctrlKey: true }), key('F7'),
      key('ArrowLeft', { altKey: true }), key('ArrowRight', { altKey: true }), key('BrowserBack'), key('BrowserForward'),
      key('n', { ctrlKey: true }), key('t', { ctrlKey: true }), key('j', { ctrlKey: true }), key('h', { ctrlKey: true }), key('d', { ctrlKey: true }),
    ];
    for (const e of browser) expect([e.key, e.ctrlKey, e.shiftKey, e.altKey, isBrowserKey(e)]).toEqual([e.key, e.ctrlKey, e.shiftKey, e.altKey, true]);
  });
  it('leaves typing and editing keys alone', () => {
    for (const e of [key('a'), key('c', { ctrlKey: true }), key('v', { ctrlKey: true }), key('a', { ctrlKey: true }), key('Enter'), key('F1'), key('ArrowLeft')]) {
      expect([e.key, isBrowserKey(e)]).toEqual([e.key, false]);
    }
  });
});

describe('the app-level key guard', () => {
  it('keeps an engine shortcut from the engine in the chrome and in text fields, never from the terminal', () => {
    const stop = suppressBrowserMenus(document);
    const field = document.createElement('input');
    const terminal = document.createElement('textarea');
    terminal.className = 'xterm-helper-textarea';
    document.body.append(field, terminal);
    const press = (target: Element, init: KeyboardEventInit) => {
      const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    try {
      expect(press(field, { key: 'f', ctrlKey: true })).toBe(true);
      expect(press(document.body, { key: 'F5' })).toBe(true);
      // The terminal decides for itself (xterm sends F5 and Ctrl+R to the program, and prevents the default).
      expect(press(terminal, { key: 'F5' })).toBe(false);
      expect(press(field, { key: 'a', ctrlKey: true })).toBe(false);
    } finally {
      stop();
      document.body.innerHTML = '';
    }
  });
});

describe('the app\'s chrome looks like the app, not a web page', () => {
  it('turns off spellcheck, autocorrect and autofill in a text field as it takes the keyboard', () => {
    const stop = suppressBrowserMenus(document);
    const field = document.createElement('input');
    document.body.appendChild(field);
    try {
      field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(field.spellcheck).toBe(false);
      expect(field.getAttribute('autocomplete')).toBe('off');
      expect(field.getAttribute('autocorrect')).toBe('off');
      expect(field.getAttribute('autocapitalize')).toBe('off');
    } finally {
      stop();
      document.body.innerHTML = '';
    }
  });

  it('styles out selection, drag images, focus rings and scrollbars of the engine', () => {
    const stop = suppressBrowserMenus(document);
    try {
      const css = document.getElementById('termpaper-no-browser-surface')?.textContent ?? '';
      for (const rule of ['user-select: none', '-webkit-user-drag: none', ':focus-visible', '::-webkit-scrollbar']) expect(css).toContain(rule);
    } finally {
      stop();
    }
    expect(document.getElementById('termpaper-no-browser-surface')).toBeNull();
  });
});

describe('a file dropped where no content takes it', () => {
  it('is refused by the app\'s document, so the engine never opens it in the window', () => {
    const stop = suppressBrowserMenus(document);
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    document.body.appendChild(screen);
    try {
      for (const type of ['dragenter', 'dragover', 'drop']) {
        const e = new Event(type, { bubbles: true, cancelable: true });
        screen.dispatchEvent(e);
        expect([type, e.defaultPrevented]).toEqual([type, true]);
      }
    } finally {
      stop();
      document.body.innerHTML = '';
    }
  });
});

describe("a text field's copy and paste keys, as a pane's", () => {
  let stop: () => void;
  let copies: string[];
  beforeEach(() => {
    stop = suppressBrowserMenus(document);
    copies = [];
    useClipboardForChecks({ read: async () => 'from the clipboard', write: async (t) => { copies.push(t); } });
  });
  afterEach(() => { stop(); useClipboardForChecks(null); document.body.innerHTML = ''; });

  const press = (target: Element, key: string, mods: { ctrl?: boolean; shift?: boolean } = {}) => {
    const e = new KeyboardEvent('keydown', { key, code: key === 'Insert' ? 'Insert' : `Key${key.toUpperCase()}`, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('Ctrl+Shift+C and Ctrl+Insert copy the selected text; Ctrl+Shift+V and Shift+Insert paste over it', async () => {
    const field = document.createElement('input');
    field.value = 'hello world';
    document.body.appendChild(field);
    field.focus();
    field.setSelectionRange(0, 5);
    expect(press(field, 'C', { ctrl: true, shift: true })).toBe(true);
    expect(press(field, 'Insert', { ctrl: true })).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(copies).toEqual(['hello', 'hello']);
    // Each press is the field's: no program's page may take it (page-clipboard.ts).
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'clipboard_key_taken')).toHaveLength(2);
    expect(press(field, 'V', { ctrl: true, shift: true })).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(field.value).toBe('from the clipboard world');
    // Shift+Insert, though no longer a pane's Paste key by default, still pastes in a field.
    field.setSelectionRange(field.value.length, field.value.length);
    expect(press(field, 'Insert', { shift: true })).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(field.value).toBe('from the clipboard worldfrom the clipboard');
  });

  it("leaves Ctrl+C and Ctrl+V to the engine's own copy and paste, and a dialog that keeps its keys still has them", async () => {
    const dialog = document.createElement('div');
    dialog.addEventListener('keydown', (e) => e.stopPropagation());
    const field = document.createElement('input');
    field.value = 'abc';
    dialog.appendChild(field);
    document.body.appendChild(dialog);
    field.select();
    expect(press(field, 'c', { ctrl: true })).toBe(false);
    expect(press(field, 'v', { ctrl: true })).toBe(false);
    expect(press(field, 'C', { ctrl: true, shift: true })).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(copies).toEqual(['abc']);
  });
});

describe("the Mac's Edit menu's Select All (editMenuSelectAll)", () => {
  afterEach(() => { document.body.innerHTML = ''; });
  const pane = () => {
    const container = document.createElement('div');
    const textarea = document.createElement('textarea');
    textarea.className = 'xterm-helper-textarea';
    container.appendChild(textarea);
    document.body.appendChild(container);
    return { container, textarea, terminal: { selectAll: vi.fn() } };
  };

  it("selects all of the text field with the keyboard, not the pane", () => {
    const p = pane();
    const field = document.createElement('input');
    field.value = 'abc';
    document.body.appendChild(field);
    field.focus();
    editMenuSelectAll(document, p);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 3]);
    expect(p.terminal.selectAll).not.toHaveBeenCalled();
  });

  it("passes it on to a program's page with the keyboard, inside the pane, and selects nothing of the terminal", () => {
    const p = pane();
    const frame = document.createElement('iframe');
    p.container.appendChild(frame);
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
    frame.focus();
    expect(document.activeElement).toBe(frame);
    editMenuSelectAll(document, p);
    expect(post).toHaveBeenCalledWith({ type: 'termpaper', name: '_select_all' }, '*');
    expect(p.terminal.selectAll).not.toHaveBeenCalled();
  });

  it('selects all of the pane with the keyboard', () => {
    const p = pane();
    p.textarea.focus();
    editMenuSelectAll(document, p);
    expect(p.terminal.selectAll).toHaveBeenCalledTimes(1);
  });
});
