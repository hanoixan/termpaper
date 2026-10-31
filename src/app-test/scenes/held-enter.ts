/**
 * heldEnterWsl: Enter held down in WSL's bash, with trusted key repeats.
 * Each press is one new prompt, on the line under the one before: no blank
 * line between them. (bash runs PROMPT_COMMAND before readline takes the
 * terminal: a key pressed meanwhile is echoed by the terminal driver, and an
 * Enter echoed so is a blank line. Termpaper's PROMPT_COMMAND ran wslpath at
 * every prompt, a program slow enough for a held key's repeats to land there.)
 * Skipped where WSL's bash is not installed.
 */
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, sleep } from '../app';
import { listShells } from '../../shell-picker';

const WSL_BASH = 'c:\\windows\\system32\\bash.exe';
/** How many presses the key is held for, and the keyboard's repeat interval (Windows' fastest is about 33 ms). */
const PRESSES = 40;
const REPEAT_MS = 33;
const PROMPT = /\$ ?$/;

export async function heldEnterWsl(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('heldEnterWsl');
  const wsl = (await listShells()).find((s) => s.path.toLowerCase() === WSL_BASH);
  if (!wsl) return c.skip('no WSL bash here');
  const w = ctx.main;
  await ctx.tm.createTab(wsl.path, 'bash');
  const lines = async () => (await w.text(0)).replace(/\s+$/, '').split('\n');
  await until(async () => PROMPT.test((await lines()).pop() ?? '') || null, 'the WSL bash prompt', 30000, 100);
  await w.run(0, 'clear');
  await until(async () => (await lines()).length === 1 || null, 'the cleared screen', 10000, 50);

  await w.focus(0);
  await w.input.hold('Enter', PRESSES, REPEAT_MS);
  // Every press's prompt, then quiet.
  let last = '';
  await until(async () => {
    const now = (await lines()).join('\n');
    const settled = now === last && now.split('\n').length >= PRESSES + 1;
    last = now;
    return settled || null;
  }, `${PRESSES + 1} prompts`, 30000, 500);
  await sleep(500);
  const shown = await lines();
  const blank = shown.filter((line) => line.trim() === '').length;
  const prompts = shown.filter((line) => PROMPT.test(line)).length;
  c.ok(blank === 0, `${blank} blank line(s) among ${shown.length} after Enter held for ${PRESSES} presses`);
  c.ok(prompts === PRESSES + 1, `${prompts} prompts for ${PRESSES} presses (and the first)`);
  c.note(`${shown.length} lines, ${prompts} prompts, ${blank} blank`);
  return c.result();
}
