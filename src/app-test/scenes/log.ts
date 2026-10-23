/**
 * The frontend's warnings reach the app log (termpaper.log, through the `log` command), which a release
 * build has, and a flood of them is cut down (src-tauri/src/frontend_log.rs). The flood comes from a source
 * of its own, whose buckets no other scene's warnings share, so the scene can run anywhere in the suite.
 */
import type { SceneResult } from '../../harness/runner';
import { invoke } from '../../invoke';
import { log } from '../../log';
import { Checks, Ctx, logMark, sleep, waitForLog } from '../app';

/** More than a source's burst (frontend_log.rs BURST). */
const FLOOD = 200;
const BURST = 20;
/** A pause past the one second in which a source's bucket admits one more line (REFILL_PER_SECOND). */
const REFILL_MS = 1500;

export async function frontendLog(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('frontendLog');
  const mark = await logMark();
  const stamp = Date.now();
  log.warn('self-test', `a warning for the log ${stamp}\nwith a second line`);
  const line = await c.step('a warning reaches the app log, as one line', () =>
    waitForLog(new RegExp(`frontend warn \\[main\\] self-test: a warning for the log ${stamp}\\\\nwith a second line$`), mark, 10000));
  if (line) c.note(line.trim());

  // The same line again and again: written once, then counted.
  const source = `repeat-${stamp % 100000}`;
  for (let i = 0; i < 10; i++) log.warn(source, 'the same warning');
  log.warn(source, 'another warning');
  await c.step('a repeated line is counted, not written again', () =>
    waitForLog(new RegExp(`frontend \\[main\\] ${source}: its previous line repeated 9 more time\\(s\\)$`), mark, 10000));

  // A loop of different warnings from one source: its burst is written, the rest dropped and counted.
  const flood = `flood-${stamp % 100000}`;
  const floodMark = await logMark();
  for (let i = 0; i < FLOOD; i++) log.warn(flood, `flood ${stamp} ${i}`);
  await invoke('log', { level: 'warn', source: flood, message: `flood ${stamp} end` });
  // Another source is heard meanwhile.
  log.warn('self-test', `heard during the flood ${stamp}`);
  await c.step('another source is heard during the flood', () => waitForLog(new RegExp(`heard during the flood ${stamp}$`), floodMark, 10000));
  // A pause, not a condition: the bucket refills with time. One more line is then admitted, and says
  // how many were dropped; every flood call has been decided by then.
  await sleep(REFILL_MS);
  log.warn(flood, `after the flood ${stamp}`);
  await c.step('the next line says what was dropped', () => waitForLog(new RegExp(`frontend \\[main\\] ${flood}: \\d+ line\\(s\\) dropped`), floodMark, 10000));
  await c.step('the next line is written', () => waitForLog(new RegExp(`after the flood ${stamp}$`), floodMark, 10000));
  const { text } = await invoke<{ text: string }>('selftest_log', { from: floodMark });
  const written = text.split('\n').filter((l) => l.includes(`flood ${stamp} `)).length;
  c.note(`${written} of ${FLOOD + 1} flood lines written`);
  c.ok(written > 0 && written <= BURST + 1, `${written} of ${FLOOD + 1} flood lines written (at most ${BURST + 1})`);
  return c.result();
}
