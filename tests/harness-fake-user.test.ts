import { describe, expect, it } from 'vitest';
import { answerFor, play, type FakeUser } from '../harness/ui/fake-user';
import { decide } from '../harness/ui/finish';

describe("the harness's scripted user", () => {
  const user: FakeUser = {
    default: { verdict: 'pass', note: 'scripted' },
    steps: { look: { choice: 'Wrong' }, type: { verdict: 'skip', text: 'nothing' } },
  };

  it('answers from its own entry over the default, and passes by default', () => {
    expect(answerFor(user, 'echo', null, false)).toEqual({ verdict: 'pass', choice: undefined, text: undefined, note: 'scripted' });
    expect(answerFor(user, 'type', null, true)).toEqual({ verdict: 'skip', choice: undefined, text: 'nothing', note: 'scripted' });
    expect(answerFor({}, 'x', null, false).verdict).toBe('pass');
  });

  it("picks the choice given if the step has it, else the step's first option, and writes a text when asked", () => {
    expect(answerFor(user, 'look', ['Right', 'Wrong'], false).choice).toBe('Wrong');
    expect(answerFor(user, 'look', ['Fine', 'Off'], false).choice).toBe('Fine');
    expect(answerFor(user, 'other', null, true).text).toBe('(scripted user)');
  });

  it('leaves the automatic steps to the run, answers each manual step as it is asked, then finishes', async () => {
    document.body.innerHTML = `
      <ol>
        <li class="step auto" data-id="echo"></li>
        <li class="step manual" data-id="look"><div class="answer"><input type="radio" value="Right"><input type="radio" value="Wrong"></div>
          <input class="note"><button data-verdict="pass"></button></li>
        <li class="step manual recorded" data-id="mac-only"><button data-verdict="pass"></button></li>
      </ol>
      <button id="finish" hidden></button>`;
    const rows = [...document.querySelectorAll<HTMLElement>('li')];
    const done: string[] = [];
    for (const row of rows) {
      for (const b of row.querySelectorAll<HTMLButtonElement>('[data-verdict]')) {
        b.addEventListener('click', () => {
          const checked = row.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value;
          done.push(`${row.dataset.id} ${b.dataset.verdict}${checked ? ` ${checked}` : ''} ${row.querySelector<HTMLInputElement>('input.note')?.value}`);
          row.classList.add('recorded');
        });
      }
    }
    const finish = document.getElementById('finish') as HTMLButtonElement;
    finish.addEventListener('click', () => { done.push('finish'); document.body.classList.add('finished'); });
    const playing = play({ ...user, delayMs: 0 }, { rows: () => rows, finish, picture: async () => {} });
    // The run: the automatic step done by itself, then the manual one asked, then Finish offered.
    await new Promise((r) => setTimeout(r, 150));
    rows[0]!.classList.add('recorded');
    await new Promise((r) => setTimeout(r, 150));
    expect(done).toEqual([]);
    rows[1]!.classList.add('asking');
    await new Promise((r) => setTimeout(r, 150));
    finish.hidden = false;
    await playing;
    expect(done).toEqual(['look pass Wrong scripted', 'finish']);
  });
});

describe("the harness's Finish", () => {
  const idle = { restarting: false, busy: [], open: [], named: '' };

  it('finishes at once when nothing is pending', () => {
    expect(decide(idle)).toEqual({ finish: true });
  });

  it('waits for a restart, a step running or an answer being taken, and says so', () => {
    expect(decide({ ...idle, restarting: true })).toMatchObject({ finish: false, say: expect.stringContaining('restarting') });
    expect(decide({ ...idle, busy: ['echo'], open: ['echo'] })).toMatchObject({ finish: false, say: expect.stringContaining('Still in progress: echo') });
  });

  it('names the steps not answered, and finishes at a second press with the same ones open', () => {
    const first = decide({ ...idle, open: ['type', 'look'] });
    expect(first).toEqual({ finish: false, say: expect.stringContaining('Not answered yet: type, look'), named: 'type, look' });
    expect(decide({ ...idle, open: ['type', 'look'], named: 'type, look' })).toEqual({ finish: true });
    // Another step left open since is named again.
    expect(decide({ ...idle, open: ['type'], named: 'type, look' })).toMatchObject({ finish: false, named: 'type' });
  });
});
