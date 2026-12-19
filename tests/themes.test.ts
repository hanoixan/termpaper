import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
vi.mock('../src/invoke', () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, string>) => {
    if (cmd === 'list_config') return [...files.keys()].filter((p) => p.startsWith(`${args.dir}/`)).map((p) => p.slice(args.dir!.length + 1, -5)).sort();
    if (cmd === 'read_config') return files.get(args.path!) ?? null;
    if (cmd === 'write_config') { files.set(args.path!, args.data!); return null; }
    if (cmd === 'delete_config') { files.delete(args.path!); return null; }
    return null;
  }),
}));

import { freezeExperimental, resetExperimentalForTests } from '../src/experimental';
import { parseSettings } from '../src/settings';
import { lookOf, parseTheme, themeFileName, withTheme, LOOK_KEYS } from '../src/themes/theme';
import { deleteTheme, newPaneTheme, paneLook, refreshThemes, saveLookAsTheme, setWindowTheme, themeNames, trackPane } from '../src/themes/pane-themes';
import { parseWindowLayout } from '../src/layout';
import { log } from '../src/log';

describe('a theme', () => {
  it('is the look of the settings, and reads back the same', () => {
    const s = parseSettings(JSON.stringify({ fontFamily: 'Iosevka', fontSize: 15, windowOpacity: 80, defaultShell: 'bash', tabWidth: 200 }));
    const look = lookOf(s);
    expect(look.fontFamily).toBe('Iosevka');
    expect(look.windowOpacity).toBe(80);
    expect('defaultShell' in look).toBe(false);
    expect(Object.keys(look).every((k) => (LOOK_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(parseTheme(JSON.stringify(look))).toEqual(look);
  });

  it('reads only look keys, each checked as settings.json checks it', () => {
    expect(parseTheme('{ "fontSize": 13, "fontFamily": 7, "defaultShell": "x" }')).toEqual({ fontSize: 13 });
    expect(parseTheme('not json')).toBeNull();
    expect(parseTheme('[1]')).toBeNull();
  });

  it('applies all of itself, or only its pane part', () => {
    const base = parseSettings('{}');
    const theme = { fontSize: 20, windowOpacity: 50 };
    expect(withTheme(base, theme).windowOpacity).toBe(50);
    const pane = withTheme(base, theme, true);
    expect(pane.fontSize).toBe(20);
    expect(pane.windowOpacity).toBe(base.windowOpacity);
  });

  it('is named as a config path takes it', () => {
    expect(themeFileName('  My/Theme!  ')).toBe('My-Theme-');
    expect(themeFileName('..hidden')).toBe('hidden');
    expect(themeFileName('   ')).toBeNull();
  });
});

describe('themes in a window', () => {
  beforeEach(() => {
    files.clear();
    resetExperimentalForTests();
    freezeExperimental({ themes: true });
  });

  it('saves the look, lists it, draws a pane with it, and deletes it', async () => {
    await saveLookAsTheme('Big', parseSettings('{ "fontSize": 22 }'));
    expect(files.has('themes/Big.json')).toBe(true);
    expect(themeNames()).toEqual(['Big']);
    const pane = { theme: 'Big' };
    expect(paneLook(pane, parseSettings('{}'))?.fontSize).toBe(22);
    expect(paneLook({ theme: null }, parseSettings('{}'))).toBeNull();
    await deleteTheme('Big');
    expect(themeNames()).toEqual([]);
    expect(paneLook(pane, parseSettings('{}'))).toBeNull();
  });

  it('leaves out a theme file it cannot read', async () => {
    files.set('themes/bad.json', '{ nope');
    files.set('themes/good.json', '{ "fontSize": 9 }');
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    await refreshThemes();
    expect(themeNames()).toEqual(['good']);
    expect(warn).toHaveBeenCalledWith('themes', 'Theme bad could not be read: left out');
  });

  it('sets the window theme on its panes and the panes made after', () => {
    const a = { theme: null as string | null };
    const tracked = trackPane(a);
    setWindowTheme('Big');
    expect(a.theme).toBe('Big');
    expect(newPaneTheme(undefined)).toBe('Big');
    expect(newPaneTheme('Own')).toBe('Own');
    tracked.dispose();
    setWindowTheme(null);
    expect(a.theme).toBe('Big');
  });

  it('is saved with a pane in a session or window set, and a bad name is not read', () => {
    const layout = (theme: unknown) => parseWindowLayout({ version: 1, id: 'w', tabs: [{ root: { type: 'pane', id: 'p', theme } }] });
    expect((layout('Big')!.tabs[0]!.root as { theme?: string }).theme).toBe('Big');
    expect((layout('../x')!.tabs[0]!.root as { theme?: string }).theme).toBeUndefined();
  });
});
