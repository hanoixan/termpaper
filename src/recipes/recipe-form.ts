/**
 * A recipe's form in its pane (experimental flag `recipes`): its title and description, a field for each
 * parameter (its default filled in), the steps as they will be typed, and Run, Type and Cancel. Run types
 * each step and waits for it (runner.ts); Type puts the first step at the prompt without Enter, as Previous
 * Commands does. Also the form Save as Recipe asks with: a title and the command, editable, where `{{name}}`
 * makes a parameter. Escape, Cancel or a choice closes it.
 */
import { fillStep, paramsOf, type Recipe, type RecipeStep } from './recipe';

interface RecipeFormActions {
  /** Whether Run is offered (the shell marks its prompts and is at one). */
  canRun: boolean;
  run(values: Record<string, string>): void;
  type(values: Record<string, string>): void;
  closed(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Shows the form for `recipe` over `container` (the pane); its steps `steps` (those for the pane's shell). */
export function showRecipeForm(container: HTMLElement, recipe: Recipe, steps: readonly RecipeStep[], actions: RecipeFormActions): HTMLElement {
  container.querySelector('.recipe-form')?.remove();
  const form = el('form', 'recipe-form');
  form.dataset.recipe = recipe.name;
  form.append(el('div', 'recipe-form-title', recipe.title));
  if (recipe.description) form.append(el('div', 'recipe-form-description', recipe.description));
  const inputs = new Map<string, HTMLInputElement>();
  // The parameters of the steps shown: another shell's steps ask nothing here.
  for (const param of paramsOf(steps)) {
    const row = el('label', 'recipe-form-param');
    row.append(el('span', 'recipe-form-param-name', param.name));
    const input = el('input', 'recipe-form-input');
    input.type = 'text';
    input.name = param.name;
    input.value = param.default;
    input.spellcheck = false;
    row.append(input);
    inputs.set(param.name, input);
    form.append(row);
  }
  const preview = el('pre', 'recipe-form-steps');
  const values = () => Object.fromEntries([...inputs].map(([k, i]) => [k, i.value]));
  const refresh = () => {
    preview.textContent = steps.length ? steps.map((s) => fillStep(s.text, values())).join('\n') : 'No steps for this shell.';
  };
  refresh();
  form.addEventListener('input', refresh);
  form.append(preview);

  const buttons = el('div', 'recipe-form-buttons');
  const close = () => { form.remove(); actions.closed(); };
  const button = (label: string, cls: string, act: () => void, enabled = true) => {
    const b = el('button', `recipe-form-button ${cls}`, label);
    b.type = 'button';
    b.disabled = !enabled;
    b.addEventListener('click', (e) => { e.preventDefault(); act(); });
    buttons.append(b);
    return b;
  };
  button('Run', 'recipe-form-run', () => { const v = values(); form.remove(); actions.run(v); }, actions.canRun && steps.length > 0);
  button('Type', 'recipe-form-type', () => { const v = values(); form.remove(); actions.type(v); }, steps.length > 0);
  button('Cancel', 'recipe-form-cancel', close);
  form.append(buttons);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = values();
    form.remove();
    if (actions.canRun && steps.length) actions.run(v); else if (steps.length) actions.type(v); else actions.closed();
  });
  form.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  container.append(form);
  (form.querySelector('input') ?? form.querySelector<HTMLButtonElement>('button:not([disabled])'))?.focus();
  return form;
}

/** Shows Save as Recipe's form: a title and the command; `save` gets them, `closed` is told either way. */
export function showSaveRecipeForm(container: HTMLElement, command: string, save: (title: string, command: string) => void, closed: () => void): HTMLElement {
  container.querySelector('.recipe-form')?.remove();
  const form = el('form', 'recipe-form recipe-save-form');
  form.append(el('div', 'recipe-form-title', 'Save as Recipe'));
  const title = el('input', 'recipe-form-input recipe-save-title');
  title.type = 'text';
  title.placeholder = 'Title';
  title.value = command.split(/\s+/).slice(0, 4).join(' ');
  const text = el('textarea', 'recipe-form-input recipe-save-command');
  text.value = command;
  text.rows = 3;
  text.spellcheck = false;
  form.append(title, el('div', 'recipe-form-description', 'Write {{name}} or {{name:default}} where a value should be asked each time.'), text);
  const buttons = el('div', 'recipe-form-buttons');
  const close = () => { form.remove(); closed(); };
  const ok = el('button', 'recipe-form-button recipe-form-save', 'Save');
  ok.type = 'submit';
  const cancel = el('button', 'recipe-form-button recipe-form-cancel', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', (e) => { e.preventDefault(); close(); });
  buttons.append(ok, cancel);
  form.append(buttons);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!title.value.trim() || !text.value.trim()) return;
    form.remove();
    save(title.value.trim(), text.value.trim());
    closed();
  });
  form.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  container.append(form);
  title.focus();
  title.select();
  return form;
}
