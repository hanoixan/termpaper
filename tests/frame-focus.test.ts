import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The presses here are made by the test, standing in for the user's own (src/trusted.ts).
vi.mock('../src/trusted', () => ({ trustedInput: () => true }));
import { blockedFrameFocus, EXPECT_MS, HOLD_MS, POLL_MS, expectFrameFocus, guardFrame, releaseFrameHold, setFrameFocusClock } from '../src/frame-focus';

let now = 0;

function setup() {
  const terminal = document.createElement('textarea');
  const frame = document.createElement('iframe');
  document.body.append(terminal, frame);
  guardFrame(frame);
  terminal.focus();
  const heard = vi.fn();
  frame.addEventListener('focus', heard);
  const focusFrame = () => frame.dispatchEvent(new FocusEvent('focus'));
  const terminalFocus = vi.spyOn(terminal, 'focus');
  return { terminal, frame, heard, focusFrame, terminalFocus };
}

describe('frame focus guard (RFC 11.3)', () => {
  beforeEach(() => {
    now = 1000;
    setFrameFocusClock(() => now);
  });
  afterEach(() => { document.body.innerHTML = ''; });

  it('gives the keyboard back when a page focuses itself, unheard by the frame', () => {
    const t = setup();
    const before = blockedFrameFocus();
    t.focusFrame();
    expect(t.terminalFocus).toHaveBeenCalledTimes(1);
    expect(t.heard).not.toHaveBeenCalled();
    expect(blockedFrameFocus()).toBe(before + 1);
  });

  it('never takes the pointer being over a frame for a click: a page sees its own pointer and can focus itself then', () => {
    const t = setup();
    t.frame.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    t.frame.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    t.focusFrame();
    expect(t.heard).not.toHaveBeenCalled();
    expect(t.terminalFocus).toHaveBeenCalledTimes(1);
  });

  it('gives the keyboard back to the frame that had it when another frame grabs it', () => {
    const t = setup();
    const other = document.createElement('iframe');
    document.body.appendChild(other);
    const otherFocus = vi.spyOn(other, 'focus').mockImplementation(() => other.dispatchEvent(new FocusEvent('focus')));
    const otherHeard = vi.fn();
    other.addEventListener('focus', otherHeard);
    expectFrameFocus(other);
    other.dispatchEvent(new FocusEvent('focus')); // the user pressed on frame A
    expect(otherHeard).toHaveBeenCalledTimes(1);
    t.focusFrame(); // frame B focuses itself
    expect(t.heard).not.toHaveBeenCalled();
    expect(otherFocus).toHaveBeenCalledTimes(1);
    expect(otherHeard).toHaveBeenCalledTimes(2); // A is let back in: it had the keyboard
    expect(t.terminalFocus).not.toHaveBeenCalled();
  });

  it('lets the terminal move the keyboard there (a nav key, a press), for a moment only', () => {
    const t = setup();
    expectFrameFocus(t.frame);
    now += EXPECT_MS;
    t.focusFrame();
    expect(t.heard).toHaveBeenCalledTimes(1);
    t.terminal.dispatchEvent(new FocusEvent('focus')); // the keyboard went to the terminal
    expectFrameFocus(t.frame);
    now += EXPECT_MS + 1;
    t.terminalFocus.mockClear();
    t.focusFrame();
    expect(t.heard).toHaveBeenCalledTimes(1);
    expect(t.terminalFocus).toHaveBeenCalledTimes(1);
  });

  it('turns back a frame that took the keyboard with no focus event (a window in the background)', async () => {
    const t = setup();
    const before = blockedFrameFocus();
    // Chromium fires no focus events while the window is not focused, but the frame is still the active element.
    Object.defineProperty(document, 'activeElement', { value: t.frame, configurable: true });
    t.terminalFocus.mockImplementation(() => { delete (document as { activeElement?: unknown }).activeElement; });
    await new Promise((r) => setTimeout(r, POLL_MS * 2 + 50));
    expect(t.terminalFocus).toHaveBeenCalledTimes(1);
    expect(blockedFrameFocus()).toBe(before + 1);
    expect(document.activeElement).toBe(t.terminal);
  });

  it('takes the grant back once the keyboard went to the body (a press on chrome that cannot take focus)', async () => {
    const t = setup();
    expectFrameFocus(t.frame);
    t.focusFrame(); // granted: the user pressed on it
    // A press on something that cannot take focus: the frame lost it to the body, with no focus event.
    Object.defineProperty(document, 'activeElement', { value: document.body, configurable: true });
    await new Promise((r) => setTimeout(r, POLL_MS * 2 + 50));
    delete (document as { activeElement?: unknown }).activeElement;
    // The page's own timer focuses it again, with no press: turned back.
    const blocked = blockedFrameFocus();
    t.focusFrame();
    expect(t.heard).toHaveBeenCalledTimes(1);
    expect(blockedFrameFocus()).toBe(blocked + 1);
  });

  it('keeps a frame that had the keyboard when the window comes back to it', () => {
    const t = setup();
    expectFrameFocus(t.frame);
    t.focusFrame();
    // The window lost the focus and got it back: nothing else in the document had it meanwhile.
    t.focusFrame();
    expect(t.heard).toHaveBeenCalledTimes(2);
    expect(t.terminalFocus).not.toHaveBeenCalled();
  });
});

describe('frame focus guard in the panes (RFC 11.3)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('line feed content: a page focusing itself is not taken for a click; Alt+Up to it is', async () => {
    const { SegmentManager } = await import('../src/segment-manager');
    const { createMockTerminal, createRoot } = await import('./protocol/mock-terminal');
    const term = createMockTerminal();
    const segments = new SegmentManager(createRoot());
    segments.init(term);
    const focused = vi.fn();
    segments.onIframeFocused = focused;
    const frame = document.createElement('iframe');
    segments.insertIframe('1', frame, 2);
    frame.dispatchEvent(new FocusEvent('focus'));
    expect(focused).not.toHaveBeenCalled();
    expect(term.focus).toHaveBeenCalled();
    vi.spyOn(frame.contentWindow!, 'focus').mockImplementation(() => frame.dispatchEvent(new FocusEvent('focus')));
    expect(segments.focusIframe('1')).toBe(true);
    expect(focused).toHaveBeenCalledWith('1');
  });

  it('line feed content takes no pointer until a press on it: the press focuses it and forwards the click; wheel still scrolls', async () => {
    const { SegmentManager } = await import('../src/segment-manager');
    const { createMockTerminal, createRoot } = await import('./protocol/mock-terminal');
    const term = createMockTerminal();
    const root = createRoot();
    const segments = new SegmentManager(root);
    segments.init(term);
    const focused = vi.fn();
    segments.onIframeFocused = focused;
    const frame = document.createElement('iframe');
    segments.insertIframe('1', frame, 2);
    const screen = root.querySelector('.xterm-screen')!;
    const shield = frame.parentElement!.querySelector('[data-termpaper-shield]') as HTMLElement;
    expect(shield).not.toBeNull();
    expect(shield.style.display).not.toBe('none');
    // The wheel over unfocused content scrolls the terminal: it reaches the terminal's screen.
    const wheel = vi.fn();
    screen.addEventListener('wheel', wheel);
    shield.dispatchEvent(new Event('wheel', { bubbles: true }));
    expect(wheel).toHaveBeenCalledTimes(1);
    // The parent-side press is the grant: the frame gets the keyboard and the click, the terminal neither.
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    vi.spyOn(frame, 'focus').mockImplementation(() => frame.dispatchEvent(new FocusEvent('focus')));
    const below = vi.fn();
    screen.addEventListener('mousedown', below);
    screen.addEventListener('pointerdown', below);
    shield.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 6 }));
    shield.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 6 }));
    expect(focused).toHaveBeenCalledWith('1');
    expect(shield.style.display).toBe('none');
    expect(post).toHaveBeenCalledWith({ name: '_click', data: { x: 5, y: 6 } }, '*');
    expect(below).not.toHaveBeenCalled();
    // The keyboard went elsewhere: the shield is back.
    frame.dispatchEvent(new FocusEvent('blur'));
    await new Promise((r) => setTimeout(r, 0));
    expect(shield.style.display).toBe('');
    // A file dropped on unfocused content goes to the page, which hands it to its program (drop).
    const files = [new File(['x'], 'f.txt')];
    const over = new Event('dragover', { bubbles: true, cancelable: true });
    shield.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { files } });
    shield.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    expect(post).toHaveBeenLastCalledWith({ name: '_drop', data: files }, '*');
    // While the page's sound icon is armed, the icon's area lets the click through to the page, and only that.
    segments.setShieldHole('1', { left: 10, top: 2, width: 20, height: 12 });
    expect(shield.style.clipPath).toContain('evenodd');
    segments.setShieldHole('1', null);
    expect(shield.style.clipPath).toBe('');
  });

  it('canvas pages: a page focusing itself with nothing focused before gives the keyboard to its pane terminal', async () => {
    const { attachCanvasMode } = await import('../src/canvas/attach');
    const { PaneProtocol } = await import('../src/protocol/pane-protocol');
    const { fakeTerminal } = await import('./canvas/fakes');
    const terminal = Object.assign(fakeTerminal(), { focus: vi.fn() });
    const protocol = new PaneProtocol({ writeTerminal: () => {}, writePty: () => {}, metrics: () => ({ rows: 2, cols: 2, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 16, heightPx: 32 }), requestFrame: (fn) => fn(), promptConsent: () => {} });
    const mode = attachCanvasMode(terminal as never, protocol);
    const record = mode.handler.host.create('<p>', 8, 8);
    const frame = record.page!.element as HTMLIFrameElement;
    frame.dispatchEvent(new FocusEvent('focus'));
    expect(terminal.focus).toHaveBeenCalledTimes(1);
    protocol.dispose();
  });

  it('canvas pages: the terminal giving a page the keyboard (a press) is let through', async () => {
    const { createIframePage } = await import('../src/canvas/page');
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = createIframePage('<p>', 8, 8, layer);
    const frame = page.element as HTMLIFrameElement;
    guardFrame(frame); // as attachCanvasMode does for every page
    const heard = vi.fn();
    frame.addEventListener('focus', heard);
    frame.dispatchEvent(new FocusEvent('focus'));
    expect(heard).not.toHaveBeenCalled();
    vi.spyOn(frame, 'focus').mockImplementation(() => frame.dispatchEvent(new FocusEvent('focus')));
    page.focus();
    expect(heard).toHaveBeenCalledTimes(1);
    page.destroy();
  });
});

describe('frame focus guard: the user\'s press holds the keyboard (owner\'s Windows retest, bug 2)', () => {
  beforeEach(() => {
    now = 1000;
    setFrameFocusClock(() => now);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function granted() {
    const terminal = document.createElement('textarea');
    const frame = document.createElement('iframe');
    document.body.append(terminal, frame);
    guardFrame(frame);
    terminal.focus();
    const regrant = vi.fn(() => {
      expectFrameFocus(frame);
      frame.focus();
    });
    expectFrameFocus(frame, regrant);
    frame.focus();
    return { terminal, frame, regrant };
  }

  it('gives the frame the keyboard again when the window\'s activation restores the terminal after the press', () => {
    const t = granted();
    expect(document.activeElement).toBe(t.frame);
    t.terminal.focus(); // WebView2 restoring the element focused before, by no act of the user's
    vi.runAllTimers();
    expect(t.regrant).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(t.frame);
    t.terminal.focus(); // once only
    vi.runAllTimers();
    expect(t.regrant).toHaveBeenCalledTimes(1);
  });

  it('lets the keyboard go after the hold, at the user\'s next act, and at Termpaper\'s own release', () => {
    let t = granted();
    now += HOLD_MS + 1;
    t.terminal.focus();
    vi.runAllTimers();
    expect(t.regrant).not.toHaveBeenCalled();
    document.body.innerHTML = '';
    t = granted();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); // the user's (trustedInput is mocked)
    t.terminal.focus();
    vi.runAllTimers();
    expect(t.regrant).not.toHaveBeenCalled();
    document.body.innerHTML = '';
    t = granted();
    releaseFrameHold();
    t.terminal.focus();
    vi.runAllTimers();
    expect(t.regrant).not.toHaveBeenCalled();
  });
});
