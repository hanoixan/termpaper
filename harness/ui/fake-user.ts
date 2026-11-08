/**
 * A scripted user (--fake-user harness/checks/<name>.fake.json), for the harness's own test: it works
 * through the check list as a person would, through the same controls. It presses an auto step's run
 * button and waits for the run, picks the step's answer, writes its note, presses its verdict, and
 * at the end presses Finish. It types nothing into Termpaper: that would need the focus.
 *
 *   { "default": { "verdict": "pass" }, "steps": { "<id>": { "verdict": "skip", "choice": "...", "text": "...", "note": "..." } } }
 */

export interface FakeAnswer {
  verdict?: 'pass' | 'fail' | 'skip';
  choice?: string;
  text?: string;
  note?: string;
}

export interface FakeUser {
  default?: FakeAnswer;
  steps?: Record<string, FakeAnswer>;
  /** A pause between actions, so a person watching can follow (300 ms by default). */
  delayMs?: number;
}

/** How long the scripted user waits for a step's run, or for its answer to be taken. */
const STEP_WAIT_MS = 5 * 60_000;

/**
 * What the scripted user answers for step `id`: its own entry over the default, a pass by default; for
 * a choice with none given, the first option; for a text with none given, a word saying who wrote it.
 * @internal Exported for its tests.
 */
export function answerFor(user: FakeUser, id: string, options: string[] | null, wantsText: boolean): Required<Pick<FakeAnswer, 'verdict'>> & FakeAnswer {
  const own = { ...user.default, ...user.steps?.[id] };
  return {
    verdict: own.verdict ?? 'pass',
    choice: options ? (own.choice && options.includes(own.choice) ? own.choice : options[0]) : undefined,
    text: wantsText ? (own.text ?? '(scripted user)') : undefined,
    note: own.note,
  };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(test: () => boolean, what: string, ms = STEP_WAIT_MS): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error(`the scripted user gave up waiting for ${what}`);
    await pause(100);
  }
}

interface Page {
  rows(): HTMLElement[];
  finish: HTMLButtonElement;
  /** Quits the harness once the run is finished (--exit-when-done); null to stay. */
  exit: (() => Promise<unknown>) | null;
  /** Keeps a picture of the harness's window as it is, before a step's answer (where the platform can). */
  picture: (name: string) => Promise<unknown>;
}

/** Works through every step not yet answered, then finishes the run. */
export async function play(user: FakeUser, page: Page): Promise<void> {
  const delay = user.delayMs ?? 300;
  for (const row of page.rows()) {
    if (row.classList.contains('recorded')) continue;
    const id = row.dataset.id ?? '';
    await pause(delay);
    const run = row.querySelector<HTMLButtonElement>('button.run');
    if (run) {
      run.click();
      await until(() => row.classList.contains('ran'), `step ${id} to run`);
      await pause(delay);
    }
    const radios = [...row.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    const text = row.querySelector<HTMLInputElement | HTMLTextAreaElement>('.answer input[type="text"], .answer textarea');
    const answer = answerFor(user, id, radios.length ? radios.map((r) => r.value) : null, !!text);
    const radio = radios.find((r) => r.value === answer.choice);
    if (radio) {
      radio.checked = true;
      radio.dispatchEvent(new Event('change'));
    }
    if (text && answer.text !== undefined) {
      text.value = answer.text;
      text.dispatchEvent(new Event('input'));
    }
    const note = row.querySelector<HTMLInputElement>('input.note');
    if (note && answer.note) note.value = answer.note;
    // What a person would have seen before answering.
    await page.picture(id).catch(() => undefined);
    const verdict = row.querySelector<HTMLButtonElement>(`button[data-verdict="${answer.verdict}"]`);
    if (!verdict || verdict.disabled) throw new Error(`the scripted user cannot answer step ${id} ${answer.verdict}`);
    verdict.click();
    await until(() => row.classList.contains('recorded') || !!row.querySelector('.problem')?.textContent, `step ${id}'s answer to be taken`);
  }
  await pause(delay);
  page.finish.click();
  await until(() => document.body.classList.contains('finished'), 'the run to finish');
  if (page.exit) await page.exit();
}
