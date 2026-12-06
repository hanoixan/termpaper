/**
 * The harness's window (harness/src-tauri/src/lib.rs): the check list, a line per step. The harness runs
 * every automatic step by itself, in order, from the start: its verdict is its own checks' (pass when
 * every one passes, fail otherwise, skip when the step does not apply here), and its line ticks. Only a
 * manual step, when the run reaches it, asks the user: its hand, its answer and Pass, Fail or Skip. At the
 * end the window lists any automatic failures, each with Retry, and offers Finish. With --fake-user a
 * scripted user (fake-user.ts) answers the manual steps through the same controls. With --auto-only the
 * manual steps are not run, and the harness finishes by itself once the last automatic step ends, as it does
 * whenever the run asked for no hand (no manual step enabled). With
 * --manual only the manual steps it names are asked: the others are "not rechecked", as the summary says.
 * Without it, a manual step the regression schedule finds stable and not due is not asked ("regression: not
 * due"); each line's tooltip says what the schedule said of it.
 *
 * A run taken up after a restart (resume.rs: macOS's Quit & Reopen, after a permission) says so, with Start
 * over: each manual step answered before it keeps its answer and is not asked again, and every automatic
 * step runs again, to build the state the later steps rest on.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { play, type FakeUser } from './fake-user';
import { decide } from './finish';
import { runSoak, type SoakStatus } from './soak';

interface Command {
  method: string;
}

type Answer =
  | { type: 'choice'; prompt?: string; options: string[] }
  | { type: 'text'; prompt?: string; multiline?: boolean };

interface Step {
  id: string;
  title: string;
  text: string;
  kind: 'auto' | 'manual';
  run?: Command[];
  verify?: string;
  answer?: Answer;
  /** For the release tests only: skipped unless the harness was started with --release. */
  release?: boolean;
  /** Takes the focus from the user's desktop: skipped unless the harness was started with --allow-focus. */
  takesFocus?: boolean;
}

interface Init {
  check: { name: string; title: string; description: string; steps: Step[] };
  platform: string;
  here: boolean[];
  runDir: string;
  connected: boolean;
  hello: { pid?: number; version?: string } | null;
  fakeUser: FakeUser | null;
  /** The automatic steps only (--auto-only). */
  autoOnly: boolean;
  /** The manual steps asked (--manual), or null for every one. */
  manual: string[] | null;
  /** What each manual step's line says when the run does not ask it (results.rs NOT_RUN, NOT_RECHECKED,
   * NOT_DUE: --auto-only, --manual, the regression schedule), or null. */
  notAsked: (string | null)[];
  /** What the regression schedule says of each step (active and why, due, not due), or null. */
  regression: (string | null)[];
  /** A run taken up after a restart: each step's answer kept from before it, where it goes on, and how
   * many times it was taken up. */
  resumed: { kept: (KeptAnswer | null)[]; from: number | null; asked: boolean; restarts: number } | null;
}

interface KeptAnswer {
  verdict: Verdict;
  choice?: string;
  text?: string;
  note?: string;
}

interface Outcome {
  commands: { method: string; ok: boolean; ms: number; error?: string; expected?: boolean }[];
  shots: string[];
  checks: [number, number];
  failures: string[];
  /** The step does not apply here (a `require` command failed): skipped by itself. */
  notHere?: string;
}

interface HarnessEvent {
  type: string;
  fields: Record<string, unknown>;
}

type Verdict = 'pass' | 'fail' | 'skip';

const HAND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 7.5V20a4 4 0 0 1-4 4h-5.3a4 4 0 0 1-2.9-1.2L1.3 15.1l1.3-1.3a1.6 1.6 0 0 1 2.1-.2L8 15.9V4.5a1.5 1.5 0 0 1 3 0V11h1V2.5a1.5 1.5 0 0 1 3 0V11h1V3.5a1.5 1.5 0 0 1 3 0V11h1V7.5a1.5 1.5 0 0 1 3 0z"/></svg>';
/** How many of Termpaper's log lines the footer shows. */
const TAIL_LINES = 6;
/** What an automatic step's line shows for its verdict. */
const MARK: Record<Verdict, string> = { pass: '✓', fail: '✗', skip: '–' };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

let finished = false;
const tail: string[] = [];

function setStatus(state: 'waiting' | 'connected' | 'gone', text: string): void {
  $('status').dataset.state = state;
  $('status-text').textContent = text;
}

function showTail(line: string): void {
  // The log line's own date and pid are dropped: the time of day is enough here.
  tail.push(line.replace(/^\d{4}-\d\d-\d\d (\d\d:\d\d:\d\d)\.\d+Z \[\d+\] /, '$1 '));
  while (tail.length > TAIL_LINES) tail.shift();
  $('tail').textContent = tail.join('\n');
}

/** A step's line, and what its controls do. */
class Row {
  readonly li = el('li', 'step');
  private readonly details = el('div', 'details');
  private readonly outcome = el('ul', 'outcome');
  private readonly note = el('input', 'note');
  private readonly problem = el('div', 'problem');
  private readonly badge = el('span', 'badge');
  private readonly verdicts: HTMLButtonElement[] = [];
  private choice: string | null = null;
  private text: HTMLInputElement | HTMLTextAreaElement | null = null;
  /** Set while a manual step waits for its answer: called once it is recorded. */
  private answered: (() => void) | null = null;
  recorded = false;
  verdict: Verdict | null = null;
  /** An automatic step's failed checks, for the list at the end. */
  failures: string[] = [];

  /** `notAsked`: what the line says of a manual step the run does not ask (--auto-only, --manual, the regression schedule). */
  constructor(readonly step: Step, index: number, readonly here: boolean, private readonly changed: () => void, notAsked: string | null = null) {
    const li = this.li;
    li.dataset.id = step.id;
    li.classList.add(step.kind);
    if (!here) li.classList.add('not-here');
    const gutter = el('div', 'gutter');
    if (step.kind === 'manual') {
      const hand = el('span', 'hand');
      hand.title = 'Do this step by hand';
      hand.innerHTML = HAND;
      gutter.append(hand);
    } else {
      gutter.append(el('span', 'mark'));
    }
    const body = el('div', 'body');
    const head = el('div', 'head');
    head.append(el('span', 'num', `${index + 1}`), el('span', 'title', step.title), this.badge);
    body.append(head, this.details);
    this.details.append(el('p', 'text', step.text));
    if (step.verify) this.details.append(el('p', 'verify', step.verify));
    this.details.append(this.outcome);
    if (step.kind === 'manual') {
      if (step.answer) this.details.append(this.answerBox(step.answer));
      this.note.type = 'text';
      this.note.placeholder = 'Note (optional)';
      const verdicts = el('div', 'verdicts');
      for (const verdict of ['pass', 'fail', 'skip'] as const) {
        const b = el('button', undefined, verdict === 'pass' ? 'Pass' : verdict === 'fail' ? 'Fail' : 'Skip');
        b.type = 'button';
        b.dataset.verdict = verdict;
        b.addEventListener('click', () => { void this.record(verdict); });
        this.verdicts.push(b);
        verdicts.append(b);
      }
      this.details.append(this.note, verdicts, this.problem);
    } else {
      // An automatic step is one line; its outcome opens with a click on it.
      head.addEventListener('click', () => li.classList.toggle('open'));
    }
    li.append(gutter, body);
    if (!here) {
      // A step that takes the focus says so (notAsked), as the run does not allow it (--allow-focus).
      this.badge.textContent = notAsked ?? (step.release ? 'release tests only (--release)' : 'not on this platform');
      this.badge.classList.add('here');
      this.recorded = true;
      li.classList.add('recorded');
    } else if (notAsked) {
      this.badge.textContent = notAsked;
      this.recorded = true;
      li.classList.add('recorded', 'not-run');
    }
    this.update();
  }

  private answerBox(answer: Answer): HTMLElement {
    const box = el('div', 'answer');
    if (answer.prompt) box.append(el('div', 'prompt', answer.prompt));
    if (answer.type === 'choice') {
      for (const option of answer.options) {
        const label = el('label');
        const radio = el('input');
        radio.type = 'radio';
        radio.name = `choice-${this.step.id}`;
        radio.value = option;
        radio.addEventListener('change', () => { this.choice = option; this.update(); });
        label.append(radio, ` ${option}`);
        box.append(label);
      }
    } else {
      const input = answer.multiline ? el('textarea') : el('input');
      if (input instanceof HTMLInputElement) input.type = 'text';
      input.addEventListener('input', () => this.update());
      this.text = input;
      box.append(input);
    }
    return box;
  }

  /** What a manual step's buttons may do now: only while the run waits for it. */
  update(): void {
    const answered = !this.step.answer || (this.step.answer.type === 'choice' ? this.choice !== null : !!this.text?.value.trim());
    for (const b of this.verdicts) {
      b.disabled = finished || this.recorded || !this.answered || (b.dataset.verdict !== 'skip' && !answered);
    }
  }

  /**
   * An automatic step run, and its verdict recorded from its own checks: skip when it does not apply here,
   * pass when every check passed, else fail with what failed.
   */
  async runAuto(): Promise<void> {
    this.li.classList.add('running');
    this.recorded = false;
    this.li.classList.remove('recorded', 'pass', 'fail', 'skip');
    this.badge.textContent = 'running';
    let outcome: Outcome;
    try {
      outcome = await invoke<Outcome>('harness_run_step', { id: this.step.id });
    } catch (e) {
      outcome = { commands: [], shots: [], checks: [0, 0], failures: [String(e)] };
    }
    this.showOutcome(outcome);
    this.li.classList.remove('running');
    const verdict: Verdict = outcome.notHere ? 'skip' : outcome.failures.length ? 'fail' : 'pass';
    this.failures = outcome.failures;
    const note = outcome.notHere ? `not here: ${outcome.notHere}` : outcome.failures.join('; ') || undefined;
    await this.store(verdict, { note });
  }

  /**
   * A manual step: shown open until it is answered (resolves then). Its commands run first: skipped by
   * itself where a `require` one says it does not apply, failed unasked where a check fails (the look
   * steps' frame: the System frame, or the look would be of the other). `rerun` false: they ran before the
   * restart the run was taken up after (the Mac's screen recording step forgets the permission in them).
   */
  async ask(rerun = true): Promise<void> {
    if (rerun && this.step.run?.length) {
      const outcome = await invoke<Outcome>('harness_run_step', { id: this.step.id }).catch((e: unknown) => ({ notHere: String(e) }) as Outcome);
      if (outcome.notHere) {
        await this.store('skip', { note: `not here: ${outcome.notHere}` });
        return;
      }
      if (outcome.failures?.length) {
        this.failures = outcome.failures;
        await this.store('fail', { note: `not asked: ${outcome.failures.join('; ')}` });
        return;
      }
    }
    this.li.classList.add('asking');
    await new Promise<void>((resolve) => {
      this.answered = resolve;
      this.update();
    });
    this.li.classList.remove('asking');
  }

  private showOutcome(o: Outcome): void {
    const items = o.commands.map((c) => {
      const li = el('li');
      const good = c.ok && c.expected !== false;
      li.append(el('span', good ? 'ok' : 'bad', good ? 'ok  ' : 'FAIL'), ` ${c.method} (${c.ms} ms)`);
      if (c.error) li.append(el('div', 'error', c.error));
      else if (c.expected === false) li.append(el('div', 'error', 'the result is not what was expected'));
      return li;
    });
    if (o.notHere) items.push(el('li', 'ok', `Not here, so skipped: ${o.notHere}`));
    const [ok, all] = o.checks;
    items.push(el('li', ok === all ? 'ok' : 'bad', `${ok} of ${all} automatic checks passed${o.shots.length ? `, ${o.shots.length} window capture(s)` : ''}`));
    this.outcome.replaceChildren(...items);
  }

  /** The user's answer to a manual step. */
  async record(verdict: Verdict): Promise<void> {
    if (this.recorded || !this.answered) return;
    for (const b of this.verdicts) b.disabled = true;
    this.problem.textContent = '';
    this.li.classList.add('answering');
    try {
      await this.store(verdict, {
        choice: this.choice ?? undefined,
        text: this.text?.value.trim() || undefined,
        note: this.note.value.trim() || undefined,
      });
      const done = this.answered;
      this.answered = null;
      done?.();
    } catch (e) {
      this.problem.textContent = String(e);
    }
    this.li.classList.remove('answering');
    this.update();
  }

  /** A manual step answered before the restart: its answer kept, not asked again. */
  keep(answer: KeptAnswer): void {
    const said = [answer.choice ?? answer.text, answer.note].filter(Boolean).join('; ');
    this.details.append(el('p', 'kept', `Answered before the restart: ${answer.verdict}${said ? ` (${said})` : ''}`));
    this.recorded = true;
    this.verdict = answer.verdict;
    this.badge.textContent = answer.verdict;
    this.badge.className = `badge ${answer.verdict}`;
    this.li.classList.add('recorded', 'kept', answer.verdict);
    this.update();
  }

  private async store(verdict: Verdict, answer: { choice?: string; text?: string; note?: string }): Promise<void> {
    await invoke('harness_record', { id: this.step.id, answer: { verdict, ...answer } });
    this.recorded = true;
    this.verdict = verdict;
    this.badge.textContent = this.step.kind === 'auto' ? MARK[verdict] : verdict;
    this.badge.className = `badge ${verdict}`;
    this.li.classList.add('recorded', verdict);
    this.changed();
  }
}

async function start(): Promise<void> {
  // A soak run (--soak) has a window of its own.
  const soak = await invoke<SoakStatus | null>('soak_init');
  if (soak) return runSoak(soak);
  // Heard from before the first question, so no change of Termpaper's between is missed.
  let heard = false;
  await listen<HarnessEvent>('harness-event', ({ payload }) => {
    const f = payload.fields;
    heard ||= payload.type.startsWith('termpaper.') && payload.type !== 'termpaper.log';
    switch (payload.type) {
      case 'termpaper.start': setStatus('waiting', `Starting Termpaper (pid ${String(f.pid)})`); break;
      case 'termpaper.connected': setStatus('connected', 'Termpaper connected'); break;
      case 'termpaper.hello': setStatus('connected', `Termpaper ${String(f.version)} connected (pid ${String(f.pid)})`); break;
      case 'termpaper.disconnected': setStatus('gone', 'Termpaper disconnected'); break;
      case 'termpaper.exited': setStatus('gone', `Termpaper exited (code ${String(f.code)})`); break;
      case 'termpaper.log': if (typeof f.line === 'string') showTail(f.line); break;
    }
  });
  const init = await invoke<Init>('harness_init');
  document.title = `Harness: ${init.check.title} (${init.platform})`;
  $('title').textContent = `${init.check.title} (${init.platform})`;
  $('title').title = init.check.description;
  const rows: Row[] = [];
  const progress = $('progress');
  const autos = () => rows.filter((r) => r.step.kind === 'auto' && r.here);
  const changed = () => {
    const done = autos().filter((r) => r.recorded).length;
    progress.textContent = `Running automatic checks: ${done} of ${autos().length}`;
  };
  init.check.steps.forEach((step, i) => {
    const row = new Row(step, i, init.here[i] ?? true, changed, init.notAsked[i] ?? null);
    const kept = init.resumed?.kept[i];
    if (kept) row.keep(kept);
    // The regression schedule's word on it, on hover.
    const schedule = init.regression[i];
    if (schedule) row.li.title = schedule;
    rows.push(row);
  });
  $('steps').replaceChildren(...rows.map((r) => r.li));
  changed();

  // What came before the page listened.
  if (!heard && init.connected) {
    setStatus('connected', init.hello ? `Termpaper ${String(init.hello.version)} connected (pid ${String(init.hello.pid)})` : 'Termpaper connected');
  }

  // Taken up after a restart: said so, with Start over (a click, then a second to confirm it).
  if (init.resumed) {
    const r = init.resumed;
    const keptCount = r.kept.filter(Boolean).length;
    const from = r.from === null ? '' : `, on from step ${r.from + 1}`;
    $('resumed').hidden = false;
    $('resumed-text').textContent = `Resumed after a restart${r.restarts > 1 ? ` (${r.restarts} times)` : ''}: ${keptCount} answer${keptCount === 1 ? '' : 's'} kept${from}`;
    const over = $<HTMLButtonElement>('start-over');
    let asked = false;
    over.addEventListener('click', () => {
      if (!asked) {
        asked = true;
        over.textContent = 'Discard the answers and start over';
        return;
      }
      over.disabled = true;
      $('resumed-text').textContent = 'Starting the check again from its first step...';
      invoke('harness_start_over').catch((e: unknown) => {
        over.disabled = false;
        $('resumed-text').textContent = `Start over failed: ${String(e)}`;
      });
    });
  }

  const finish = $<HTMLButtonElement>('finish');
  const banner = $('banner');
  const failures = $('failures');
  finish.hidden = true;

  /** Whether the run has asked for a hand: with none asked, no one need be at the window, and it finishes by itself. */
  let askedAHand = false;

  /** The run: every step in order, the automatic ones by themselves, a manual one waiting for its answer. */
  const runAll = async () => {
    for (const row of rows) {
      if (row.recorded) continue;
      for (const r of rows) r.li.classList.toggle('current', r === row);
      row.li.scrollIntoView({ block: 'nearest' });
      if (row.step.kind === 'auto') {
        await row.runAuto();
      } else {
        askedAHand = true;
        banner.hidden = false;
        banner.textContent = `Your turn: step ${rows.indexOf(row) + 1}, ${row.step.title}.`;
        // The step the run was cut short at, its commands run already: asked without them.
        await row.ask(!(init.resumed?.asked && init.resumed.from === rows.indexOf(row)));
        banner.hidden = true;
      }
    }
    for (const r of rows) r.li.classList.remove('current');
  };

  /** The end: what failed, each with Retry, and Finish. */
  const showEnd = () => {
    const failed = autos().filter((r) => r.verdict === 'fail');
    progress.textContent = failed.length
      ? `Automatic checks done: ${failed.length} of ${autos().length} failed`
      : `Automatic checks done: all ${autos().length} passed or did not apply`;
    failures.replaceChildren(...failed.map((r) => {
      const li = el('li');
      const retry = el('button', 'retry', 'Retry');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        retry.disabled = true;
        finish.disabled = true;
        r.runAuto().catch(() => undefined).finally(() => { finish.disabled = false; showEnd(); });
      });
      li.append(el('span', 'title', `${r.step.title}: `), el('span', 'error', r.failures.join('; ')), retry);
      return li;
    }));
    failures.hidden = failed.length === 0;
    finish.hidden = false;
  };

  /** The results written, Termpaper quit and the profile removed (lib.rs finish), then the harness closed. */
  const finishRun = () => {
    finish.disabled = true;
    banner.hidden = false;
    banner.textContent = 'Writing the results and quitting Termpaper...';
    invoke<string>('harness_finish')
      .then((dir) => {
        finished = true;
        document.body.classList.add('finished');
        for (const r of rows) r.update();
        banner.textContent = `Done. Results: ${dir}. Closing...`;
        setStatus('gone', 'Termpaper quit');
        // A moment to read where the results are, then the harness goes too.
        setTimeout(() => {
          invoke('harness_quit').catch((e: unknown) => { banner.textContent = `Done. Results: ${dir}. The harness did not close: ${String(e)}`; });
        }, 1500);
      })
      .catch((e: unknown) => { banner.textContent = `Finish failed, the window stays open: ${String(e)}`; finish.disabled = false; });
  };

  // Finish writes the results, quits Termpaper and closes the harness (finish.ts says what still holds
  // it back).
  let named = '';
  finish.addEventListener('click', () => {
    banner.hidden = false;
    const decision = decide({
      restarting: false,
      busy: rows.filter((r) => r.li.classList.contains('running') || r.li.classList.contains('answering')).map((r) => r.step.id),
      open: rows.filter((r) => !r.recorded).map((r) => r.step.id),
      named,
    });
    if (!decision.finish) {
      banner.textContent = decision.say;
      named = decision.named;
      return;
    }
    finishRun();
  });

  const scripted = init.fakeUser
    ? play(init.fakeUser, { rows: () => rows.map((r) => r.li), finish, picture: (name) => invoke('harness_picture', { name }) })
    : null;
  await runAll();
  showEnd();
  // No one need be at a run that asked for no hand (--auto-only, or no manual step enabled): it finishes
  // as Finish would. A scripted user presses Finish itself.
  if (init.autoOnly || (!init.fakeUser && !askedAHand)) finishRun();
  await scripted;
}

start().catch((e: unknown) => {
  $('banner').hidden = false;
  $('banner').textContent = `The harness did not start: ${String(e)}`;
});
