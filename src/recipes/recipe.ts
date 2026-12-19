/**
 * Recipes (experimental flag `recipes`): saved commands and workflows as markdown files, `recipes/<name>.md`
 * in Termpaper's data folder. The fenced code blocks marked `sh` (or `bash`, `zsh`), `pwsh` (or
 * `powershell`, `ps1`) and `cmd` (or `bat`) are its steps, in order; `{{name}}` and `{{name:default}}` in
 * them are its parameters. The first `#` heading is its title, the text before the first step its
 * description. Being markdown, a recipe reads and runs as documentation outside Termpaper too.
 */

/** The shells a step is written for. */
export type StepShell = 'sh' | 'pwsh' | 'cmd';

export interface RecipeStep {
  shell: StepShell;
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

const SHELLS: Readonly<Record<string, StepShell>> = {
  sh: 'sh', bash: 'sh', zsh: 'sh', shell: 'sh',
  pwsh: 'pwsh', powershell: 'pwsh', ps1: 'pwsh',
  cmd: 'cmd', bat: 'cmd', batch: 'cmd',
};

/** `{{name}}` or `{{name:default}}`: a name of letters, digits, _ and -, a default of anything but }}. */
const PARAM = /\{\{\s*([A-Za-z_][\w-]*)\s*(?::((?:(?!\}\}).)*))?\}\}/g;

/** Reads a recipe file. A file with no step is still a recipe, which has nothing to run. */
export function parseRecipe(name: string, text: string): Recipe {
  const lines = text.slice(0, MAX_RECIPE_CHARS).replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  const description: string[] = [];
  const steps: RecipeStep[] = [];
  let fence: { marker: string; shell: StepShell | null; body: string[] } | null = null;
  for (const line of lines) {
    if (fence) {
      if (line.trim().startsWith(fence.marker) && line.trim().replace(/[`~]/g, '') === '') {
        if (fence.shell) {
          const body = fence.body.join('\n').trim();
          if (body) steps.push({ shell: fence.shell, text: body });
        }
        fence = null;
      } else {
        fence.body.push(line);
      }
      continue;
    }
    const open = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(line);
    if (open) {
      fence = { marker: open[1]!, shell: SHELLS[open[2]!.toLowerCase()] ?? null, body: [] };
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
function paramsOf(steps: readonly RecipeStep[]): RecipeParam[] {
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

/** A pane's shell as the steps name it, from its program's path; null when it is none of them. */
export function stepShellOf(shellPath: string | null): StepShell | null {
  const base = (shellPath ?? '').split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
  if (base === 'pwsh' || base === 'powershell') return 'pwsh';
  if (base === 'cmd') return 'cmd';
  if (['bash', 'zsh', 'sh', 'fish', 'dash', 'ksh', 'wsl'].includes(base)) return 'sh';
  return null;
}

/** The steps of `recipe` to run in a pane whose shell is `shell`: those written for it (all, if it is unknown). */
export function stepsFor(recipe: Recipe, shell: StepShell | null): RecipeStep[] {
  return shell ? recipe.steps.filter((s) => s.shell === shell) : recipe.steps;
}

/** A file name for a recipe called `title`: what a config path allows, at most 60 characters; '' if none is left. */
export function recipeFileName(title: string): string {
  return title.replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 60).trim();
}

/** A recipe of one step, `command` in `shell`, titled `title`: what Save as Recipe writes. */
export function recipeText(title: string, shell: StepShell, command: string, description = ''): string {
  const fenceTag = shell;
  return `# ${title}\n\n${description ? `${description}\n\n` : ''}\`\`\`${fenceTag}\n${command}\n\`\`\`\n`;
}
