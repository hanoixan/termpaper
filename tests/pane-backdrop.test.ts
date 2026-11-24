/**
 * A pane's own background: each field it sets over the window's, the rest the window's; read from a saved
 * file carefully; kept with the pane in its layout.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

import { paneSettings } from '../src/pane-backdrop';
import { defaultSetting, type Settings } from '../src/settings';
import { asPreset, parsePaneBackground, parseWindowLayout } from '../src/layout';

const window = (over: Partial<Settings> = {}): Settings => ({
  ...(Object.fromEntries((['backgroundType', 'backgroundImagePath', 'backgroundPageUrl', 'backgroundPageNetwork', 'backgroundImageOpacity', 'backgroundScreenSpace', 'backgroundColor'] as const)
    .map((k) => [k, defaultSetting(k)])) as unknown as Settings),
  ...over,
});

describe("a pane's own background over the window's", () => {
  it("is the window's, field by field, where the pane sets none", () => {
    const w = window({ backgroundType: 'webpage', backgroundPageUrl: 'https://example.com', backgroundImageOpacity: 70, backgroundScreenSpace: true });
    expect(paneSettings(w, null)).toBe(w);
    expect(paneSettings(w, {})).toBe(w);
    const s = paneSettings(w, { opacity: 30 });
    expect([s.backgroundType, s.backgroundPageUrl, s.backgroundImageOpacity, s.backgroundScreenSpace]).toEqual(['webpage', 'https://example.com', 30, true]);
  });

  it('takes each field the pane sets', () => {
    const s = paneSettings(window({ backgroundImagePath: '/w.png' }), { type: 'webpage', pageUrl: '/p/index.html', pageNetwork: true, screenSpace: false });
    expect([s.backgroundType, s.backgroundPageUrl, s.backgroundPageNetwork, s.backgroundScreenSpace, s.backgroundImagePath]).toEqual(['webpage', '/p/index.html', true, false, '/w.png']);
  });

  it('with None, is the background colour alone, whatever the window has', () => {
    const s = paneSettings(window({ backgroundType: 'webpage', backgroundPageUrl: 'https://example.com', backgroundImagePath: '/w.png' }), { type: 'none' });
    expect([s.backgroundType, s.backgroundImagePath, s.backgroundPageUrl]).toEqual(['image', '', '']);
  });
});

describe("a pane's own background as saved", () => {
  it('keeps only the fields it knows, of their type, the opacity clamped', () => {
    expect(parsePaneBackground({ type: 'webpage', pageUrl: ' https://x.test ', pageNetwork: true, opacity: 140, screenSpace: false, extra: 1 }))
      .toEqual({ type: 'webpage', pageUrl: 'https://x.test', pageNetwork: true, opacity: 100, screenSpace: false });
    expect(parsePaneBackground({ type: 'video', imagePath: 'a\u0007b', opacity: 'x', pageNetwork: 'yes' })).toBeNull();
    expect(parsePaneBackground('image')).toBeNull();
    expect(parsePaneBackground({ type: 'none', opacity: -5 })).toEqual({ type: 'none', opacity: 0 });
  });

  it('is kept with the pane in a window and in a preset', () => {
    const raw = { version: 1, id: 'w', bounds: null, activeTab: 0, tabs: [{ shellName: 'bash', focusedPane: null, root: { type: 'pane', id: 'p', shell: null, startCwd: null, cwd: '/x', command: null, background: { type: 'image', imagePath: '/sea.png' } } }] };
    const tabs = parseWindowLayout(raw)!.tabs;
    const root = tabs[0]!.root;
    expect(root.type === 'pane' && root.background).toEqual({ type: 'image', imagePath: '/sea.png' });
    const preset = asPreset(tabs)[0]!.root;
    expect(preset.type === 'pane' && preset.background).toEqual({ type: 'image', imagePath: '/sea.png' });
  });
});
