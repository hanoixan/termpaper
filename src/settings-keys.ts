/**
 * Settings > Keyboard: Termpaper's own key bindings (keys/bindings.ts), each changed, unbound or put back to
 * its default, and all of them back at once. A key already Termpaper's elsewhere is a clash the user resolves
 * by unbinding it there; a key programs commonly use (Ctrl+C, Ctrl+R, ...) is kept only once confirmed. The
 * editor says which. Everything here is done from the keyboard as with the mouse: each row's buttons are in
 * the Tab order, Change takes the next key pressed (Esc leaves it as it was), and a clash's question takes
 * the keyboard with its first answer.
 */
import { ACTIONS, Bindings, chordOf, programUse, shownChord, type ActionDef, type ActionId, type KeyBindings } from './keys/bindings';
import { keyPlatform } from './keys/clipboard-keys';

/**
 * What a program does with `chord` that binding it would take away, or null.
 * @internal Exported for its tests.
 */
export function programClash(chord: string): string | null {
  const listed = programUse(chord);
  if (listed) return listed;
  const parts = chord.split('+');
  const key = parts[parts.length - 1]!;
  const mods = parts.slice(0, -1);
  // A key typed as it is (or with Shift): every program's input.
  if (mods.every((m) => m === 'Shift') && (key.length === 1 || key === 'Space' || ['Comma', 'Period', 'Slash', 'Semicolon', 'Quote', 'BracketLeft', 'BracketRight', 'Backslash', 'Minus', 'Equal', 'Backquote'].includes(key))) {
    return 'types a character';
  }
  if (mods.length === 0 && /^F([1-9]|1[0-2])$/.test(key)) return "is a program's function key";
  return null;
}

/** The section's rows, and what it asks. */
export class KeyboardSettings {
  private user: KeyBindings = {};
  private readonly rows = new Map<ActionId, { chords: HTMLElement; change: HTMLButtonElement; unbind: HTMLButtonElement; reset: HTMLButtonElement }>();
  private question: HTMLElement | null = null;
  private capturing: ActionId | null = null;
  private readonly mac = keyPlatform() === 'mac';

  constructor(private readonly section: HTMLElement, private readonly save: (bindings: KeyBindings) => void) {
    const hint = document.createElement('div');
    hint.className = 'settings-hint';
    hint.textContent = 'Change takes the next key you press (Esc leaves it as it was). A key Termpaper already uses elsewhere '
      + 'must be unbound there first; a key programs commonly use is kept only once you confirm. The keys that open Settings, '
      + 'Pane Settings and Window Sets only open them: Esc closes them.';
    section.appendChild(hint);
    for (const def of ACTIONS) section.appendChild(this.row(def));
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'settings-key-reset-all';
    all.textContent = 'Reset all keys';
    all.addEventListener('click', () => this.commit({}));
    section.appendChild(all);
  }

  /** The saved bindings, shown. */
  load(user: KeyBindings): void {
    this.user = { ...user };
    this.refresh();
  }

  private get bindings(): Bindings {
    return new Bindings(this.user, this.mac);
  }

  private row(def: ActionDef): HTMLElement {
    const row = document.createElement('div');
    row.className = 'settings-row settings-key-row';
    row.dataset.searchLabel = def.label;
    row.dataset.action = def.id;
    const label = document.createElement('span');
    label.className = 'settings-label';
    label.textContent = def.label;
    const chords = document.createElement('span');
    chords.className = 'settings-key-chords';
    const button = (text: string, cls: string, title: string) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `settings-key-button ${cls}`;
      b.textContent = text;
      b.setAttribute('aria-label', `${title}: ${def.label}`);
      return b;
    };
    const change = button('Change', 'settings-key-change', 'Change the key');
    const unbind = button('Unbind', 'settings-key-unbind', 'Unbind the key');
    const reset = button('Default', 'settings-key-reset', 'Put back the default key');
    change.addEventListener('click', () => this.capture(def.id));
    change.addEventListener('keydown', (e) => this.captured(def.id, e), true);
    change.addEventListener('blur', () => { if (this.capturing === def.id) this.endCapture(); });
    unbind.addEventListener('click', () => this.commit({ ...this.user, [def.id]: [] }));
    reset.addEventListener('click', () => {
      const next = { ...this.user };
      delete next[def.id];
      this.commit(next);
    });
    row.append(label, chords, change, unbind, reset);
    this.rows.set(def.id, { chords, change, unbind, reset });
    return row;
  }

  /** Each row's keys as in force, and whether it can be unbound or put back. */
  private refresh(): void {
    const b = this.bindings;
    for (const def of ACTIONS) {
      const row = this.rows.get(def.id)!;
      const chords = b.chords(def.id);
      const note = !b.changed(def.id) ? def.defaultNote?.(this.mac) : '';
      const text = chords.map(shownChord).join(', ');
      row.chords.textContent = [text, note].filter(Boolean).join(', ') || 'None';
      row.chords.classList.toggle('settings-key-none', chords.length === 0 && !note);
      row.unbind.disabled = chords.length === 0 && b.changed(def.id);
      row.reset.disabled = !b.changed(def.id);
      if (this.capturing !== def.id) row.change.textContent = 'Change';
    }
  }

  private capture(id: ActionId): void {
    this.closeQuestion();
    if (this.capturing && this.capturing !== id) this.endCapture();
    this.capturing = id;
    const row = this.rows.get(id)!;
    row.change.textContent = 'Press a key…';
    row.change.classList.add('settings-key-capturing');
    row.change.focus();
  }

  private endCapture(): void {
    const id = this.capturing;
    this.capturing = null;
    if (!id) return;
    const row = this.rows.get(id)!;
    row.change.classList.remove('settings-key-capturing');
    row.change.textContent = 'Change';
  }

  /** A key pressed on a row's Change while it waits for one: Esc leaves it, Tab moves on, any other is taken. */
  private captured(id: ActionId, e: KeyboardEvent): void {
    if (this.capturing !== id) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.endCapture();
      return;
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      this.endCapture();
      return;
    }
    const chord = chordOf(e);
    // A modifier alone: the key is still to come.
    if (chord === null) return;
    e.preventDefault();
    e.stopPropagation();
    this.endCapture();
    this.propose(id, chord);
  }

  /**
   * `chord` for `id`: set at once where it clashes with nothing; else a question. Two of Termpaper's own
   * actions never share a key: the other must be unbound (Unbind there), or the change is left. A key
   * programs use is kept for Termpaper only when confirmed.
   * @internal Public for its tests.
   */
  propose(id: ActionId, chord: string): void {
    const b = this.bindings;
    if (b.chords(id).length === 1 && b.chords(id)[0] === chord) return;
    const holder = b.holder(chord, id);
    const label = (a: ActionId) => ACTIONS.find((d) => d.id === a)!.label;
    if (holder) {
      this.ask(id, `${shownChord(chord)} is already ${label(holder)}. A key does one thing: unbind it from ${label(holder)} to use it here.`,
        [`Unbind from ${label(holder)} and use here`, () => {
          const next = { ...this.user, [holder]: b.chords(holder).filter((c) => c !== chord), [id]: [chord] };
          this.commit(next);
        }]);
      return;
    }
    const use = programClash(chord);
    if (use) {
      this.ask(id, `Programs commonly use ${shownChord(chord)}: it ${use}. Bound here, no program in a pane gets it.`,
        ['Keep it for Termpaper', () => this.commit({ ...this.user, [id]: [chord] })]);
      return;
    }
    this.commit({ ...this.user, [id]: [chord] });
  }

  /** A question under `id`'s row: its text, its one answer, and Cancel; the answer takes the keyboard. */
  private ask(id: ActionId, text: string, [yes, act]: [string, () => void]): void {
    this.closeQuestion();
    const row = this.section.querySelector<HTMLElement>(`.settings-key-row[data-action="${id}"]`)!;
    const q = document.createElement('div');
    q.className = 'settings-key-clash';
    q.setAttribute('role', 'alertdialog');
    const p = document.createElement('div');
    p.className = 'settings-key-clash-text';
    p.textContent = text;
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'settings-key-clash-yes';
    ok.textContent = yes;
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'settings-key-clash-no';
    cancel.textContent = 'Cancel';
    ok.addEventListener('click', () => { this.closeQuestion(); act(); this.rows.get(id)?.change.focus(); });
    cancel.addEventListener('click', () => { this.closeQuestion(); this.rows.get(id)?.change.focus(); });
    // Esc answers Cancel, and goes no further (Settings stays open).
    q.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancel.click();
    });
    q.append(p, ok, cancel);
    row.after(q);
    this.question = q;
    ok.focus();
  }

  /**
   * Esc in Settings: a question open is answered Cancel, a Change waiting for its key is left as it was; true
   * when it was one of them (Settings stays open).
   */
  escape(): boolean {
    if (this.question) {
      const id = this.question.previousElementSibling?.getAttribute('data-action') as ActionId | null;
      this.closeQuestion();
      if (id) this.rows.get(id)?.change.focus();
      return true;
    }
    if (this.capturing) {
      this.endCapture();
      return true;
    }
    return false;
  }

  private closeQuestion(): void {
    this.question?.remove();
    this.question = null;
  }

  private commit(next: KeyBindings): void {
    this.user = next;
    this.refresh();
    this.save({ ...next });
  }
}
