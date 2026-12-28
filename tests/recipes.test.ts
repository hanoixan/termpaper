// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Terminal } from '@xterm/headless';
import { parseRecipe, fillStep, programOf, stepsFor, shellNameFor, paramsOf, recipeFileName, recipeText, DEFAULT_RECIPE_SHELLS } from '../src/recipes/recipe';
import { RecipeRunner, linesOf } from '../src/recipes/runner';
import { installLibrary, RecipeStore, type RecipeFiles } from '../src/recipes/store';
import { libraryFor } from '../src/recipes/library';
import { runNotice } from '../src/recipes/pane-recipes';

const RECIPE = `# Deploy a branch

Builds {{branch}} and ships it.

\`\`\`sh
git switch {{branch}}
make deploy ENV={{env:staging}}
\`\`\`

Some notes.

\`\`\`pwsh
git switch {{branch}}
./deploy.ps1 -Env {{env}}
\`\`\`

\`\`\`text
not a step {{nope}}
\`\`\`
`;

describe('a recipe file', () => {
  it('has its title, description, steps by shell and parameters with defaults', () => {
    const r = parseRecipe('deploy', RECIPE);
    expect(r.title).toBe('Deploy a branch');
    expect(r.description).toBe('Builds {{branch}} and ships it.');
    expect(r.steps.map((s) => s.shells)).toEqual([['sh'], ['pwsh'], ['text']]);
    expect(stepsFor(r, 'bash', DEFAULT_RECIPE_SHELLS).map((s) => s.shells)).toEqual([['sh']]);
  });

  it('fills parameters with values, else their defaults', () => {
    expect(fillStep('make ENV={{env:staging}} B={{b}}', { b: 'x' })).toBe('make ENV=staging B=x');
    expect(fillStep('a {{env}}', { env: 'prod' })).toBe('a prod');
  });

  it('takes a title from the name and no steps from a file without fences, and reads CRLF', () => {
    const r = parseRecipe('plain', 'just text\r\nmore');
    expect(r.title).toBe('plain');
    expect(r.steps).toEqual([]);
    expect(parseRecipe('w', '```cmd\r\ndir\r\n```\r\n').steps).toEqual([{ shells: ['cmd'], text: 'dir' }]);
    expect(parseRecipe('w', '```\nno name\n```\n').steps).toEqual([]);
  });

  it('names a pane\'s program by its file alone', () => {
    expect(programOf('C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe('pwsh');
    expect(programOf('/bin/zsh')).toBe('zsh');
    expect(programOf('C:\\Windows\\System32\\CMD.EXE')).toBe('cmd');
    expect(programOf('ssh#ssh-web1')).toBe('ssh');
    expect(programOf('wsl.exe#ubuntu')).toBe('wsl');
  });

  it('picks the steps whose fence names the pane\'s program, through the recipe shells or by its own name', () => {
    const r = parseRecipe('multi', '```pwsh, cmd\nver\n```\n```sh\nuname\n```\n```nu\nsys\n```\n```text\nnot a step\n```\n');
    const texts = (program: string, shells = DEFAULT_RECIPE_SHELLS) => stepsFor(r, program, shells).map((s) => s.text);
    expect(texts('powershell')).toEqual(['ver']);
    expect(texts('cmd')).toEqual(['ver']);
    expect(texts('zsh')).toEqual(['uname']);
    expect(texts('ssh')).toEqual(['uname']);
    expect(texts('nu')).toEqual(['sys']);
    expect(texts('xonsh')).toEqual([]);
    // The user's own recipe shells, over the shipped ones by name.
    const mine = { ...DEFAULT_RECIPE_SHELLS, sh: ['bash'], nu: ['nu', 'nushell'] };
    expect(texts('zsh', mine)).toEqual([]);
    expect(texts('nushell', mine)).toEqual(['sys']);
  });

  it('asks only the parameters of the steps for the pane', () => {
    const r = parseRecipe('deploy', RECIPE);
    expect(paramsOf(stepsFor(r, 'pwsh', DEFAULT_RECIPE_SHELLS))).toEqual([{ name: 'branch', default: '' }, { name: 'env', default: '' }]);
    expect(paramsOf(stepsFor(r, 'bash', DEFAULT_RECIPE_SHELLS))).toEqual([{ name: 'branch', default: '' }, { name: 'env', default: 'staging' }]);
  });

  it('names a saved step for the pane\'s program: its recipe shell, else the program', () => {
    expect(shellNameFor('powershell', DEFAULT_RECIPE_SHELLS)).toBe('pwsh');
    expect(shellNameFor('bash', DEFAULT_RECIPE_SHELLS)).toBe('sh');
    expect(shellNameFor('nu', DEFAULT_RECIPE_SHELLS)).toBe('nu');
  });

  it('makes a safe file name from a title, and writes a one-step recipe', () => {
    expect(recipeFileName('  ../Deploy: *prod*  ')).toBe('Deploy prod');
    expect(recipeFileName('...')).toBe('');
    expect(parseRecipe('x', recipeText('Show {{dir}}', 'sh', 'ls {{dir:.}}')).steps).toEqual([{ shells: ['sh'], text: 'ls {{dir:.}}' }]);
  });

  it('has a starting library that parses on every platform, each with a step', () => {
    for (const platform of ['windows', 'mac', 'linux'] as const) {
      for (const [name, text] of Object.entries(libraryFor(platform))) {
        expect(recipeFileName(name)).toBe(name);
        expect(parseRecipe(name, text).steps.length).toBeGreaterThan(0);
      }
    }
  });
});

function memoryFiles(start: Record<string, string> = {}): RecipeFiles & { files: Record<string, string> } {
  const files = { ...start };
  return {
    files,
    list: async () => Object.keys(files).filter((p) => p.startsWith('recipes/')).map((p) => p.slice(8, -3)).sort(),
    read: async (p) => files[p] ?? null,
    write: async (p, d) => { files[p] = d; },
  };
}

describe('the recipe store', () => {
  it('writes the starting library once, never over the user\'s, and not again once deleted', async () => {
    const fs = memoryFiles({ 'recipes/a.md': '# mine' });
    expect(await installLibrary(fs, { a: '# lib a', b: '# lib b' })).toEqual(['b']);
    expect(fs.files['recipes/a.md']).toBe('# mine');
    delete fs.files['recipes/b.md'];
    expect(await installLibrary(fs, { a: '# lib a', b: '# lib b', c: '# new' })).toEqual(['c']);
    expect(fs.files['recipes/b.md']).toBeUndefined();
  });

  it('lists, reads and saves', async () => {
    const fs = memoryFiles();
    const store = new RecipeStore(fs, { one: '# One\n```sh\necho 1\n```\n' });
    expect(await store.names()).toEqual(['one']);
    expect((await store.read('one'))!.title).toBe('One');
    expect(await store.save('Two: things', '# Two')).toBe('Two things');
    expect(await store.names()).toEqual(['Two things', 'one']);
    expect(await store.read('missing')).toBeNull();
  });
});

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
const PROMPT = '\x1b]133;A\x07$ \x1b]133;B\x07';

describe('a recipe run', () => {
  /** A pane whose "shell" answers each line: `fail` exits 1, anything else 0. */
  function shell() {
    const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
    const sent: string[] = [];
    const runner = new RecipeRunner(term as never, (text) => {
      sent.push(text);
      const code = text.startsWith('fail') ? 1 : 0;
      setTimeout(() => { void write(term, `${text.trim()}\r\n\x1b]133;C\x07out\r\n\x1b]133;D;${code}\x07${PROMPT}`); }, 0);
    });
    return { term, sent, runner };
  }

  it('calls the timers on the window, as WebKit requires', async () => {
    // WebKit throws "Can only call Window.setTimeout on instances of Window" for a timer called on another object.
    const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    function strict<F extends (...a: never[]) => unknown>(f: F): F {
      return function (this: unknown, ...args: never[]) {
        if (this !== undefined && this !== globalThis) throw new TypeError('Can only call Window.setTimeout on instances of Window');
        return f.apply(globalThis, args);
      } as F;
    }
    globalThis.setTimeout = strict(real.setTimeout);
    globalThis.clearTimeout = strict(real.clearTimeout);
    try {
      // The prompt comes a moment after the command's end, so the run waits for it on a timer.
      const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
      const runner = new RecipeRunner(term as never, (text) => {
        real.setTimeout(() => { void write(term, `${text.trim()}\r\n\x1b]133;C\x07out\r\n\x1b]133;D;0\x07`); }, 0);
        real.setTimeout(() => { void write(term, PROMPT); }, 20);
      });
      await write(term, PROMPT);
      expect(await runner.run(['echo 1'])).toEqual({ kind: 'done', ran: 1 });
    } finally {
      globalThis.setTimeout = real.setTimeout;
      globalThis.clearTimeout = real.clearTimeout;
    }
  });

  it('cannot run before the shell marks a prompt', async () => {
    const { runner } = shell();
    expect(runner.canRun).toBe(false);
    expect(await runner.run(['echo 1'])).toEqual({ kind: 'stopped', ran: 0 });
  });

  it('types each line once the last ended, and stops at a failure', async () => {
    const { term, sent, runner } = shell();
    await write(term, PROMPT);
    expect(runner.canRun).toBe(true);
    expect(await runner.run(['echo 1', 'echo 2'])).toEqual({ kind: 'done', ran: 2 });
    expect(await runner.run(['fail now', 'echo never'])).toEqual({ kind: 'failed', ran: 1, line: 'fail now', exit: 1 });
    expect(sent).toEqual(['echo 1\r', 'echo 2\r', 'fail now\r']);
  });

  it('splits steps into lines, leaving blanks and comments out', () => {
    expect(linesOf(['a\n\n# note\nb', 'c'])).toEqual(['a', 'b', 'c']);
  });

  it('says why a run stopped', () => {
    expect(runNotice('Deploy', { kind: 'failed', ran: 1, line: 'make', exit: 2 })).toBe('Deploy: stopped, "make" failed with 2.');
    expect(runNotice('Deploy', { kind: 'done', ran: 2 })).toBeNull();
  });
});
