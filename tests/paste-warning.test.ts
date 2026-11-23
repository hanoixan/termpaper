import { afterEach, describe, expect, it, vi } from 'vitest';
import { asksBeforePaste, confirmMultiLinePaste, pasteChecked, pasteWarningShown } from '../src/paste-warning';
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
    expect(await before).toBe(false);
    expect(document.querySelector('.paste-warning .wsm-text')!.textContent).toContain('ends in a line break');
    document.querySelector<HTMLButtonElement>('.paste-warning-paste')!.click();
    expect(await after).toBe(true);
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
