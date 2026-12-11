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

/** The pane's content items, live or frozen to a still (cmd.exe's prompt, OSC 9;9, is a prompt mark: l=f content freezes there). */
const items = (leaf: ViewLeaf) => leaf.container.querySelectorAll('.termpaper-content-item').length;

/** A pane asked for consent: nothing of its program's content shows until Allow, and then it does, and the prompt comes back. */
export async function consentHeldAllow(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentHeldAllow');
  updateSetting('allowPageContent', 'ask');
  await newTab(ctx);
  const leaf = leafOf(ctx);
  await ctx.main.run(0, `type "${examples()}\\hello-world.tans" & echo HELLO-DONE`);
  const shown = await c.step('the pane asks', () => bar(leaf));
  if (!shown) return c.result();
  await sleep(SETTLE.nothingHappens);
  c.ok(items(leaf) === 0, 'content showed before Allow');
  c.ok(!/^HELLO-DONE$/m.test(await ctx.main.text(0)), 'the output after the message that asked showed before Allow');
  answer(shown, 'Allow');
  await c.step('Allow shows the content', () => until(() => items(leaf) > 0 || null, 'a content item', 15000, 50));
  await c.step('the output after it shows', () => ctx.main.waitForBuffer(0, /^HELLO-DONE$/m, 10000));
  await c.step('the shell prompt comes back', () => ctx.main.prompt(0, 10000));
  // Ask First asks once each time a program runs: the Allow went with the run, and the next one asks again.
  c.ok(leaf.protocol.scopes.consent === 'p', `the pane's consent after the run is ${leaf.protocol.scopes.consent}`);
  return c.result();
}

/** Deny: the held text shows, the content does not, and the prompt comes back. */
export async function consentHeldDeny(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentHeldDeny');
  updateSetting('allowPageContent', 'ask');
  await newTab(ctx);
  const leaf = leafOf(ctx);
  await ctx.main.run(0, `type "${examples()}\\hello-world.tans" & echo HELLO-DONE`);
  const shown = await c.step('the pane asks', () => bar(leaf));
  if (!shown) return c.result();
  answer(shown, 'Deny');
  await c.step('the output after it shows', () => ctx.main.waitForBuffer(0, /^HELLO-DONE$/m, 10000));
  await c.step('the shell prompt comes back', () => ctx.main.prompt(0, 10000));
  await sleep(SETTLE.nothingHappens);
  c.ok(items(leaf) === 0, 'content showed after Deny');
  // Ask First asks once each time a program runs: the Deny went with the run, and the next one asks again.
  c.ok(leaf.protocol.scopes.consent === 'p', `the pane's consent after the run is ${leaf.protocol.scopes.consent}`);
  return c.result();
}

/**
 * The message that raises the bar, then (a second later, so the pseudo console has passed the message
 * on before it paints the text) more than Rust's high water of lines, and a last one.
 */
const FLOOD = `import sys, time
out = sys.stdout.buffer
out.write(b"\\x1b]1533;sc;k=FLoOd1\\x07\\x1b]1533;c;k=FLoOd1;i=0;cb=1:PGI+Zmxvb2Q8L2I+\\x07\\n")
out.flush()
time.sleep(1)
total, i = int(sys.argv[1]), 0
while total > 0:
    line = b"flood line %07d %s\\n" % (i, b"." * 40)
    out.write(line)
    total -= len(line)
    i += 1
out.write(b"FLOOD-END\\n")
out.flush()
`;

/**
 * More output than Rust's high water behind the bar: it waits (Rust stops reading the pty), and once
 * allowed all of it comes, its last line and the prompt after it, so the pane is not left wedged.
 */
export async function consentHeldFlood(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentHeldFlood');
  updateSetting('allowPageContent', 'ask');
  const bytes = 3 * OUTPUT_HIGH_WATER;
  const program = await writeFile('consent_flood.py', FLOOD);
  await newTab(ctx);
  const leaf = leafOf(ctx);
  await ctx.main.run(0, `python "${program}" ${bytes}`);
  const shown = await c.step('the pane asks', () => bar(leaf));
  if (!shown) return c.result();
  await sleep(SETTLE.heldOutput);
  c.ok(!/^FLOOD-END$/m.test(await ctx.main.text(0)), 'the flood showed before the bar was answered');
  const t0 = performance.now();
  answer(shown, 'Allow');
  await c.step('its last line comes once allowed', () => ctx.main.waitForBuffer(0, /^FLOOD-END$/m, 60000));
  await c.step('the shell prompt comes back', () => ctx.main.prompt(0, 15000));
  c.note(`${bytes} bytes held for ${SETTLE.heldOutput} ms; all of it shown ${Math.round(performance.now() - t0)} ms after Allow`);
  await c.step('the pane takes input after it', async () => {
    await ctx.main.run(0, 'echo AFTER-FLOOD');
    return ctx.main.waitForBuffer(0, /^AFTER-FLOOD$/m, 10000);
  });
  return c.result();
}

/**
 * banner.py opens an output-only scope, then asks for the pane's sizes (mq) with a 2 s timeout. Behind
 * the bar its mq is still answered at once (cs=p), so it prints its plain text and exits; once the bar is
 * answered, long after, no late reply reaches cmd.exe's line, and the next command runs as typed.
 */
export async function consentHeldBanner(ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('consentHeldBanner');
  updateSetting('allowPageContent', 'ask');
  await newTab(ctx);
  const leaf = leafOf(ctx);
  await ctx.main.run(0, `python "${examples()}\\banner.py" Hi & echo BANNER-DONE`);
  const shown = await c.step('the pane asks', () => bar(leaf));
  if (!shown) return c.result();
  await sleep(SETTLE.heldOutput);
  answer(shown, 'Allow');
  await c.step('the banner\'s output after it shows', () => ctx.main.waitForBuffer(0, /^BANNER-DONE$/m, 15000));
  await c.step('the shell prompt comes back', () => ctx.main.prompt(0, 10000));
  await c.step('the next command runs as typed: no reply was left on the command line', async () => {
    await ctx.main.run(0, 'echo AFTER-BANNER');
    return ctx.main.waitForBuffer(0, /^AFTER-BANNER$/m, 10000);
  });
  c.ok(!/1533;mr/.test(await ctx.main.text(0)), 'a reply shows in the pane');
  return c.result();
}
