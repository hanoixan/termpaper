import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blockedFrameFocus, EXPECT_MS, POLL_MS, expectFrameFocus, guardFrameFocus, setFrameFocusClock } from '../src/frame-focus';

let now = 0;

function setup() {
  guardFrameFocus(document);
  const terminal = document.createElement('textarea');
  const frame = document.createElement('iframe');
  document.body.append(terminal, frame);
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

  it('lets a click put it there: the pointer is over the frame', () => {
    const t = setup();
    t.frame.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    t.focusFrame();
    expect(t.heard).toHaveBeenCalledTimes(1);
    expect(t.terminalFocus).not.toHaveBeenCalled();
    // The pointer left: a later focus of its own is turned back, once the keyboard went elsewhere.
    t.frame.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
    t.terminal.dispatchEvent(new FocusEvent('focus')); // the keyboard went to the terminal
    t.terminalFocus.mockClear();
    t.focusFrame();
    expect(t.terminalFocus).toHaveBeenCalledTimes(1);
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

  it('canvas pages: the terminal giving a page the keyboard (a press) is let through', async () => {
    const { createIframePage } = await import('../src/canvas/page');
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = createIframePage('<p>', 8, 8, layer);
    const frame = page.element as HTMLIFrameElement;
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
