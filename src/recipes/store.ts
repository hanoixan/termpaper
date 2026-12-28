/**
 * The user's recipes (experimental flag `recipes`): `recipes/<name>.md` in Termpaper's data folder, listed
 * by the Rust side (`list_recipes`, refused while the flag is off) and read and written as config files.
 * The first listing writes the starting library (library.ts) for this platform, each recipe once: which
 * were written is kept in `recipes.json`, so one the user deletes is not written again, and a recipe of the
 * user's with the same name is never overwritten.
 */
import { invoke } from '../invoke';
import { keyPlatform } from '../keys/clipboard-keys';
import { log, errorKind } from '../log';
import { libraryFor } from './library';
import { parseRecipe, recipeFileName, MAX_RECIPE_CHARS, type Recipe } from './recipe';

/** What the store reads and writes through (the app's config commands; the tests' own). */
export interface RecipeFiles {
  list(): Promise<string[]>;
  read(path: string): Promise<string | null>;
  write(path: string, data: string): Promise<void>;
}

const appFiles: RecipeFiles = {
  list: () => invoke<string[]>('list_recipes'),
  read: (path) => invoke<string | null>('read_config', { path }),
  write: (path, data) => invoke<void>('write_config', { path, data }),
};

/** The file that says which starting recipes were written. */
const INSTALLED = 'recipes.json';

const pathOf = (name: string) => `recipes/${name}.md`;

/** Writes the starting recipes not written before and not the user's; the names it wrote. @internal Exported for its tests. */
export async function installLibrary(files: RecipeFiles, library: Readonly<Record<string, string>>): Promise<string[]> {
  let installed: string[] = [];
  try {
    const raw = await files.read(INSTALLED);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    const list = (parsed as { installed?: unknown } | null)?.installed;
    if (Array.isArray(list)) installed = list.filter((n): n is string => typeof n === 'string');
  } catch {
    installed = [];
  }
  const existing = new Set(await files.list());
  const wrote: string[] = [];
  for (const [name, text] of Object.entries(library)) {
    if (installed.includes(name) || existing.has(name)) continue;
    await files.write(pathOf(name), text);
    wrote.push(name);
  }
  const all = [...new Set([...installed, ...Object.keys(library).filter((n) => existing.has(n) || wrote.includes(n))])].sort();
  if (wrote.length || all.length !== installed.length) await files.write(INSTALLED, JSON.stringify({ installed: all }, null, 2));
  return wrote;
}

/** @internal Exported for its tests: the app uses `recipeStore`. */
export class RecipeStore {
  private installing: Promise<unknown> | null = null;

  constructor(private readonly files: RecipeFiles = appFiles, private readonly library = libraryFor(keyPlatform())) {}

  /** The recipes' names, sorted (the starting library written first, once a run). */
  async names(): Promise<string[]> {
    this.installing ??= installLibrary(this.files, this.library).catch((e) => log.warn('recipes', 'Could not write the starting recipes:', errorKind(e)));
    await this.installing;
    return this.files.list();
  }

  /** The recipe `name`, or null if it cannot be read. */
  async read(name: string): Promise<Recipe | null> {
    try {
      const text = await this.files.read(pathOf(name));
      return text === null ? null : parseRecipe(name, text.slice(0, MAX_RECIPE_CHARS));
    } catch (e) {
      log.warn('recipes', 'Could not read a recipe:', errorKind(e));
      return null;
    }
  }

  /** Saves `text` as the recipe titled `title`; its file's name, or null if the title leaves none. */
  async save(title: string, text: string): Promise<string | null> {
    const name = recipeFileName(title);
    if (!name) return null;
    await this.files.write(pathOf(name), text);
    return name;
  }
}

let shared: RecipeStore | null = null;

/** The window's recipe store. */
export function recipeStore(): RecipeStore {
  return (shared ??= new RecipeStore());
}
