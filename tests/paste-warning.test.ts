import { afterEach, describe, expect, it, vi } from 'vitest';
import { asksBeforePaste, confirmMultiLinePaste, joinLines, pasteChecked, pasteWarningShown } from '../src/paste-warning';
import { getSettings } from '../src/settings';

afterEach(() => {
  document.querySelectorAll('.paste-warning-overlay').forEach((e) => e.remove());
  getSettings().warnMultiLinePaste = true;
});

describe('the question before a multi-line paste', () => {
  it('asks for text with a line break (CR, LF or CRLF, a trailing one too), only without bracketed paste and with the setting on', () => {
    for (const text of ['a\nb', 'a\rb', 'a\r\nb', 'one line\n']) expect(asksBeforePaste(text, false, true)).toBe(true);
    expect(asksBeforePaste('one line', false, true)).toBe(false);
    expect(asksBeforePaste('a\nb', true, true)).toBe(false);
    expect(asksBeforePaste('a\nb', false, false)).toBe(false);
  });

  it('says how many lines, shows the first of them, and has the keyboard on Cancel; a new question cancels the one before', async () => {
    const before = confirmMultiLinePaste('a\nb\nc');
    expect(pasteWarningShown()).toBe(true);
    expect(document.querySelector('.paste-warning .wsm-text')!.textContent).toContain('3 lines');
    expect(document.activeElement).toBe(document.querySelector('.paste-warning-cancel'));
    const after = confirmMultiLinePaste('ls\n');
    expect(await before).toBeNull();
    expect(document.querySelector('.paste-warning .wsm-text')!.textContent).toContain('ends in a line break');
    document.querySelector<HTMLButtonElement>('.paste-warning-paste')!.click();
    expect(await after).toBe('ls\n');
    expect(pasteWarningShown()).toBe(false);
  });

  it('shows at most a few lines of a long text', () => {
    void confirmMultiLinePaste(Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n'));
    const shown = document.querySelector('.paste-warning-text')!.textContent!.split('\n');
    expect(shown.length).toBeLessThan(12);
    expect(shown[shown.length - 1]).toBe('…');
  });

  it('a press outside it cancels, and the paste is not made', async () => {
    const terminal = { paste: vi.fn(), modes: { bracketedPasteMode: false } };
    const pasted = pasteChecked(terminal, 'x\ny');
    const overlay = document.querySelector('.paste-warning-overlay')!;
    overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(await pasted).toBe(false);
    expect(terminal.paste).not.toHaveBeenCalled();
  });
});

describe('Paste as one line', () => {
  it('joins the lines with one space: CRLF, LF and CR, and a run of them, each make one space', () => {
    expect(joinLines('a\r\nb')).toBe('a b');
    expect(joinLines('a\nb')).toBe('a b');
    expect(joinLines('a\rb')).toBe('a b');
    expect(joinLines('a\n\n\nb\r\n\r\nc\r\n\rd')).toBe('a b c d');
    expect(joinLines('one line')).toBe('one line');
  });

  it('drops line breaks at the start and the end: no leading space, no trailing space, nothing that runs', () => {
    expect(joinLines('ls -l\n')).toBe('ls -l');
    expect(joinLines('a\r\nb\r\n\r\n')).toBe('a b');
    expect(joinLines('\n\ra\nb')).toBe('a b');
    expect(joinLines('\r\n')).toBe('');
  });

  it('keeps spaces of the text itself', () => {
    expect(joinLines('a \n b')).toBe('a   b');
  });

  it('is a box, off each time the question shows, and not where the keyboard starts', async () => {
    const first = confirmMultiLinePaste('a\nb');
    const box = document.querySelector<HTMLInputElement>('.paste-warning-one-line input[type="checkbox"]')!;
    expect(box).not.toBeNull();
    expect(box.checked).toBe(false);
    expect(document.querySelector('.paste-warning-one-line')!.textContent).toContain('Paste as one line');
    expect(document.activeElement).toBe(document.querySelector('.paste-warning-cancel'));
    box.click();
    document.querySelector<HTMLButtonElement>('.paste-warning-paste')!.click();
    expect(await first).toBe('a b');
    void confirmMultiLinePaste('c\nd');
    expect(document.querySelector<HTMLInputElement>('.paste-warning-one-line input')!.checked).toBe(false);
  });

  it('ticked, Paste pastes the one line; unticked, the text as it is; Cancel pastes nothing either way', async () => {
    const terminal = { paste: vi.fn(), modes: { bracketedPasteMode: false } };
    let pasted = pasteChecked(terminal, 'echo one\r\necho two\n');
    document.querySelector<HTMLInputElement>('.paste-warning-one-line input')!.click();
    document.querySelector<HTMLButtonElement>('.paste-warning-paste')!.click();
    expect(await pasted).toBe(true);
    expect(terminal.paste).toHaveBeenLastCalledWith('echo one echo two');

    pasted = pasteChecked(terminal, 'x\ny');
    document.querySelector<HTMLButtonElement>('.paste-warning-paste')!.click();
    expect(await pasted).toBe(true);
    expect(terminal.paste).toHaveBeenLastCalledWith('x\ny');

    pasted = pasteChecked(terminal, 'p\nq');
    document.querySelector<HTMLInputElement>('.paste-warning-one-line input')!.click();
    document.querySelector<HTMLButtonElement>('.paste-warning-cancel')!.click();
    expect(await pasted).toBe(false);
    expect(terminal.paste).toHaveBeenCalledTimes(2);
  });

  it('is in the Tab order with Paste and Cancel, and a key on it stays in the question', () => {
    void confirmMultiLinePaste('a\nb');
    const box = document.querySelector<HTMLInputElement>('.paste-warning-one-line input')!;
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    box.focus();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    document.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
    expect(box.tabIndex).toBe(0);
  });
});
