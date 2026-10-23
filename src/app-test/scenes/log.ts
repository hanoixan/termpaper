/**
 * The frontend's warnings reach the app log (termpaper.log, through the `log` command), which a release
 * build has, and a flood of them is cut down (src-tauri/src/frontend_log.rs). Last in the suite: the flood
 * spends the run's burst, so warnings of scenes after it would wait for the refill.
 */
import type { SceneResult } from '../../harness/runner';
import { invoke } from '../../invoke';
import { log } from '../../log';
import { Checks, Ctx, logMark, sleep, waitForLog } from '../app';

/** More than the burst the log admits at once (frontend_log.rs BURST). */
const FLOOD = 200;
const BURST = 50;
/** A pause past the one second in which the log admits one more line (frontend_log.rs REFILL_PER_SECOND). */
const REFILL_MS = 1500;

export async function frontendLog(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('frontendLog');
  const mark = await logMark();
  const stamp = Date.now();
  log.warn('self-test', `a warning for the log ${stamp}\nwith a second line`);
  const line = await c.step('a warning reaches the app log, as one line', () =>
    waitForLog(new RegExp(`frontend warn \\[main\\] self-test: a warning for the log ${stamp}\\\\nwith a second line$`), mark, 10000));
  if (line) c.note(line.trim());

  // A loop of warnings: the burst is written, the rest dropped and counted.
  const floodMark = await logMark();
  for (let i = 0; i < FLOOD; i++) log.warn('self-test', `flood ${stamp} ${i}`);
  await invoke('log', { level: 'warn', source: 'self-test', message: `flood ${stamp} end` });
  // A pause, not a condition: the bucket refills with time. One more line is then admitted, and says
  // how many were dropped; every flood call has been decided by then.
  await sleep(REFILL_MS);
  log.warn('self-test', `after the flood ${stamp}`);
  await c.step('the next line says what was dropped', () => waitForLog(/frontend: \d+ line\(s\) dropped/, floodMark, 10000));
  await c.step('the next line is written', () => waitForLog(new RegExp(`after the flood ${stamp}$`), floodMark, 10000));
  const { text } = await invoke<{ text: string }>('selftest_log', { from: floodMark });
  const written = text.split('\n').filter((l) => l.includes(`flood ${stamp} `)).length;
  c.note(`${written} of ${FLOOD + 1} flood lines written`);
  c.ok(written > 0 && written <= BURST + 1, `${written} of ${FLOOD + 1} flood lines written (at most ${BURST + 1})`);
  return c.result();
}
