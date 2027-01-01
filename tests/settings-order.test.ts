import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { openPaneConfig, PANEL_PX } from '../src/pane-config';
import { parseSettings } from '../src/settings';
import type { Updates } from '../src/updates';

/**
 * The owner's order (settings-order.md): each section's name,
 * as the table of contents and its heading have it, and its settings in order, each as its key and label.
 */
const GLOBAL: [string, [string, string][]][] = [
  ['This Window', [['maximizeFocusedPane', 'Maximize Focused Pane (This Window)']]],
  ['Global', []],
  ['Content', [['allowPageContent', 'Allow Page Content'], ['frozenContentCapture', 'Frozen Content Capture']]],
  ['Keyboard', [['keyBindingLists', 'Key bindings']]],
  ['Clipboard', [
    ['warnMultiLinePaste', 'Warn before a multi-line paste'],
    ['shiftRightClickToProgram', 'Shift+right-click goes to the program'], ['programsSetClipboard', 'Programs may set the clipboard'],
  ]],
  ['Cursor', [['focusedCursor', 'Focused Cursor'], ['unfocusedCursor', 'Unfocused Cursor']]],
  ['Font', [['fontFamily', 'Font'], ['fontSize', 'Font size'], ['terminalPadding', 'Terminal padding']]],
  ['Colors', [
    ['defaultTextColor', 'Default text color'], ['backgroundColor', 'Background color'], ['overrideTemperature', 'Temperature'],
    ['overrideSaturation', 'Saturation'], ['overrideBrightnessLevel', 'Brightness'], ['overrideContrast', 'Contrast'],
  ]],
  ['Background', [
    ['backgroundType', 'Background type'], ['backgroundImagePath', 'Background image'], ['backgroundPageUrl', 'Background webpage'],
    ['backgroundImageOpacity', 'Background opacity'], ['backgroundPageOptions', 'Page settings'], ['backgroundScreenSpace', 'Screen space'],
    ['backgroundSoftwareGl', 'Animate without a GPU'], ['backgroundSound', 'Backgrounds may react to sound'], ['backgroundPageNetwork', 'Background has network access'],
  ]],
  ['Panes', [
    ['paneBarTextSizePt', 'Pane bar text size'], ['paneHeaderHoverOnly', 'Show pane bar only on hover'],
    ['equalizePanes', 'Equal pane sizes on split/close'], ['miniSplitRows', 'Mini split rows'], ['hideScrollbar', 'Hide scroll bar'],
    ['scrollbarWidth', 'Scroll bar width'], ['scrollbackLines', 'Scrollback'], ['rememberCommands', 'Remember previous commands'],
    ['paneShowsTimeModified', 'Show Time Last Modified'],
  ]],
  ['Tabs', [
    ['tabTitleSizePt', 'Tab title size'], ['tabWidth', 'Tab width'],
    ['tabMargin', 'Tab margin'], ['tabPadding', 'Tab padding'], ['tabCornerRadius', 'Tab corner round'],
    ['viewTabOnHover', 'View tab on hover'], ['showTabActivity', 'Show tab activity'], ['focusOutlineStyle', 'Focus outline style'],
    ['focusOutlineColor', 'Focus outline color'], ['focusOutlineCustomColor', 'Focus outline custom color'], ['spawnBehavior', 'Spawn behavior'],
    ['maximizeFocusedPaneByDefault', 'Maximize Focused Pane by Default'], ['minUnfocusedPaneSize', 'Minimum Unfocused Pane Size'],
  ]],
  ['Window', [
    ['theme', 'Theme'], ['windowOpacity', 'Window opacity'], ['windowFrame', 'Window frame'], ['windowMica', 'Mica backdrop'],
    ['windowChromeColor', 'Window chrome color'], ['hideBarWhenMaximized', 'Hide menu bar when maximized'],
  ]],
  ['Startup', [['defaultShell', 'Default shell'], ['shellsFile', 'Shells file'], ['defaultTerminal', 'Default terminal'], ['showLaunchWindow', 'Show launch window at start'], ['windowAudioStartsMuted', 'Mute at window start']]],
  ['Advanced', [['detailedLog', 'Detailed log (for bug reports)']]],
  ['Updates', [['checkForUpdates', 'Check for updates at start'], ['includeRcs', 'Include RCs']]],
  ['Experimental', [
    ['experimental.commandBlocks', 'Command blocks (Experimental)'], ['experimental.recipes', 'Recipes (Experimental)'], ['experimental.hints', 'Hints (Experimental)'],
    ['experimental.sshHosts', 'SSH hosts (Experimental)'], ['experimental.themes', 'Themes (Experimental)'],
  ]],
  ['About', []],
];

const PANE: [string, [string, string][]][] = [
  ['Shell', [['shell', 'Shell'], ['startCwd', 'Starting folder'], ['initialCommand', 'Initial command']]],
  ['Background', [
    ['background.type', 'Background type'], ['background.imagePath', 'Background image'], ['background.pageUrl', 'Background webpage'],
    ['background.pageOptions', 'Page settings'], ['background.pageNetwork', 'Background has network access'],
    ['background.opacity', 'Background opacity'], ['background.screenSpace', 'Screen space'],
  ]],
];

/** An Updates that shows its section. */
function updates(): Updates {
  return {
    onChange: (fn: (view: { shown: boolean; text: string; button: null; busy: boolean }) => void) => fn({ shown: true, text: 'Up to date', button: null, busy: false }),
    loadStatus: async () => {},
    check: async () => {},
    install: async () => {},
    restart: async () => {},
  } as unknown as Updates;
}

/** A row's label, as the panel shows it. */
function labelOf(row: HTMLElement): string {
  const pageOptions = row.querySelector(':scope > .settings-page-options-heading');
  if (pageOptions) return pageOptions.textContent ?? '';
  if (row.dataset.searchLabel !== undefined) return row.dataset.searchLabel;
  return row.querySelector(':scope > span, :scope > .pane-config-head > span')?.textContent ?? '';
}

/** What a panel shows, by section: its name in the table of contents, its heading, and its settings' keys and labels. */
function sectionsOf(root: HTMLElement, groupSel: string, headingSel: string, tocSel: string) {
  const toc = [...root.querySelectorAll<HTMLElement>(`${tocSel} .settings-toc-item`)].map((b) => b.textContent);
  const groups = [...root.querySelectorAll<HTMLElement>(groupSel)].map((g) => [
    g.querySelector(headingSel)!.textContent!,
    [...g.querySelectorAll<HTMLElement>('[data-key]')].map((row) => [row.dataset.key!, labelOf(row)]),
  ]);
  return { toc, groups };
}

const made: SettingsPanel[] = [];
afterEach(() => {
  for (const p of made.splice(0)) p.close();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("Settings' order (settings-order.md)", () => {
  it('shows every section and setting in the owner\'s order, each once, named as the file names them', () => {
    const panel = new SettingsPanel(vi.fn(), { windowOpacity: true, mica: true, updates: updates() });
    made.push(panel);
    panel.loadValues(parseSettings('{}'));
    const { toc, groups } = sectionsOf(panel.element, '.settings-group', '.settings-group-heading', '.settings-toc');
    expect(toc).toEqual(GLOBAL.map(([name]) => name));
    expect(groups).toEqual(GLOBAL);
    // Each name two words at most; Appearance is now Window, after Tabs.
    for (const name of toc) expect(name!.split(' ').length).toBeLessThanOrEqual(2);
    expect(toc).not.toContain('Appearance');
    expect(toc.indexOf('Window')).toBe(toc.indexOf('Tabs') + 1);
    // Every setting once.
    const keys = groups.flatMap(([, rows]) => (rows as string[][]).map(([key]) => key));
    expect(new Set(keys).size).toBe(keys.length);
    // Temperature..Contrast under Color override, in Colors.
    const override = panel.element.querySelector<HTMLElement>('.settings-group[data-section="colors"] .settings-expander')!;
    expect(override.textContent).toBe('Color override');
    expect([...override.nextElementSibling!.querySelectorAll<HTMLElement>('[data-key]')].map((r) => r.dataset.key))
      .toEqual(['overrideTemperature', 'overrideSaturation', 'overrideBrightnessLevel', 'overrideContrast']);
  });

  it('puts Themes between Window and Startup while its experimental flag is on', async () => {
    const { freezeExperimental, resetExperimentalForTests } = await import('../src/experimental');
    resetExperimentalForTests();
    freezeExperimental({ themes: true });
    try {
      const panel = new SettingsPanel(vi.fn(), { windowOpacity: true, mica: true, updates: updates() });
      made.push(panel);
      panel.loadValues(parseSettings('{}'));
      const { toc, groups } = sectionsOf(panel.element, '.settings-group', '.settings-group-heading', '.settings-toc');
      expect(toc.indexOf('Themes')).toBe(toc.indexOf('Window') + 1);
      expect(toc.indexOf('Startup')).toBe(toc.indexOf('Themes') + 1);
      expect(groups.find(([name]) => name === 'Themes')).toEqual(['Themes', [['themeSave', 'Save look as theme'], ['themeList', 'Themes']]]);
    } finally {
      resetExperimentalForTests();
    }
  });

  it('has Tab margin (1 to 8 px) and Tab corner round (0 to 16 px) in Tabs, after Tab width, changed live', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed, { windowOpacity: true, mica: true, updates: updates() });
    made.push(panel);
    panel.loadValues(parseSettings('{}'));
    const tabs = panel.element.querySelector<HTMLElement>('.settings-group[data-section="tabs"]')!;
    const slider = (key: string) => tabs.querySelector<HTMLInputElement>(`input[type="range"][data-setting="${key}"]`)!;
    const valueOf = (key: string) => slider(key).closest('.settings-block')!.querySelector('.settings-value')!.textContent;
    expect([slider('tabMargin').min, slider('tabMargin').max, slider('tabMargin').value]).toEqual(['1', '8', '4']);
    expect([slider('tabCornerRadius').min, slider('tabCornerRadius').max, slider('tabCornerRadius').value]).toEqual(['0', '16', '6']);
    expect([valueOf('tabMargin'), valueOf('tabCornerRadius')]).toEqual(['4px', '6px']);
    slider('tabMargin').value = '7';
    slider('tabMargin').dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('tabMargin', 7);
    expect(valueOf('tabMargin')).toBe('7px');
    slider('tabCornerRadius').value = '0';
    slider('tabCornerRadius').dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('tabCornerRadius', 0);
  });

  it('leaves out what a system has not, and the Webpage or Image rows by Background type', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const panel = new SettingsPanel(vi.fn(), { windowOpacity: false });
    made.push(panel);
    panel.loadValues(parseSettings('{}'));
    const keys = [...panel.element.querySelectorAll<HTMLElement>('[data-key]')].map((r) => r.dataset.key);
    for (const gone of ['ctrlVPastes', 'windowOpacity', 'windowMica', 'checkForUpdates', 'includeRcs']) expect(keys).not.toContain(gone);
    expect(panel.element.querySelector('.settings-toc-item[data-section="updates"]')).toBeNull();
    const row = (key: string) => panel.element.querySelector<HTMLElement>(`[data-key="${key}"]`)!;
    // An image by default: the page's rows hidden.
    for (const key of ['backgroundPageUrl', 'backgroundPageOptions', 'backgroundSound', 'backgroundPageNetwork']) expect(row(key).hidden).toBe(true);
    expect(row('backgroundImagePath').hidden).toBe(false);
    panel.loadValues({ ...parseSettings('{}'), backgroundType: 'webpage' });
    for (const key of ['backgroundPageUrl', 'backgroundPageOptions', 'backgroundSound', 'backgroundPageNetwork']) expect(row(key).hidden).toBe(false);
    expect(row('backgroundImagePath').hidden).toBe(true);
    expect(row('backgroundImageOpacity').hidden).toBe(false);
    expect(row('backgroundScreenSpace').hidden).toBe(false);
  });
});

describe("Pane Settings' order (settings-order.md)", () => {
  it('shows Shell, then Background, each setting in the owner\'s order', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    await openPaneConfig(
      { container, terminal: { focus: vi.fn() }, shellPath: null, startCwd: null, initialCommand: null } as never,
      { background: () => null, setBackground: vi.fn(), restart: vi.fn() as never },
    );
    const panel = container.querySelector<HTMLElement>('.pane-config')!;
    const { toc, groups } = sectionsOf(panel, '.pane-config-group', '.pane-config-section', '.pane-config-toc');
    expect(toc).toEqual(PANE.map(([name]) => name));
    expect(groups).toEqual(PANE);
    expect(PANEL_PX).toBe(370);
  });
});
