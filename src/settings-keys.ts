/**
 * Settings > Keyboard: Termpaper's own key bindings (keys/bindings.ts), each action with its list of keys, as
 * the owner laid it out:
 *
 *     <action> [↺] [+]
 *        [−] <key>
 *        ...
 *
 * − removes that key; + takes the next key pressed (Esc leaves it as it was) and adds it; ↺ puts back the
 * action's default keys once confirmed, and Reset all keys every action's. A key already Termpaper's elsewhere
 * is a clash: once confirmed it is moved here (removed there); a key programs commonly use (Ctrl+C, Ctrl+R, ...)
 * is added only once confirmed. The questions are Termpaper's own, under the row. Everything here is done from
 * the keyboard as with the mouse: each row's buttons are in the Tab order and the arrows' (settings-keynav.ts),
 * and a question takes the keyboard with its first answer.
 */
import { ACTIONS, activeActions, Bindings, chordNote, chordOf, onlyWithSelection, programUse, shownChord, type ActionDef, type ActionId, type KeyBindings } from './keys/bindings';
import { keyPlatform, type KeyPlatform } from './keys/clipboard-keys';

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

/** A row's parts: the action's row, its list of keys, and its ↺ and + buttons. */
interface Row {
  el: HTMLElement;
  list: HTMLElement;
  reset: HTMLButtonElement;
  add: HTMLButtonElement;
}

const labelOf = (id: ActionId) => ACTIONS.find((d) => d.id === id)!.label;

/** The section's rows, and what it asks. */
export class KeyboardSettings {
  private user: KeyBindings = {};
  private readonly rows = new Map<ActionId, Row>();
  private readonly resetAll: HTMLButtonElement;
  /** The question open, and where the keyboard goes back to when it is answered. */
  private question: { el: HTMLElement; back: () => HTMLElement | undefined } | null = null;
  private capturing: ActionId | null = null;

  constructor(section: HTMLElement, private readonly save: (bindings: KeyBindings) => void, private readonly platform: KeyPlatform = keyPlatform()) {
    const hint = document.createElement('div');
    hint.className = 'settings-hint';
    hint.textContent = '+ adds the next key you press (Esc leaves it as it was); − removes that key; ↺ puts back the '
      + "action's default keys. A key Termpaper uses for another action is moved here only once you confirm; a key "
      + 'programs commonly use is added only once you confirm. The keys that open Settings, Pane Settings and Window '
      + 'Sets only open them: Esc closes them.';
    section.appendChild(hint);
    for (const def of activeActions()) section.appendChild(this.row(def));
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'settings-key-reset-all';
    all.textContent = 'Reset all keys';
    all.addEventListener('click', () => this.ask((q) => all.after(q), 'Put back the default keys of every action?',
      ['Put back all the defaults', () => this.commit({})], () => this.rows.get(activeActions()[0]!.id)?.add));
    section.appendChild(all);
    this.resetAll = all;
    this.refresh();
  }

  /** The saved bindings, shown. */
  load(user: KeyBindings): void {
    this.user = { ...user };
    this.refresh();
  }

  private get bindings(): Bindings {
    return new Bindings(this.user, this.platform);
  }

  private button(text: string, cls: string, title: string): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `settings-key-button ${cls}`;
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', title);
    return b;
  }

  private row(def: ActionDef): HTMLElement {
    const el = document.createElement('div');
    el.className = 'settings-key-row';
    el.dataset.searchLabel = def.label;
    el.dataset.action = def.id;
    const head = document.createElement('div');
    head.className = 'settings-key-head';
    const label = document.createElement('span');
    label.className = 'settings-label';
    label.textContent = def.label;
    const reset = this.button('↺', 'settings-key-reset', `Put back the default keys: ${def.label}`);
    const add = this.button('+', 'settings-key-add', `Add a key: ${def.label}`);
    reset.addEventListener('click', () => this.askRevert(def.id));
    add.addEventListener('click', () => this.capture(def.id));
    add.addEventListener('keydown', (e) => this.captured(def.id, e), true);
    add.addEventListener('blur', () => { if (this.capturing === def.id) this.endCapture(); });
    head.append(label, reset, add);
    const list = document.createElement('div');
    list.className = 'settings-key-list';
    el.append(head, list);
    this.rows.set(def.id, { el, list, reset, add });
    return el;
  }

  /** Each row's keys as in force, each with its −; ↺ only where the keys are not the defaults. */
  private refresh(): void {
    const b = this.bindings;
    for (const def of activeActions()) {
      const row = this.rows.get(def.id)!;
      const chords = b.chords(def.id);
      const lines: HTMLElement[] = chords.map((chord) => {
        const line = document.createElement('div');
        line.className = 'settings-key-binding';
        line.dataset.chord = chord;
        const remove = this.button('−', 'settings-key-remove', `Remove ${shownChord(chord)}: ${def.label}`);
        remove.addEventListener('click', () => this.remove(def.id, chord));
        const text = document.createElement('span');
        text.className = 'settings-key-chord';
        text.textContent = shownChord(chord);
        line.append(remove, text);
        const note = chordNote(def.id, chord);
        if (note) {
          const n = document.createElement('span');
          n.className = 'settings-key-chord-note';
          n.textContent = note;
          line.appendChild(n);
        }
        return line;
      });
      // Said of the defaults where their chords do not say it all (the number pad's keys, a chord of arrows).
      const note = !b.changed(def.id) ? def.defaultNote?.(this.platform) : '';
      if (note) {
        const n = document.createElement('div');
        n.className = 'settings-key-note';
        n.textContent = note;
        lines.push(n);
      }
      if (lines.length === 0) {
        const none = document.createElement('div');
        none.className = 'settings-key-none';
        none.textContent = 'None';
        lines.push(none);
      }
      row.list.replaceChildren(...lines);
      row.reset.disabled = !b.changed(def.id);
      if (this.capturing !== def.id) row.add.textContent = '+';
    }
    this.resetAll.disabled = Object.keys(this.user).length === 0;
  }

  /** `chord` taken from `id`'s keys; the keyboard to the next key's −, else the one before, else to +. */
  private remove(id: ActionId, chord: string): void {
    this.closeQuestion();
    const at = this.bindings.chords(id).indexOf(chord);
    this.commit(this.bindings.removed(id, chord));
    const row = this.rows.get(id)!;
    const removes = [...row.list.querySelectorAll<HTMLButtonElement>('.settings-key-remove')];
    (removes[Math.min(at, removes.length - 1)] ?? row.add).focus();
  }

  /** ↺: asks, then puts back `id`'s default keys. */
  private askRevert(id: ActionId): void {
    const row = this.rows.get(id)!;
    const defaults = this.bindings.defaults(id).map(shownChord).join(', ') || 'none';
    this.ask((q) => row.el.appendChild(q), `Put back the default keys of ${labelOf(id)} (${defaults})?`,
      ['Put back the defaults', () => this.commit(this.bindings.reverted(id))], () => row.add);
  }

  private capture(id: ActionId): void {
    this.closeQuestion();
    if (this.capturing && this.capturing !== id) this.endCapture();
    this.capturing = id;
    const row = this.rows.get(id)!;
    row.add.textContent = 'Press a key…';
    row.add.classList.add('settings-key-capturing');
    row.add.focus();
  }

  private endCapture(): void {
    const id = this.capturing;
    this.capturing = null;
    if (!id) return;
    const row = this.rows.get(id)!;
    row.add.classList.remove('settings-key-capturing');
    row.add.textContent = '+';
  }

  /** A key pressed on a row's + while it waits for one: Esc leaves it, Tab moves on, any other is taken. */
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
   * `chord` added to `id`'s keys: at once where it clashes with nothing; else a question. Two of Termpaper's
   * own actions never share a key: confirmed, it is moved from the other one, else nothing changes. A key
   * programs use is added only when confirmed (not Copy's Ctrl+C, which copies only while text is selected).
   * @internal Public for its tests.
   */
  propose(id: ActionId, chord: string): void {
    const b = this.bindings;
    if (b.chords(id).includes(chord)) return;
    const row = this.rows.get(id)!;
    const back = () => row.add;
    const holder = b.holder(chord, id);
    if (holder) {
      this.ask((q) => row.el.appendChild(q), `${shownChord(chord)} is already ${labelOf(holder)}. A key does one thing: remove it from ${labelOf(holder)} to add it here.`,
        [`Remove from ${labelOf(holder)} and add here`, () => this.commit(b.moved(chord, holder, id))], back);
      return;
    }
    const use = onlyWithSelection(id, chord) ? null : programClash(chord);
    if (use) {
      this.ask((q) => row.el.appendChild(q), `Programs commonly use ${shownChord(chord)}: it ${use}. Bound here, no program in a pane gets it.`,
        ['Keep it for Termpaper', () => this.commit(b.added(id, chord))], back);
      return;
    }
    this.commit(b.added(id, chord));
  }

  /**
   * A question, put in by `place` (at the end of a row, so a search shows it with the row; after Reset all
   * keys): its text, its one answer, and Cancel; the answer takes the keyboard, and when answered the keyboard
   * goes to `back`. Esc answers Cancel, and goes no further (Settings stays open).
   */
  private ask(place: (q: HTMLElement) => void, text: string, [yes, act]: [string, () => void], back: () => HTMLElement | undefined): void {
    this.closeQuestion();
    const q = document.createElement('div');
    q.className = 'settings-key-clash';
    q.setAttribute('role', 'alertdialog');
    const p = document.createElement('div');
    p.className = 'settings-key-clash-text';
    p.textContent = text;
    q.setAttribute('aria-label', text);
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'settings-key-clash-yes';
    ok.textContent = yes;
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'settings-key-clash-no';
    cancel.textContent = 'Cancel';
    ok.addEventListener('click', () => { this.closeQuestion(); act(); back()?.focus(); });
    cancel.addEventListener('click', () => { this.closeQuestion(); back()?.focus(); });
    q.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancel.click();
    });
    q.append(p, ok, cancel);
    place(q);
    this.question = { el: q, back };
    ok.focus();
  }

  /**
   * Esc in Settings: a question open is answered Cancel, a + waiting for its key is left as it was; true
   * when it was one of them (Settings stays open).
   */
  escape(): boolean {
    if (this.question) {
      const { back } = this.question;
      this.closeQuestion();
      back()?.focus();
      return true;
    }
    if (this.capturing) {
      this.endCapture();
      return true;
    }
    return false;
  }

  private closeQuestion(): void {
    this.question?.el.remove();
    this.question = null;
  }

  private commit(next: KeyBindings): void {
    this.user = next;
    this.refresh();
    this.save({ ...next });
  }
}
