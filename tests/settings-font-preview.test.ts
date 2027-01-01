import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';

describe("Settings' font preview", () => {
  // The Font size slider is under the preview: a preview that grew and shrank with the size moved the slider
  // between a double click's two presses (the first sets the size under the pointer), and the second press
  // missed it, so the double click never gave the default.
  it('keeps one height whatever the font size, room for the largest, so what is under it stays put', () => {
    const p = new SettingsPanel(vi.fn(), { windowOpacity: true });
    const preview = p.element.querySelector<HTMLElement>('.settings-font-preview')!;
    const heights = [8, 14, 32].map((fontSize) => {
      p.loadValues({ ...parseSettings('{}'), fontSize });
      expect(preview.style.fontSize).toBe(`${fontSize}px`);
      return preview.style.height;
    });
    expect(new Set(heights).size).toBe(1);
    expect(parseFloat(heights[0]!)).toBeGreaterThanOrEqual(32 * 1.2);
    expect(preview.style.lineHeight).toBe(heights[0]);
  });
});
