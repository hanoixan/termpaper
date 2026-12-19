/**
 * Recipes in a pane (experimental flag `recipes`): the pane menu's Recipes list (the names as last listed,
 * listed again each time the menu opens), a chosen recipe's form over the pane, and its run or typing; and
 * Save as Recipe from a command block's command.
 */
import { log, errorKind, warnWith } from '../log';
import { typeCommand } from '../split-view-keys';
import type { ViewLeaf } from '../split-view-types';
import { fillStep, recipeText, stepShellOf, stepsFor } from './recipe';
import { showRecipeForm, showSaveRecipeForm } from './recipe-form';
import { linesOf, type RunResult } from './runner';
import { recipeStore } from './store';

let names: string[] = [];

/** The recipes' names as last listed (the menu is built at once; `refreshRecipeNames` lists them again). */
export function recipeNames(): readonly string[] {
  return names;
}

/** Lists the recipes again, for the next menu. */
export function refreshRecipeNames(): Promise<void> {
  return recipeStore().names().then((n) => { names = n; }, (e) => { log.warn('recipes', 'Could not list the recipes:', errorKind(e)); });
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
  const steps = stepsFor(recipe, stepShellOf(leaf.shellPath));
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

/** Save as Recipe for `command` (a command block's), in `leaf`'s shell. */
export function saveAsRecipe(leaf: ViewLeaf, command: string): void {
  const shell = stepShellOf(leaf.shellPath) ?? 'sh';
  showSaveRecipeForm(leaf.container, command, (title, text) => {
    recipeStore().save(title, recipeText(title, shell, text)).then((name) => {
      leaf.input.notice(name ? `Saved as the recipe ${name}.` : 'That title cannot name a recipe file.');
      return refreshRecipeNames();
    }, warnWith('recipes', 'Could not save a recipe:'));
  }, () => refocus(leaf));
}
