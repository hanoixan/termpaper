import { describe, expect, it } from 'vitest';
import { createPaneHeader, formatChangeTime, paneHeadersDrawn, releasePaneHeader } from '../src/pane-header';

describe('the pane bar\'s change time', () => {
  const at = (h: number, m: number, day = 10) => new Date(2026, 10, day, h, m);

  it('is h:mm am or pm within a day: no leading zero, lower case, no space', () => {
    const now = at(23, 59);
    expect(formatChangeTime(at(15, 7), now)).toBe('3:07pm');
    expect(formatChangeTime(at(0, 30), now)).toBe('12:30am');
    expect(formatChangeTime(at(12, 0), now)).toBe('12:00pm');
  });

  it('takes the date once it is 24 hours old: 23 h 59 m is still the time alone', () => {
    const then = at(15, 7, 9);
    expect(formatChangeTime(then, at(15, 6))).toBe('3:07pm');
    expect(formatChangeTime(then, at(15, 7))).toBe('2026-11-09 3:07pm');
  });

  it('shows the pane\'s start until its first bytes, or the time saved with it', () => {
    const started = new Date(2026, 10, 10, 9, 5).getTime();
    expect(createPaneHeader(started).changedAt).toBe(started);
    expect(createPaneHeader(started).time.textContent).toBe(formatChangeTime(new Date(started), new Date()));
  });

  it("lets a closed pane's bar go, though the bar is still in the pane's detached box", () => {
    const before = paneHeadersDrawn();
    const pane = document.createElement('div');
    const header = createPaneHeader();
    pane.append(header.el);
    expect(paneHeadersDrawn()).toBe(before + 1);
    releasePaneHeader(header);
    expect(paneHeadersDrawn()).toBe(before);
  });
});
