/**
 * Recipes in a pane (experimental flag `recipes`): the pane menu's Recipes list (the recipes as last read,
 * read again each time the menu opens), only those with steps for the pane's program; a chosen recipe's
 * form over the pane, and its run or typing; and Save as Recipe from a command block's command.
 */
import { invoke } from '../invoke';
import { log, errorKind, warnWith } from '../log';
import { getSettings } from '../settings';
import { defaultShellOf, listShells } from '../shell-picker';
import { typeCommand } from '../split-view-keys';
import type { ViewLeaf } from '../split-view-types';
import { DEFAULT_RECIPE_SHELLS, fillStep, programOf, recipeText, shellNameFor, stepsFor, type Recipe, type RecipeShells, type RecipeStep } from './recipe';
import { showRecipeForm, showSaveRecipeForm } from './recipe-form';
import { linesOf, type RunResult } from './runner';
import { recipeStore } from './store';

let recipes: Recipe[] = [];
let shells: RecipeShells = DEFAULT_RECIPE_SHELLS;
/** The default shell's program, for a pane started without one named. */
let defaultProgram = '';

/** The program `leaf` runs, as recipes name it. */
function programOfLeaf(leaf: Pick<ViewLeaf, 'shellPath'>): string {
  return programOf(leaf.shellPath ?? defaultProgram);
}

/**
 * The names of the recipes, as last read, with steps for `leaf`'s program: a recipe with none for it is
 * not listed there (the menu is built at once; `refreshRecipeNames` reads them again).
 */
export function recipeNames(leaf: Pick<ViewLeaf, 'shellPath'>): string[] {
  const program = programOfLeaf(leaf);
  return recipes.filter((r) => stepsFor(r, program, shells).length > 0).map((r) => r.name);
}

/** The steps of `recipe` for `leaf`'s program. */
export function recipeStepsFor(leaf: Pick<ViewLeaf, 'shellPath'>, recipe: Recipe): RecipeStep[] {
  return stepsFor(recipe, programOfLeaf(leaf), shells);
}

/** Reads the recipes, the recipe shells (the shells files') and the default shell again, for the next menu. */
export async function refreshRecipeNames(): Promise<void> {
  try {
    const store = recipeStore();
    const names = await store.names();
    const read = await Promise.all(names.map((n) => store.read(n)));
    recipes = read.filter((r): r is Recipe => r !== null);
  } catch (e) {
    log.warn('recipes', 'Could not list the recipes:', errorKind(e));
  }
  shells = await invoke<RecipeShells>('recipe_shells').catch((e: unknown) => {
    log.warn('recipes', 'Could not read the recipe shells:', errorKind(e));
    return shells;
  });
  defaultProgram = defaultShellOf(await listShells(), getSettings().defaultShell)?.command ?? defaultProgram;
}

/** What a run's end says in the pane's strip. @internal Exported for its tests. */
export function runNotice(title: string, result: RunResult): string | null {
  if (result.kind === 'failed') return `${title}: stopped, "${result.line}" failed with ${result.exit}.`;
  if (result.kind === 'stopped' && result.ran === 0) return `${title}: not run; the shell is not at its prompt.`;
  return null;
}

function refocus(leaf: ViewLeaf): void {
  leaf.terminal.focus();
}

/** Shows recipe `name`'s form over `leaf`. */
export async function openRecipe(leaf: ViewLeaf, name: string): Promise<void> {
  const runner = leaf.recipes;
  if (!runner) return;
  const recipe = await recipeStore().read(name);
  if (!recipe) {
    leaf.input.notice(`The recipe ${name} could not be read.`);
    return;
  }
  const steps = recipeStepsFor(leaf, recipe);
  showRecipeForm(leaf.container, recipe, steps, {
    canRun: runner.canRun,
    run: (values) => {
      refocus(leaf);
      runner.run(linesOf(steps.map((s) => fillStep(s.text, values)))).then((result) => {
        const notice = runNotice(recipe.title, result);
        if (notice) leaf.input.notice(notice);
      }, warnWith('recipes', 'A recipe run failed:'));
    },
    type: (values) => {
      const first = linesOf(steps.map((s) => fillStep(s.text, values)))[0];
      if (first) typeCommand(leaf, first);
    },
    closed: () => refocus(leaf),
  });
}

/** Save as Recipe for `command` (a command block's), for `leaf`'s shell (the recipe shell that names its program). */
export function saveAsRecipe(leaf: ViewLeaf, command: string): void {
  const shell = shellNameFor(programOfLeaf(leaf), shells);
  showSaveRecipeForm(leaf.container, command, (title, text) => {
    recipeStore().save(title, recipeText(title, shell, text)).then((name) => {
      leaf.input.notice(name ? `Saved as the recipe ${name}.` : 'That title cannot name a recipe file.');
      return refreshRecipeNames();
    }, warnWith('recipes', 'Could not save a recipe:'));
  }, () => refocus(leaf));
}
