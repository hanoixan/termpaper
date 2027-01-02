import { describe, expect, it } from 'vitest';
import { createPaneHeader, releasePaneHeader } from '../src/pane-header';

describe("the pane bar's shell icon", () => {
  it('is the bar\'s first child, before the title, decorative', () => {
    const header = createPaneHeader();
    expect([...header.el.children].map((c) => c.className)).toEqual(['pane-header-shell-icon', 'pane-header-title', 'pane-header-time', 'pane-header-gear']);
    expect(header.icon.tagName).toBe('IMG');
    expect(header.icon).toBe(header.el.firstElementChild);
    expect(header.icon.alt).toBe('');
    releasePaneHeader(header);
  });
});
