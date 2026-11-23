import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const css = readFileSync(resolve(__dirname, '../src/styles/titlebar.css'), 'utf8');
const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\#]/g, '\\$&');
  const m = new RegExp(`(^|\\n|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(m, `the rule ${selector}`).not.toBeNull();
  return m![2]!;
}

const px = (decls: string, prop: string) => {
  const m = new RegExp(`(^|[;\\s])${prop}:\\s*(\\d+)px`).exec(decls);
  expect(m, `${prop} in ${decls}`).not.toBeNull();
  return Number(m![2]);
};

describe('the title bar\'s right-hand buttons', () => {
  it('keep one window button\'s width between the window sets and settings buttons and the window buttons', () => {
    // Termpaper's window buttons are 28 px wide; the gap is one of them.
    const button = px(rule('.titlebar-btn'), 'width');
    expect(px(rule('#titlebar'), '--tp-window-button-width')).toBe(button);
    expect(rule('#titlebar-settings-gap')).toMatch(/width:\s*var\(--tp-window-button-width\)/);
    // DWM's caption buttons (46 px) in the system's frame on Windows.
    expect(px(rule('html.tp-frame-system.tp-frame-windows #titlebar'), '--tp-window-button-width')).toBe(46);
  });

  it('are the window sets and settings buttons side by side, then the gap, then the window buttons', () => {
    const order = [...html.matchAll(/id="(titlebar-[a-z-]+)"/g)].map((m) => m[1]);
    const at = (id: string) => order.indexOf(id);
    expect(at('titlebar-settings')).toBe(at('titlebar-window-sets') + 1);
    expect(at('titlebar-settings-gap')).toBe(at('titlebar-settings') + 1);
    expect(at('titlebar-controls')).toBe(at('titlebar-settings-gap') + 1);
  });
});
