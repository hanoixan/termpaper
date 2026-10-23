// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { copySelection } from '../src/clipboard';

describe('copySelection', () => {
  const writeText = vi.fn(async (_text: string) => {});
  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });
  const terminal = (selection: string | null) => ({
    hasSelection: () => selection !== null,
    getSelection: () => selection ?? '',
    clearSelection: vi.fn(),
  });

  it('copies the rectangle selection first, leaving the terminal\'s', () => {
    const t = terminal('line');
    expect(copySelection('rect', t)).toBe(true);
    expect(writeText).toHaveBeenCalledWith('rect');
    expect(t.clearSelection).not.toHaveBeenCalled();
  });

  it('copies the terminal\'s selection, then clears it', () => {
    const t = terminal('line');
    expect(copySelection(null, t)).toBe(true);
    expect(writeText).toHaveBeenCalledWith('line');
    expect(t.clearSelection).toHaveBeenCalledTimes(1);
  });

  it('copies nothing without a selection (Ctrl+C goes to the program)', () => {
    const t = terminal(null);
    expect(copySelection(null, t)).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});
