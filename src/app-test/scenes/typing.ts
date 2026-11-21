/**
 * Typing: keys reach a shell and the example programs, and Ctrl+A alone
 * reaches a program as a key (sub-project D backlog: the lone SOH rule).
 */
import type { SceneResult } from '../../harness/runner';
import { Checks, Ctx, examples, newTab, SETTLE, sleep } from '../app';
import { until } from '../../harness/wait';
import { nth } from '../../bounds';

/** Keys typed one by one, and Ctrl+A alone, in cmd.exe. */
export async function typingInShell(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('typingInShell');
  await newTab(ctx);
  const w = ctx.main;
  const leaf = nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);
  const sent: string[] = [];
  const sub = leaf.terminal.onData((d) => sent.push(d));
  try {
    await w.focus(0);
    await w.input.type('echo typed-by-keys');
    await w.input.key('Enter');
    await c.step('typed keys reach the shell', () => w.waitForBuffer(0, /^typed-by-keys$/m, 5000));
    sent.length = 0;
    await w.input.key('Ctrl+A');
    // As 0x01, or, under win32-input-mode (ConPTY asks for it), as its key record with the character 0x01.
    const ctrlA = (d: string) => d === '\x01' || /^\x1b\[65;\d+;1;1;\d+;1_$/.test(d);
    await c.step('Ctrl+A alone goes to the shell as 0x01', () => until(() => sent.some(ctrlA), 'the shell to be sent 0x01', 2000, 20));
    // cmd.exe's line editor takes ^A as a character of the line: Escape clears the line, then it types on.
    await w.input.key('Escape');
    await w.input.type('echo after-ctrl-a');
    await w.input.key('Enter');
    await c.step('the shell goes on taking keys after it', () => w.waitForBuffer(0, /^after-ctrl-a$/m, 5000));
    c.note(`sent to the pty for Ctrl+A: ${JSON.stringify(sent.slice(0, 2))}`);
  } finally {
    sub.dispose();
  }
  return c.result();
}

/**
 * Rogue (Python, then C): Ctrl+A alone, then q, ends the game, both with a
 * pause between (the SOH is held 100 ms, then is a key) and at once (SOH
 * followed by a character that starts no message).
 */
async function ctrlAIn(ctx: Ctx, name: string, command: string): Promise<SceneResult> {
  const c = new Checks(name);
  await newTab(ctx);
  const w = ctx.main;
  for (const [how, pauseMs] of [['after a pause', SETTLE.loneSoh], ['at once', 0]] as const) {
    const marker = `ROGUE-${pauseMs}`;
    await w.run(0, `echo ${marker}& ${command} --seed 7`);
    const up = await c.step(`${how}: the game starts`, () => w.waitForBufferAfter(0, marker, /HP \d+\/\d+/, 20000));
    if (!up) break;
    const t0 = performance.now();
    await w.input.key('Ctrl+A');
    if (pauseMs) await sleep(pauseMs);
    await w.input.type('q');
    const left = await c.step(`${how}: Ctrl+A then q leaves the game (q was not swallowed)`,
      () => w.waitForBufferAfter(0, marker, /You leave the dungeon\. Score \d+\./, 5000));
    if (left) c.note(`${how}: left ${Math.round(performance.now() - t0)} ms after Ctrl+A`);
    else await w.input.type('q'); // a second q, so the next try starts at the prompt
    await w.prompt(0, 5000).catch(() => {});
  }
  return c.result();
}

export const ctrlAPython = (ctx: Ctx) => ctrlAIn(ctx, 'ctrlAPython', `python ${examples()}\\rogue.py`);
export const ctrlAC = (ctx: Ctx) => ctrlAIn(ctx, 'ctrlAC', `${examples()}\\c\\out\\rogue.exe`);
