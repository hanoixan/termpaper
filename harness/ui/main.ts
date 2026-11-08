/**
 * The harness's window (harness/src-tauri/src/lib.rs): the check list, a row per step. An auto step has
 * a run button on its left: the harness runs its commands, shows how each went, and the user verifies.
 * A manual step has a hand there instead: the user does it. Either may ask for a choice or a text, and
 * each ends with the user's verdict (pass, fail or skip) and a note. With --fake-user a scripted user
 * (fake-user.ts) works through the list the same way, through the same buttons.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { play, type FakeUser } from './fake-user';
import { decide } from './finish';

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
}

interface Init {
  check: { name: string; title: string; description: string; steps: Step[] };
  platform: string;
  here: boolean[];
  runDir: string;
  connected: boolean;
  hello: { pid?: number; version?: string } | null;
  fakeUser: FakeUser | null;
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

const HAND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 7.5V20a4 4 0 0 1-4 4h-5.3a4 4 0 0 1-2.9-1.2L1.3 15.1l1.3-1.3a1.6 1.6 0 0 1 2.1-.2L8 15.9V4.5a1.5 1.5 0 0 1 3 0V11h1V2.5a1.5 1.5 0 0 1 3 0V11h1V3.5a1.5 1.5 0 0 1 3 0V11h1V7.5a1.5 1.5 0 0 1 3 0z"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/></svg>';
/** How many of Termpaper's log lines the footer shows. */
const TAIL_LINES = 6;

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

/** A step's row, and what its controls do. */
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
  private runButton: HTMLButtonElement | null = null;
  ran = false;
  recorded = false;

  constructor(readonly step: Step, index: number, readonly here: boolean, private readonly changed: () => void) {
    const li = this.li;
    li.dataset.id = step.id;
    li.classList.add(step.kind);
    if (!here) li.classList.add('not-here');
    const gutter = el('div', 'gutter');
    if (step.kind === 'auto') {
      const run = el('button', 'run');
      run.type = 'button';
      run.title = 'Run this step';
      run.innerHTML = PLAY;
      run.addEventListener('click', () => { void this.run(); });
      this.runButton = run;
      gutter.append(run);
    } else {
      const hand = el('span', 'hand');
      hand.title = 'Do this step by hand';
      hand.innerHTML = HAND;
      gutter.append(hand);
    }
    const body = el('div', 'body');
    const head = el('div', 'head');
    head.append(el('span', 'num', `${index + 1}`), el('span', 'title', step.title), this.badge);
    body.append(head, this.details);
    this.details.append(el('p', 'text', step.text));
    if (step.verify) this.details.append(el('p', 'verify', step.verify));
    this.details.append(this.outcome);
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
    li.append(gutter, body);
    if (!here) {
      this.badge.textContent = 'not on this platform';
      this.badge.classList.add('here');
      this.recorded = true;
      li.classList.add('recorded');
      if (this.runButton) this.runButton.disabled = true;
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

  /** What the verdict buttons may do now. */
  update(): void {
    const waiting = this.step.kind === 'auto' && !this.ran;
    const answered = !this.step.answer || (this.step.answer.type === 'choice' ? this.choice !== null : !!this.text?.value.trim());
    for (const b of this.verdicts) {
      // Skip is always there; pass and fail once the step has run and has its answer.
      b.disabled = finished || this.recorded || (b.dataset.verdict !== 'skip' && (waiting || !answered));
    }
    if (this.runButton) this.runButton.disabled = finished || this.recorded || !this.here;
  }

  async run(): Promise<void> {
    if (!this.runButton || this.runButton.disabled) return;
    this.runButton.disabled = true;
    this.li.classList.add('running');
    this.outcome.replaceChildren(el('li', undefined, 'Running...'));
    try {
      const outcome = await invoke<Outcome>('harness_run_step', { id: this.step.id });
      this.showOutcome(outcome);
      if (outcome.notHere) {
        this.note.value = `not here: ${outcome.notHere}`;
        this.ran = true;
        await this.record('skip');
      }
    } catch (e) {
      this.outcome.replaceChildren(el('li', 'error', String(e)));
    } finally {
      this.ran = true;
      this.li.classList.remove('running');
      this.li.classList.add('ran');
      this.runButton.disabled = false;
      this.update();
    }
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
    const [ok, all] = o.checks;
    if (o.notHere) items.push(el('li', 'ok', `Not here, so skipped: ${o.notHere}`));
    items.push(el('li', ok === all ? 'ok' : 'bad', `${ok} of ${all} automatic checks passed${o.shots.length ? `, ${o.shots.length} window capture(s)` : ''}`));
    this.outcome.replaceChildren(...items);
  }

  async record(verdict: 'pass' | 'fail' | 'skip'): Promise<void> {
    if (this.recorded) return;
    for (const b of this.verdicts) b.disabled = true;
    this.problem.textContent = '';
    this.li.classList.add('answering');
    const answer = {
      verdict,
      choice: this.choice ?? undefined,
      text: this.text?.value.trim() || undefined,
      note: this.note.value.trim() || undefined,
    };
    try {
      await invoke('harness_record', { id: this.step.id, answer });
      this.recorded = true;
      this.badge.textContent = verdict;
      this.badge.classList.add(verdict);
      this.li.classList.add('recorded');
      this.changed();
    } catch (e) {
      this.problem.textContent = String(e);
    }
    this.li.classList.remove('answering');
    this.update();
  }
}

async function start(): Promise<void> {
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
  const changed = () => {
    const current = rows.find((r) => !r.recorded);
    for (const r of rows) r.li.classList.toggle('current', r === current);
    const done = rows.filter((r) => r.recorded && r.here).length;
    $('progress').textContent = `${done} / ${rows.filter((r) => r.here).length}`;
    current?.li.scrollIntoView({ block: 'nearest' });
  };
  init.check.steps.forEach((step, i) => rows.push(new Row(step, i, init.here[i] ?? true, changed)));
  $('steps').replaceChildren(...rows.map((r) => r.li));
  changed();

  // What came before the page listened.
  if (!heard && init.connected) {
    setStatus('connected', init.hello ? `Termpaper ${String(init.hello.version)} connected (pid ${String(init.hello.pid)})` : 'Termpaper connected');
  }

  const restart = $<HTMLButtonElement>('restart');
  let restarting = false;
  restart.addEventListener('click', () => {
    restart.disabled = true;
    restarting = true;
    setStatus('waiting', 'Restarting Termpaper');
    invoke('harness_restart')
      .catch((e: unknown) => setStatus('gone', `Restart failed: ${String(e)}`))
      .finally(() => { restarting = false; restart.disabled = finished; });
  });

  const finish = $<HTMLButtonElement>('finish');
  const banner = $('banner');
  // Finish writes the results, quits Termpaper and closes the harness. What is still pending is said
  // first (finish.ts): a restart, a step running or an answer being taken holds it back; steps not
  // answered take a second press.
  let named = '';
  finish.addEventListener('click', () => {
    banner.hidden = false;
    const decision = decide({
      restarting,
      busy: rows.filter((r) => r.li.classList.contains('running') || r.li.classList.contains('answering')).map((r) => r.step.id),
      open: rows.filter((r) => !r.recorded).map((r) => r.step.id),
      named,
    });
    if (!decision.finish) {
      banner.textContent = decision.say;
      named = decision.named;
      return;
    }
    finish.disabled = true;
    restart.disabled = true;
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
  });

  if (init.fakeUser) {
    banner.hidden = false;
    banner.textContent = 'A scripted user is answering this check list (--fake-user).';
    await play(init.fakeUser, {
      rows: () => rows.map((r) => r.li),
      finish,
      picture: (name) => invoke('harness_picture', { name }),
    });
  }
}

start().catch((e: unknown) => {
  $('banner').hidden = false;
  $('banner').textContent = `The harness did not start: ${String(e)}`;
});
