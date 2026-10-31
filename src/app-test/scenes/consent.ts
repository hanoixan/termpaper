/**
 * The consent bar holds a pane's output (RFC 6.7): a one-shot program
 * (`type` of a .tans file) shows its content once the user allows it, and
 * only its text once the user denies it; output past Rust's high water waits
 * behind the bar, and all of it comes once the bar is answered.
 * The bar's buttons are pressed through the page (button.click()), not by a real click.
 */
import type { SceneResult } from '../../harness/runner';
import type { ViewLeaf } from '../../split-view';
import { until } from '../../harness/wait';
import { updateSetting } from '../../settings';
import { OUTPUT_HIGH_WATER } from '../../output-flow';
import { Checks, Ctx, examples, newTab, SETTLE, sleep, writeFile } from '../app';
import { nth } from '../../bounds';

const leafOf = (ctx: Ctx): ViewLeaf => nth(ctx.tm.treeOf(ctx.tm.activeTab!)!.getAllLeaves(), 0);

const bar = (leaf: ViewLeaf) => until(() => leaf.container.querySelector<HTMLElement>('.consent-bar'), 'the consent bar', 15000, 50);

/** Presses the bar's Allow or Deny. */
function answer(bar: HTMLElement, label: 'Allow' | 'Deny'): void {
  [...bar.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
}

const helloFrame = (leaf: ViewLeaf) => [...leaf.container.querySelectorAll('iframe')].find((f) => f.srcdoc.includes('Hello World')) ?? null;

/** A pane asked for consent: nothing of its program's content shows until Allow, and then it does, and the prompt comes back. */
export async function consentHeldAllow(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentHeldAllow');
  updateSetting('alwaysAllowContent', false);
  await newTab(ctx);
  const leaf = leafOf(ctx);
  await ctx.main.run(0, `type "${examples()}\\hello-world.tans" & echo HELLO-DONE`);
  const shown = await c.step('the pane asks', () => bar(leaf));
  if (!shown) return c.result();
  await sleep(SETTLE.nothingHappens);
  c.ok(leaf.container.querySelectorAll('iframe').length === 0, 'content showed before Allow');
  c.ok(!/^HELLO-DONE$/m.test(await ctx.main.text(0)), 'the output after the message that asked showed before Allow');
  answer(shown, 'Allow');
  await c.step('Allow shows Hello World', () => until(() => helloFrame(leaf), 'the Hello World frame', 15000, 50));
  await c.step('the output after it shows', () => ctx.main.waitForBuffer(0, /^HELLO-DONE$/m, 10000));
  await c.step('the shell prompt comes back', () => ctx.main.prompt(0, 10000));
  c.ok(leaf.protocol.userConsent() === 'y', `the pane's consent is ${leaf.protocol.userConsent()}`);
  return c.result();
}

/** Deny: the held text shows, the content does not, and the prompt comes back. */
export async function consentHeldDeny(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentHeldDeny');
  updateSetting('alwaysAllowContent', false);
  await newTab(ctx);
  const leaf = leafOf(ctx);
  await ctx.main.run(0, `type "${examples()}\\hello-world.tans" & echo HELLO-DONE`);
  const shown = await c.step('the pane asks', () => bar(leaf));
  if (!shown) return c.result();
  answer(shown, 'Deny');
  await c.step('the output after it shows', () => ctx.main.waitForBuffer(0, /^HELLO-DONE$/m, 10000));
  await c.step('the shell prompt comes back', () => ctx.main.prompt(0, 10000));
  await sleep(SETTLE.nothingHappens);
  c.ok(leaf.container.querySelectorAll('iframe').length === 0, 'content showed after Deny');
  c.ok(leaf.protocol.userConsent() === 'n', `the pane's consent is ${leaf.protocol.userConsent()}`);
  return c.result();
}

/**
 * More output than Rust's high water behind the bar: it waits (Rust stops reading the pty), and once
 * allowed all of it comes, its last line and the prompt after it, so the pane is not left wedged.
 */
export async function consentHeldFlood(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentHeldFlood');
  updateSetting('alwaysAllowContent', false);
  const header = '\x1b]1338;sc;k=FLoOd1\x07\x1b]1338;c;k=FLoOd1;i=0;h=2:PGI+Zmxvb2Q8L2I+\x07\n';
  const lines: string[] = [];
  let bytes = 0;
  for (let i = 0; bytes < 3 * OUTPUT_HIGH_WATER; i++) {
    const line = `flood line ${String(i).padStart(7, '0')} ${'.'.repeat(40)}\n`;
    lines.push(line);
    bytes += line.length;
  }
  const file = await writeFile('consent-flood.tans', `${header}${lines.join('')}FLOOD-END\n`);
  await newTab(ctx);
  const leaf = leafOf(ctx);
  await ctx.main.run(0, `type "${file}"`);
  const shown = await c.step('the pane asks', () => bar(leaf));
  if (!shown) return c.result();
  await sleep(SETTLE.heldOutput);
  c.ok(!/^FLOOD-END$/m.test(await ctx.main.text(0)), 'the flood showed before the bar was answered');
  const t0 = performance.now();
  answer(shown, 'Allow');
  await c.step('its last line comes once allowed', () => ctx.main.waitForBuffer(0, /^FLOOD-END$/m, 60000));
  await c.step('the shell prompt comes back', () => ctx.main.prompt(0, 15000));
  c.ok(leaf.container.querySelectorAll('iframe').length > 0, 'the flood\'s content did not show');
  c.note(`${bytes} bytes held for ${SETTLE.heldOutput} ms; all of it shown ${Math.round(performance.now() - t0)} ms after Allow`);
  await c.step('the pane takes input after it', async () => {
    await ctx.main.run(0, 'echo AFTER-FLOOD');
    return ctx.main.waitForBuffer(0, /^AFTER-FLOOD$/m, 10000);
  });
  return c.result();
}
