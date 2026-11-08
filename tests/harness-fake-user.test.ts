import { describe, expect, it } from 'vitest';
import { answerFor, play, type FakeUser } from '../harness/ui/fake-user';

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

  it('runs an auto step, answers each step with its controls, then finishes', async () => {
    document.body.innerHTML = `
      <ol>
        <li class="step" data-id="echo"><button class="run"></button><input class="note">
          <button data-verdict="pass"></button><button data-verdict="skip"></button></li>
        <li class="step" data-id="look"><div class="answer"><input type="radio" value="Right"><input type="radio" value="Wrong"></div>
          <input class="note"><button data-verdict="pass"></button></li>
        <li class="step recorded" data-id="mac-only"><button class="run"></button></li>
      </ol>
      <button id="finish"></button>`;
    const rows = [...document.querySelectorAll<HTMLElement>('li')];
    const done: string[] = [];
    rows[0]!.querySelector('button.run')!.addEventListener('click', () => { done.push('run echo'); rows[0]!.classList.add('ran'); });
    rows[2]!.querySelector('button.run')!.addEventListener('click', () => done.push('run mac-only'));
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
    let exited = false;
    await play({ ...user, delayMs: 0 }, { rows: () => rows, finish, exit: async () => { exited = true; }, picture: async () => {} });
    expect(done).toEqual(['run echo', 'echo pass scripted', 'look pass Wrong scripted', 'finish']);
    expect(exited).toBe(true);
  });
});
