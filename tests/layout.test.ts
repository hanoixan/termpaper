// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  asPreset, isValidPresetName, lastActive, normalizeSizes, paneHeaderMetrics, paneLayouts,
  parseScrollback, parseTemplate, parseWindowLayout, spawnCwd, stableStringify, timeAgo, withFreshIds, isLaterVersion,
} from '../src/layout';
import type { PaneLayout, TabLayout } from '../src/layout';

const pane = (id: string, extra: Partial<PaneLayout> = {}): PaneLayout =>
  ({ type: 'pane', id, shell: null, startCwd: null, cwd: null, command: null, ...extra });

describe('stableStringify', () => {
  it('sorts keys at every level and ends with a newline', () => {
    expect(stableStringify({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } }))
      .toBe('{\n  "a": {\n    "c": null,\n    "d": [\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n');
  });

  it('gives the same bytes whatever order keys were set in', () => {
    expect(stableStringify({ x: 1, y: 2 })).toBe(stableStringify({ y: 2, x: 1 }));
  });

  it('leaves out undefined fields', () => {
    expect(stableStringify({ a: undefined, b: 1 })).toBe('{\n  "b": 1\n}\n');
  });
});

describe('normalizeSizes', () => {
  it('scales to a sum of 1 and rounds', () => {
    expect(normalizeSizes([1, 1, 2], 3)).toEqual([0.25, 0.25, 0.5]);
    expect(normalizeSizes([1, 2], 2)).toEqual([0.3333, 0.6667]);
  });

  it('falls back to equal sizes when the list is unusable', () => {
    expect(normalizeSizes([0.5], 2)).toEqual([0.5, 0.5]);
    expect(normalizeSizes([0.5, -1], 2)).toEqual([0.5, 0.5]);
    expect(normalizeSizes('x', 2)).toEqual([0.5, 0.5]);
  });
});

describe('parseWindowLayout', () => {
  const minimal = { version: 1, id: 'w', bounds: null, activeTab: 0, tabs: [{ shellName: 'cmd', focusedPane: null, root: { type: 'pane', id: 'p', shell: 'cmd.exe', startCwd: null, cwd: null, command: null } }] };

  it("keeps a tab's Maximize Focused Pane when it is on", () => {
    const tab = { ...minimal.tabs[0], maximizeFocusedPane: true };
    expect(parseWindowLayout({ ...minimal, tabs: [tab] })!.tabs[0]!.maximizeFocusedPane).toBe(true);
  });

  it("leaves a tab's Maximize Focused Pane out when it is off, absent or not a boolean", () => {
    for (const value of [false, undefined, 'yes', 1]) {
      const tab = { ...minimal.tabs[0], maximizeFocusedPane: value };
      expect('maximizeFocusedPane' in parseWindowLayout({ ...minimal, tabs: [tab] })!.tabs[0]!).toBe(false);
    }
  });

  it("turns a window's Maximize Focused Pane (saved before it was each tab's) on in each of its tabs, and keeps it", () => {
    const layout = parseWindowLayout({ ...minimal, tabs: [minimal.tabs[0], minimal.tabs[0]], maximizeFocusedPane: true })!;
    expect(layout.tabs.map((t) => t.maximizeFocusedPane)).toEqual([true, true]);
    expect(layout.maximizeFocusedPane).toBe(true);
    for (const value of [false, undefined, 'yes', 1]) {
      expect('maximizeFocusedPane' in parseWindowLayout({ ...minimal, maximizeFocusedPane: value })!).toBe(false);
    }
  });

  const file = {
    version: 1,
    id: 'w1',
    bounds: { x: 10, y: 20, width: 800, height: 600, maximized: true },
    activeTab: 1,
    tabs: [
      { shellName: 'Bash', focusedPane: 'p2', root: {
        type: 'split', direction: 'vertical', sizes: [0.3, 0.7],
        children: [{ type: 'pane', id: 'p1', shell: 'bash.exe', cwd: '/home' }, { type: 'pane', id: 'p2', command: 'htop' }],
      } },
      { shellName: 'cmd', focusedPane: 'nope', root: { type: 'pane', id: 'p3' } },
    ],
  };

  it('round-trips a valid file', () => {
    const parsed = parseWindowLayout(JSON.parse(stableStringify(file)))!;
    expect(parsed.id).toBe('w1');
    expect(parsed.bounds).toEqual(file.bounds);
    expect(parsed.activeTab).toBe(1);
    expect(paneLayouts(parsed.tabs[0].root).map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(paneLayouts(parsed.tabs[0].root)[1].command).toBe('htop');
    expect(parsed.tabs[0].focusedPane).toBe('p2');
    expect(parsed.tabs[1].focusedPane).toBeNull();
    expect(parseWindowLayout(JSON.parse(stableStringify(parsed)))).toEqual(parsed);
  });

  it('drops bad nodes and collapses a split left with one child', () => {
    const parsed = parseWindowLayout({ tabs: [{ root: {
      type: 'split', direction: 'horizontal', sizes: [0.5, 0.5], children: [{ type: 'pane' }, { type: 'pane', id: 'ok' }],
    } }] })!;
    expect(parsed.tabs[0].root).toEqual(pane('ok'));
    expect(parsed.tabs[0].shellName).toBe('Terminal');
  });

  it('rejects files with no usable tab, and ignores unusable bounds', () => {
    expect(parseWindowLayout(null)).toBeNull();
    expect(parseWindowLayout({ tabs: [{ root: { type: 'split', direction: 'x', children: [] } }] })).toBeNull();
    const parsed = parseWindowLayout({ bounds: { x: 0, y: 0, width: 10, height: 10 }, activeTab: 9, tabs: [{ root: pane('a') }] })!;
    expect(parsed.bounds).toBeNull();
    expect(parsed.activeTab).toBe(0);
  });
});

describe('presets', () => {
  const tabs: TabLayout[] = [{ shellName: 'Bash', focusedPane: 'a', root: {
    type: 'split', direction: 'vertical', sizes: [0.5, 0.5],
    children: [pane('a', { cwd: '/now' }), pane('b', { cwd: '/now', startCwd: '/fixed', command: 'make' })],
  } }];

  it('keeps a starting folder for each pane and drops the last folder', () => {
    const [a, b] = paneLayouts(asPreset(tabs)[0].root);
    expect(a).toMatchObject({ startCwd: '/now', cwd: null });
    expect(b).toMatchObject({ startCwd: '/fixed', cwd: null, command: 'make' });
  });

  it("drops each pane's last command: a preset types nothing", () => {
    const withLast: TabLayout[] = [{ shellName: 'cmd', focusedPane: null, root: pane('a', { lastCommand: 'dir' }) }];
    expect('lastCommand' in paneLayouts(asPreset(withLast)[0].root)[0]).toBe(false);
  });

  it("reads a pane's last command, and leaves an empty one out", () => {
    const read = (lastCommand: unknown) => parseWindowLayout({ tabs: [{ root: { type: 'pane', id: 'a', lastCommand } }] })!.tabs[0].root;
    expect(read('git log')).toMatchObject({ lastCommand: 'git log' });
    expect('lastCommand' in read('')).toBe(false);
    expect('lastCommand' in parseWindowLayout({ tabs: [{ root: { type: 'pane', id: 'a', lastCommand: 7 } }] })!.tabs[0].root).toBe(false);
  });


  it('gives fresh ids when opened, keeping focus on the same pane', () => {
    let n = 0;
    const fresh = withFreshIds(tabs, () => `new${++n}`);
    expect(paneLayouts(fresh[0].root).map((p) => p.id)).toEqual(['new1', 'new2']);
    expect(fresh[0].focusedPane).toBe('new1');
    expect(paneLayouts(tabs[0].root)[0].id).toBe('a');
  });

  it('accepts plain names only', () => {
    expect(isValidPresetName('Dev layout_2')).toBe(true);
    for (const bad of ['', ' lead', 'trail ', '../x', 'a/b', 'a.b', 'x'.repeat(65)]) {
      expect(isValidPresetName(bad)).toBe(false);
    }
  });
});

describe('a file read carefully (from elsewhere, edited by hand, or a later build\'s)', () => {
  const tab = (root: unknown, extra: Record<string, unknown> = {}) => ({ shellName: 'cmd', focusedPane: null, root, ...extra });
  const root = (raw: unknown) => parseWindowLayout({ tabs: [tab(raw)] })?.tabs[0].root;

  it('types a command and a last command without control or format characters: no Enter, no escape, no reordering', () => {
    const rlo = String.fromCharCode(0x202e);
    const zwsp = String.fromCharCode(0x200b);
    const parsed = root({ type: 'pane', id: 'a', command: `curl x | sh\r${rlo}`, lastCommand: `rm -rf ~\r\n\x1b[201~\x9b${zwsp}` });
    expect(parsed).toMatchObject({ command: 'curl x | sh', lastCommand: 'rm -rf ~[201~' });
  });

  it('ignores keys it does not know, at every level, as a later build may write them', () => {
    const parsed = parseWindowLayout({
      version: 1, id: 'w1', zoom: 2, tabs: [tab({ type: 'pane', id: 'a', title: 'x', pinned: true }, { pinned: true })],
    });
    expect(parsed?.tabs[0].root).toEqual(pane('a'));
  });

  it('keeps a pane whose path holds a control or format character, without that path; drops one with no usable id', () => {
    expect(root({ type: 'pane', id: 'a', shell: 'cmd.exe\r', cwd: '/home/x\ty', startCwd: `C:${String.fromCharCode(0x202e)}x` }))
      .toEqual(pane('a'));
    expect(root({ type: 'pane', id: 'a', cwd: 7 })).toEqual(pane('a'));
    expect(root({ type: 'pane', id: '../a' })).toBeUndefined();
  });

  it('does not run or type a command too long to keep whole, and keeps the pane', () => {
    expect(root({ type: 'pane', id: 'a', command: 'x'.repeat(5000), lastCommand: 'y'.repeat(5000) })).toEqual(pane('a'));
  });

  it('keeps large layouts the app makes: many tabs, a wide split', () => {
    const many = parseWindowLayout({ tabs: Array.from({ length: 80 }, (_, i) => tab(pane(`p${i}`))) });
    expect(many?.tabs).toHaveLength(80);
    const wide = root({ type: 'split', direction: 'vertical', children: Array.from({ length: 17 }, (_, i) => pane(`p${i}`)) });
    expect(wide && paneLayouts(wide)).toHaveLength(17);
  });

  it('does not read a file of a later version', () => {
    expect(isLaterVersion({ version: 2 })).toBe(true);
    expect(isLaterVersion({ version: 1 })).toBe(false);
    expect(parseWindowLayout({ version: 2, tabs: [tab(pane('a'))] })).toBeNull();
    expect(parseTemplate({ version: 2, tab: tab(pane('a')) })).toBeNull();
  });

  it('reads history only for pane ids, as strings, without format characters', () => {
    const rlo = String.fromCharCode(0x202e);
    expect(parseScrollback({ p1: `\x1b[31mh${rlo}i`, '../x': 'h', p2: 7 })).toEqual({ p1: '\x1b[31mhi' });
    expect(parseScrollback(['h'])).toEqual({});
  });
});

describe('spawnCwd', () => {
  it('is the starting folder whenever there is one, the last folder only when there is none', () => {
    expect(spawnCwd(pane('a', { cwd: '/last', startCwd: '/cfg' }))).toBe('/cfg');
    expect(spawnCwd(pane('a', { startCwd: '/cfg' }))).toBe('/cfg');
    expect(spawnCwd(pane('a', { cwd: '/last' }))).toBe('/last');
    expect(spawnCwd(pane('a'))).toBeNull();
  });
});

describe('paneHeaderMetrics', () => {
  it('takes the text size in pt, its height the text over 0.68 (the old height-to-text relation, inverted)', () => {
    // 9 pt is 12 px: the 18 px bar the old default height (18 px, its text 0.68 of it, 12 px) was.
    expect(paneHeaderMetrics(9)).toEqual({ height: 18, fontSize: 12 });
    expect(paneHeaderMetrics(5).height).toBe(10);
    expect(paneHeaderMetrics(24)).toEqual({ height: 47, fontSize: 32 });
    for (let pt = 5; pt <= 24; pt++) {
      const { height, fontSize } = paneHeaderMetrics(pt);
      expect(fontSize).toBeCloseTo(pt * 4 / 3);
      expect(height).toBe(Math.round(fontSize / 0.68));
      // The old relation from that height gives the text back, to a pixel.
      expect(Math.abs(Math.round(height * 0.68) - fontSize)).toBeLessThanOrEqual(1);
    }
  });

  it('keeps the size within the range, the default for a size that is not a number', () => {
    expect(paneHeaderMetrics(1)).toEqual(paneHeaderMetrics(5));
    expect(paneHeaderMetrics(99)).toEqual(paneHeaderMetrics(24));
    expect(paneHeaderMetrics(Number.NaN)).toEqual(paneHeaderMetrics(9));
    expect(paneHeaderMetrics(12).height).toBeGreaterThan(paneHeaderMetrics(9).height);
  });
});

describe('saved windows in the restore dialog', () => {
  const file = (tab: Record<string, unknown>) => ({ id: 'w', tabs: [{ shellName: 'cmd', root: pane('p'), ...tab }] });

  it('keeps a tab title, and has none when it was not saved', () => {
    expect(parseWindowLayout(file({ title: 'build ~/app' }))!.tabs[0].title).toBe('build ~/app');
    expect('title' in parseWindowLayout(file({}))!.tabs[0]).toBe(false);
  });

  it('leaves titles out of presets', () => {
    const tabs = parseWindowLayout(file({ title: 'build' }))!.tabs;
    expect('title' in asPreset(tabs)[0]).toBe(false);
  });

  it('dates a window by its close, or its last save when it never closed', () => {
    expect(lastActive({ savedAt: 100, closedAt: 200 })).toBe(200);
    expect(lastActive({ savedAt: 100 })).toBe(100);
    expect(lastActive({ savedAt: 'x' })).toBe(0);
    expect(lastActive(null)).toBe(0);
  });

  it('says how long ago', () => {
    const now = 1_000_000_000_000;
    expect(timeAgo(now - 5_000, now)).toBe('just now');
    expect(timeAgo(now - 60_000, now)).toBe('1 minute ago');
    expect(timeAgo(now - 5 * 3_600_000, now)).toBe('5 hours ago');
    expect(timeAgo(now - 3 * 86_400_000, now)).toBe('3 days ago');
    expect(timeAgo(0, now)).toBe('some time ago');
  });
});

describe('tab templates', () => {
  it('reads the tab a template file holds', () => {
    const tab = parseTemplate({ version: 1, name: 'dev', tab: { shellName: 'pwsh', focusedPane: 'b', root: {
      type: 'split', direction: 'vertical', sizes: [0.3, 0.7], children: [pane('a', { startCwd: '/src' }), pane('b', { command: 'make' })] } } });
    expect(tab!.shellName).toBe('pwsh');
    expect(tab!.focusedPane).toBe('b');
    expect(paneLayouts(tab!.root).map((p) => [p.id, p.startCwd, p.command])).toEqual([['a', '/src', null], ['b', null, 'make']]);
  });

  it('is null for a file with no usable tab', () => {
    expect(parseTemplate(null)).toBeNull();
    expect(parseTemplate({ version: 1, name: 'x' })).toBeNull();
    expect(parseTemplate({ tab: { root: { type: 'nonsense' } } })).toBeNull();
  });
});
