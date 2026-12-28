/**
 * The themes in a window (experimental flag `themes`): the names in `themes/`, each read once and kept;
 * a pane's own theme (saved with it in sessions and window sets) and the window's, which new panes take.
 */
import { isExperimentalEnabled } from '../experimental';
import { invoke } from '../invoke';
import { log, errorKind } from '../log';
import { getSettings, reapplySettings, type Settings } from '../settings';
import { lookOf, parseTheme, themeFileName, withTheme, type Theme } from './theme';

const DIR = 'themes';
const loaded = new Map<string, Theme>();
let names: string[] = [];
/** The window's theme: new panes take it (Theme for This Window). */
let windowTheme: string | null = null;

const pathOf = (name: string) => `${DIR}/${name}.json`;

/** The themes' names, as last listed. */
export function themeNames(): readonly string[] {
  return names;
}

/** Lists and reads the themes again; the panes drawn again with what changed. */
export async function refreshThemes(): Promise<void> {
  if (!isExperimentalEnabled('themes')) return;
  const listed = await invoke<string[]>('list_config', { dir: DIR }).catch((e): string[] => {
    log.warn('themes', 'Could not list the themes:', errorKind(e));
    return [];
  });
  loaded.clear();
  for (const name of listed) {
    const text = await invoke<string | null>('read_config', { path: pathOf(name) }).catch(() => null);
    const theme = text === null ? null : parseTheme(text);
    if (theme) loaded.set(name, theme);
    else log.warn('themes', `Theme ${name} could not be read: left out`);
  }
  names = [...loaded.keys()];
  reapplySettings();
}

/** Saves the window's look as theme `name`; the name it was saved as. */
export async function saveLookAsTheme(name: string, settings: Settings = getSettings()): Promise<string> {
  const file = themeFileName(name);
  if (!file) throw new Error('a theme needs a name');
  await invoke('write_config', { path: pathOf(file), data: `${JSON.stringify(lookOf(settings), null, 2)}\n` });
  await refreshThemes();
  return file;
}

export async function deleteTheme(name: string): Promise<void> {
  await invoke('delete_config', { path: pathOf(name) });
  await refreshThemes();
}

export function themeNamed(name: string): Theme | undefined {
  return loaded.get(name);
}

/** What a pane with a theme of its own needs. */
interface ThemedPane {
  theme?: string | null;
}

/** The settings `pane` draws with: the window's with its theme's pane part over them; null with no theme. */
export function paneLook(pane: ThemedPane, settings: Settings): Settings | null {
  if (!pane.theme) return null;
  const theme = loaded.get(pane.theme);
  return theme ? withTheme(settings, theme, true) : null;
}

/** Sets a pane's theme (null: the window's settings) and draws it again. */
export function setPaneTheme(pane: ThemedPane, name: string | null): void {
  pane.theme = name;
  reapplySettings();
}

/** The window's panes, for Theme for This Window. */
const panes = new Set<ThemedPane>();

/** Keeps `pane` among the window's until the returned object is disposed. */
export function trackPane(pane: ThemedPane): { dispose(): void } {
  panes.add(pane);
  return { dispose: () => { panes.delete(pane); } };
}

/** Sets the window's theme on each of its panes and for the panes made after. */
export function setWindowTheme(name: string | null): void {
  windowTheme = name;
  for (const pane of panes) pane.theme = name;
  reapplySettings();
}

/** The window's theme, as Theme for This Window shows it. */
export function currentWindowTheme(): string | null {
  return windowTheme;
}

/** The theme a new pane starts with: its own saved one, else the window's. */
export function newPaneTheme(saved: string | null | undefined): string | null {
  return saved ?? windowTheme;
}
