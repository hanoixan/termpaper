/**
 * Pastes (sub-project D backlog, from the freezes audit): a multi-MB paste
 * into a program that doesn't read shows the progress strip after 1 s, and
 * Esc or Ctrl+C cuts it; Esc :w in vim right after a paste saves the file.
 */
import type { SceneResult } from '../../harness/runner';
import type { ViewLeaf } from '../../split-view';
import { until } from '../../harness/wait';
import { Checks, Ctx, newTab } from '../app';
import { nth } from '../../bounds';

const WSL = 'wsl.exe -d Ubuntu-22.04';

/** Whether WSL runs here, with the tools a scene needs; a reason to skip if not. */
async function wslMissing(ctx: Ctx, tools: string): Promise<string | null> {
  const w = ctx.main;
  await w.run(0, `${WSL} -e sh -c "for t in ${tools}; do command -v $t >/dev/null || echo WSL-MISSING-$t; done; echo WSL-CHECKED"`);
  try {
    await w.waitForBuffer(0, /^WSL-CHECKED$/m, 30000);
    // Keys typed while wsl.exe exits are lost (it empties the console's input): wait for the prompt.
    await w.prompt(0, 15000);
    const missing = (await w.text(0)).match(/^WSL-MISSING-(\S+)$/m);
    return missing ? `WSL has no ${missing[1]}` : null;
  } catch {
    return 'WSL (Ubuntu-22.04) does not run here';
  }
}

const leafOf = (ctx: Ctx, pane = 0): ViewLeaf => nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), pane);

/** A pane's strip shows, then goes, around `cut` (Esc or Ctrl+C) while an 8 MB paste drains into a program that sleeps. */
export async function bigPaste(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('bigPaste');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = leafOf(ctx);
  // Spaces: what reaches cmd.exe after the program ends is a blank line.
  const text = ' '.repeat(8 << 20);
  for (const cut of ['Escape', 'Ctrl+C'] as const) {
    const marker = `SLEEPER-${cut === 'Escape' ? 'ESC' : 'CTRLC'}`;
    await w.run(0, `python -c "import time; print('${marker}', flush=True); time.sleep(300)"`);
    await w.waitForBuffer(0, new RegExp(`^${marker}$`, 'm'), 30000);
    const t0 = performance.now();
    await w.focus(0);
    await w.input.paste(text);
    const shown = await c.step(`${cut}: the progress strip shows while the paste drains`,
      () => until(() => leaf.input.visible, 'the strip', 5000, 20));
    if (shown) {
      const strip = leaf.container.querySelector('.input-progress')?.textContent ?? '';
      c.note(`${cut}: strip after ${Math.round(performance.now() - t0)} ms: "${strip}"`);
      c.ok(performance.now() - t0 >= 900, `${cut}: the strip showed before 1 s`);
    }
    const t1 = performance.now();
    await w.input.key(cut);
    await c.step(`${cut}: cuts the paste (no longer draining, strip gone)`,
      () => until(() => !leaf.input.pasteDraining() && !leaf.input.visible, 'the paste to be cut', 5000, 20));
    c.note(`${cut}: cut in ${Math.round(performance.now() - t1)} ms`);
    if (cut === 'Escape') await w.input.key('Ctrl+C');
    // The program ends on Ctrl+C (the paste's rest dropped first); then the shell is back and takes commands.
    await c.step(`${cut}: the program ends and the shell is back`, () => w.prompt(0, 15000));
    await w.input.key('Escape');
    await w.run(0, `echo AFTER-${marker}`);
    await c.step(`${cut}: the shell takes commands after`, () => w.waitForBuffer(0, new RegExp(`^AFTER-${marker}$`, 'm'), 15000));
  }
  return c.result();
}

/** vim (WSL): insert mode, a paste, then at once Esc :w, saves every pasted line. */
export async function vimAfterPaste(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('vimAfterPaste');
  await newTab(ctx);
  const missing = await wslMissing(ctx, 'vim wc');
  if (missing) return c.skip(missing);
  const w = ctx.main;
  const file = `/tmp/termpaper-selftest-${Date.now()}.txt`;
  await w.run(0, `${WSL} -e vim -u NONE -N -n ${file}`);
  // Nothing is pasted unless vim runs: into cmd.exe, the lines would run as commands.
  if (!(await c.step('vim starts', () => w.waitForBuffer(0, /^~\s*$/m, 30000)))) return c.result();
  await w.input.type('i');
  const lines = Array.from({ length: 300 }, (_, i) => `pasted line ${i + 1} ${'abcdefghij'.repeat(3)}`);
  await w.input.paste(lines.join('\n'));
  // At once: no wait for the paste to drain.
  await w.input.key('Escape');
  await w.input.type(':w');
  await w.input.key('Enter');
  const written = await c.step('Esc :w right after the paste writes the file', () => w.waitForBuffer(0, /\[New\]\s+\d+L, \d+B written/, 15000));
  if (written) c.note(`vim: ${written[0]}`);
  await w.input.type(':q!');
  await w.input.key('Enter');
  await c.step('vim quits', () => w.prompt(0, 15000));
  await w.run(0, `${WSL} -e sh -c "wc -l < ${file}; rm -f ${file}"`);
  const count = await c.step('the file has every pasted line', () => w.waitForBuffer(0, /^(\d+)$/m, 15000));
  if (count) c.ok(Number(count[1]) === lines.length, `the file has ${count[1]} lines, not ${lines.length}`);
  return c.result();
}
