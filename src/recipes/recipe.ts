/**
 * Recipes (experimental flag `recipes`): saved commands and workflows as markdown files, `recipes/<name>.md`
 * in Termpaper's data folder. Its fenced code blocks are its steps, in order, each for the shells its
 * fence names: a comma-separated list (```pwsh,cmd), each name a recipe shell (`recipeShells` in the shells
 * files: `sh`, `pwsh` and `cmd` shipped, the user's own over them by name) or else a program's own name
 * (```nu). A pane runs the steps that name its program. `{{name}}` and `{{name:default}}` in them are its
 * parameters. The first `#` heading is its title, the text before the first step its description. Being
 * markdown, a recipe reads and runs as documentation outside Termpaper too.
 */

/** The recipe shells: each name a fence may give, and the programs (`programOf`) it stands for. */
export type RecipeShells = Readonly<Record<string, readonly string[]>>;

/** The shipped files' recipe shells (src-tauri/shells/*.json): what is used until the app's are read. */
export const DEFAULT_RECIPE_SHELLS: RecipeShells = {
  sh: ['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish', 'wsl', 'ssh'],
  pwsh: ['pwsh', 'powershell'],
  cmd: ['cmd'],
};

export interface RecipeStep {
  /** The names its fence gives, lower case: recipe shells or programs. */
  shells: string[];
  /** The step's command, its lines joined by \n, parameters not yet filled. */
  text: string;
}

export interface RecipeParam {
  name: string;
  /** Its default, or '' for none. */
  default: string;
}

export interface Recipe {
  /** Its file's name, without `.md`. */
  name: string;
  title: string;
  description: string;
  steps: RecipeStep[];
  params: RecipeParam[];
}

/** A recipe file is read up to this long. */
export const MAX_RECIPE_CHARS = 256 * 1024;

/** `{{name}}` or `{{name:default}}`: a name of letters, digits, _ and -, a default of anything but }}. */
const PARAM = /\{\{\s*([A-Za-z_][\w-]*)\s*(?::((?:(?!\}\}).)*))?\}\}/g;

/** Reads a recipe file. A file with no step is still a recipe, which has nothing to run. */
export function parseRecipe(name: string, text: string): Recipe {
  const lines = text.slice(0, MAX_RECIPE_CHARS).replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  const description: string[] = [];
  const steps: RecipeStep[] = [];
  let fence: { marker: string; shells: string[]; body: string[] } | null = null;
  for (const line of lines) {
    if (fence) {
      if (line.trim().startsWith(fence.marker) && line.trim().replace(/[`~]/g, '') === '') {
        const body = fence.body.join('\n').trim();
        if (fence.shells.length && body) steps.push({ shells: fence.shells, text: body });
        fence = null;
      } else {
        fence.body.push(line);
      }
      continue;
    }
    const open = /^\s*(`{3,}|~{3,})\s*([\w.-]+(?:\s*,\s*[\w.-]+)*)?/.exec(line);
    if (open) {
      const shells = (open[2] ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      fence = { marker: open[1]!, shells: [...new Set(shells)], body: [] };
      continue;
    }
    const heading = /^#\s+(.*)$/.exec(line);
    if (heading && !title) { title = heading[1]!.trim(); continue; }
    if (steps.length === 0 && !heading) description.push(line);
  }
  return {
    name,
    title: title || name,
    description: description.join('\n').trim(),
    steps,
    params: paramsOf(steps),
  };
}

/** The parameters of `steps`, each once, in the order first met; the first default given is kept. */
export function paramsOf(steps: readonly RecipeStep[]): RecipeParam[] {
  const out: RecipeParam[] = [];
  for (const step of steps) {
    for (const m of step.text.matchAll(PARAM)) {
      const found = out.find((p) => p.name === m[1]);
      if (!found) out.push({ name: m[1]!, default: (m[2] ?? '').trim() });
      else if (!found.default && m[2]) found.default = m[2].trim();
    }
  }
  return out;
}

/** `text` with each parameter replaced by its value (else its default, else nothing). */
export function fillStep(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(PARAM, (_, name: string, def?: string) => values[name] ?? (def ?? '').trim());
}

/**
 * A pane's program as recipes name it, from what it started (a path, or a shells file's `command#id`
 * reference): the file's name alone, lower case, without `.exe` (shell_config.rs `program_name`).
 */
export function programOf(shell: string): string {
  const command = shell.replace(/#[A-Za-z0-9._-]{1,64}$/, '');
  return command.split(/[\\/]/).pop()!.trim().toLowerCase().replace(/\.exe$/, '');
}

/** Whether `step` is for `program`: a name of its fence stands for it (a recipe shell, else the program's own name). */
function stepIsFor(step: RecipeStep, program: string, shells: RecipeShells): boolean {
  return step.shells.some((name) => (Object.prototype.hasOwnProperty.call(shells, name) ? shells[name]!.includes(program) : name === program));
}

/** The steps of `recipe` for a pane running `program` (`programOf`); none when it has none for it. */
export function stepsFor(recipe: Recipe, program: string, shells: RecipeShells): RecipeStep[] {
  return recipe.steps.filter((s) => stepIsFor(s, program, shells));
}

/** The name a saved step gives for `program`: the first recipe shell that stands for it, else its own name. */
export function shellNameFor(program: string, shells: RecipeShells): string {
  return Object.keys(shells).find((name) => shells[name]!.includes(program)) ?? (program || 'sh');
}

/** A file name for a recipe called `title`: what a config path allows, at most 60 characters; '' if none is left. */
export function recipeFileName(title: string): string {
  return title.replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 60).trim();
}

/** A recipe of one step, `command` for `shell` (a fence's name), titled `title`: what Save as Recipe writes. */
export function recipeText(title: string, shell: string, command: string, description = ''): string {
  const fenceTag = shell;
  return `# ${title}\n\n${description ? `${description}\n\n` : ''}\`\`\`${fenceTag}\n${command}\n\`\`\`\n`;
}
