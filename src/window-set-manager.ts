/**
 * The window set manager, opened by the title bar's window sets button: the window sets saved, in a list
 * that scrolls, with New, Update and Auto-update above it (window-sets.ts).
 *
 * - A set is selected by a click (or the arrow keys); a double click (or Enter) loads it. The set this
 *   window is in is selected when the manager opens.
 * - Each set's X, shown while the mouse is over it, asks first, then deletes it: its windows open now
 *   become free ones.
 * - New lists the windows open now, each with a box (and one above them all for all or none), and a
 *   name, a new one by default (`defaultSetName`); Create makes the set of the windows checked.
 * - Update writes the selected set's windows open now to its file; Auto-update (on for a new set) writes
 *   each change of them as it happens.
 *
 * Escape closes it (from New or the question before a deletion, back to the list first), as does a press
 * outside it.
 */
import { isValidPresetName, timeAgo } from './layout';
import { DELETE_ICON } from './icons';
import { defaultSetName } from './window-sets';
import type { OpenWindow, SetSummary } from './window-sets';
import { log } from './log';

/** What the manager does, and what it shows. */
export interface ManagerActions {
  list(): Promise<SetSummary[]>;
  /** The set this window is in (null: a free window). */
  currentSet(): string | null;
  /** The windows open now; this one is `thisWindow`. */
  windows(): Promise<OpenWindow[]>;
  /** The names of the files in the sets' folder (sets or not): a new set's default name is none of them. */
  taken(): Promise<string[]>;
  thisWindow: string;
  create(name: string, labels: string[]): Promise<void>;
  update(name: string): Promise<void>;
  setAutoUpdate(name: string, on: boolean): Promise<void>;
  remove(name: string): Promise<void>;
  load(name: string): Promise<void>;
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

export class WindowSetManager {
  private overlay: HTMLDivElement | null = null;
  private dialog: HTMLDivElement | null = null;
  private sets: SetSummary[] = [];
  private selected: string | null = null;
  /** What Escape does now: back to the list from New or a question, else close. */
  private back: (() => void) | null = null;
  /**
   * Which view the manager last moved to: each move (the list, New, a question, closing) takes the next
   * number, and a view whose answer comes after a later move is not shown. Without it, the folder
   * watcher's refresh (a set just deleted) could draw the list over New pressed while it was listing.
   */
  private view = 0;
  /**
   * The list shown now, changed in place to `sets`: its rows, Update and Auto-update stay the same elements,
   * and the keyboard where it is. A set's file changes at each save of an auto-updated set's window: drawn
   * anew, a click pressed on the old Auto-update box and released on the new one was lost.
   */
  private fillList: ((sets: SetSummary[]) => void) | null = null;
  /** What had the keyboard when the manager opened: it gets it back when it closes. */
  private returnFocus: Element | null = null;

  constructor(private readonly actions: ManagerActions) {}

  get isOpen(): boolean {
    return this.overlay !== null;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open().catch((e) => log.warn('window-set', 'Could not open the window set manager:', e));
  }

  /** The Open Window Sets key: opens it; open already, it keeps the keyboard where it is (Escape closes it). */
  openOnly(): void {
    if (!this.isOpen) this.open().catch((e) => log.warn('window-set', 'Could not open the window set manager:', e));
  }

  async open(): Promise<void> {
    if (this.isOpen) return;
    const active = document.activeElement;
    this.returnFocus = active && active !== document.body ? active : null;
    const overlay = document.createElement('div');
    overlay.className = 'wsm-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'wsm-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Window sets');
    dialog.tabIndex = -1;
    overlay.appendChild(dialog);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) this.close();
    });
    overlay.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (this.back) this.back();
      else this.close();
    });
    overlay.addEventListener('keyup', (e) => e.stopPropagation());
    this.overlay = overlay;
    this.dialog = dialog;
    document.body.appendChild(overlay);
    this.selected = this.actions.currentSet();
    await this.showList();
  }

  close(): void {
    this.view++;
    this.overlay?.remove();
    this.overlay = null;
    this.dialog = null;
    this.back = null;
    this.fillList = null;
    const back = this.returnFocus;
    this.returnFocus = null;
    if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
  }

  /** The list again (a set changed on disk, from another window or by hand), as it was shown. */
  async refresh(): Promise<void> {
    if (!this.dialog?.querySelector('.wsm-list')) return;
    // Not a move of its own: it redraws the list only if nothing else was shown meanwhile.
    const at = this.view;
    const sets = await this.actions.list();
    if (at !== this.view || !this.dialog?.querySelector('.wsm-list')) return;
    if (this.fillList) this.fillList(sets);
    else this.showListOf(sets);
  }

  private heading(text: string, closeButton: boolean): HTMLElement {
    const head = document.createElement('div');
    head.className = 'wsm-head';
    const title = document.createElement('span');
    title.className = 'wsm-title';
    title.textContent = text;
    head.appendChild(title);
    if (closeButton) {
      const x = document.createElement('button');
      x.className = 'wsm-close';
      x.textContent = '×';
      x.title = 'Close';
      x.addEventListener('click', () => this.close());
      head.appendChild(x);
    }
    return head;
  }

  private button(text: string, onClick: () => void, cls = 'wsm-button'): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  /** The sets, New, Update and Auto-update. */
  private async showList(): Promise<void> {
    const at = ++this.view;
    const sets = await this.actions.list();
    if (at === this.view) this.showListOf(sets);
  }

  /** Back to the list (from New or a question). */
  private toList(): void {
    this.showList().catch((e) => log.warn('window-set', 'Could not list the window sets:', e));
  }

  private showListOf(sets: SetSummary[]): void {
    const dialog = this.dialog;
    if (!dialog) return;
    this.back = null;
    const chosen = () => this.sets.find((s) => s.name === this.selected) ?? null;

    const actions = document.createElement('div');
    actions.className = 'wsm-actions';
    const make = this.button('New', () => { this.showNew().catch((e) => log.warn('window-set', 'Could not list the windows:', e)); });
    const update = this.button('Update', () => {
      const set = chosen();
      if (set) this.actions.update(set.name).catch((e) => log.warn('window-set', 'Could not update a window set:', e));
    });
    const auto = document.createElement('label');
    auto.className = 'wsm-auto';
    const autoBox = document.createElement('input');
    autoBox.type = 'checkbox';
    auto.append(autoBox, document.createTextNode('Auto-update'));
    autoBox.addEventListener('change', () => {
      const set = chosen();
      if (!set) return;
      set.autoUpdate = autoBox.checked;
      this.actions.setAutoUpdate(set.name, autoBox.checked).catch((e) => log.warn('window-set', 'Could not change Auto-update:', e));
    });
    actions.append(make, update, auto);

    const list = document.createElement('div');
    list.className = 'wsm-list';
    list.tabIndex = 0;
    list.setAttribute('role', 'listbox');
    const rows = new Map<string, HTMLElement>();
    const select = (name: string | null, scroll = true) => {
      this.selected = name;
      for (const [n, row] of rows) {
        row.classList.toggle('wsm-selected', n === name);
        row.setAttribute('aria-selected', String(n === name));
      }
      const set = chosen();
      update.disabled = !set;
      autoBox.disabled = !set;
      autoBox.checked = set?.autoUpdate ?? true;
      if (name && scroll) rows.get(name)?.scrollIntoView({ block: 'nearest' });
    };
    const newRow = (set: SetSummary) => {
      const row = document.createElement('div');
      row.className = 'wsm-row';
      row.setAttribute('role', 'option');
      row.dataset.set = set.name;
      const body = document.createElement('div');
      body.className = 'wsm-row-body';
      const name = document.createElement('div');
      name.className = 'wsm-name';
      name.textContent = set.name;
      const meta = document.createElement('div');
      meta.className = 'wsm-meta';
      body.append(name, meta);
      const del = document.createElement('button');
      del.className = 'wsm-delete';
      del.title = `Delete window set "${set.name}"`;
      del.setAttribute('aria-label', del.title);
      del.innerHTML = DELETE_ICON;
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        this.askDelete(set.name);
      });
      row.append(body, del);
      row.addEventListener('click', () => select(set.name));
      row.addEventListener('dblclick', () => this.load(set.name));
      rows.set(set.name, row);
      return row;
    };
    const fill = (next: SetSummary[]) => {
      this.sets = next;
      if (!this.sets.some((s) => s.name === this.selected)) this.selected = this.sets[0]?.name ?? null;
      const names = new Set(this.sets.map((s) => s.name));
      for (const [name, row] of rows) {
        if (names.has(name)) continue;
        row.remove();
        rows.delete(name);
      }
      list.querySelector('.wsm-empty')?.remove();
      const now = Date.now();
      this.sets.forEach((set, i) => {
        const row = rows.get(set.name) ?? newRow(set);
        const meta = row.querySelector<HTMLElement>('.wsm-meta')!;
        meta.textContent = `${count(set.windows.length, 'window')} · loaded ${timeAgo(set.lastLoaded, now)}`;
        meta.title = set.windows.map((titles) => titles.join(', ')).join('\n');
        // Moved only when out of place: a row under a press stays put.
        if (list.children[i] !== row) list.insertBefore(row, list.children[i] ?? null);
      });
      if (this.sets.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'wsm-empty';
        empty.textContent = 'No window sets yet. New saves the windows open now as one.';
        list.appendChild(empty);
      }
      select(this.selected, false);
    };
    list.addEventListener('keydown', (e) => {
      const at = this.sets.findIndex((s) => s.name === this.selected);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = this.sets[Math.max(0, Math.min(this.sets.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) select(next.name);
      } else if (e.key === 'Enter' && this.selected) {
        e.preventDefault();
        this.load(this.selected);
      } else if (e.key === 'Delete' && this.selected) {
        e.preventDefault();
        this.askDelete(this.selected);
      }
    });

    fill(sets);
    dialog.replaceChildren(this.heading('Window Sets', true), actions, list);
    this.fillList = fill;
    select(this.selected);
    make.focus();
  }

  private load(name: string): void {
    this.close();
    this.actions.load(name).catch((e) => log.warn('window-set', 'Could not load a window set:', e));
  }

  /** Delete the set? Yes deletes it; No (the keyboard's, and Escape) goes back to the list. */
  private askDelete(name: string): void {
    const dialog = this.dialog;
    if (!dialog) return;
    this.view++;
    const toList = () => this.toList();
    this.back = toList;
    const text = document.createElement('div');
    text.className = 'wsm-text';
    text.textContent = `Delete window set "${name}"? Its windows open now stay open, as free windows.`;
    const buttons = document.createElement('div');
    buttons.className = 'wsm-buttons';
    const yes = this.button('Yes', () => {
      this.actions.remove(name).catch((e) => log.warn('window-set', 'Could not delete a window set:', e)).finally(toList);
    }, 'wsm-button wsm-danger');
    const no = this.button('No', toList);
    buttons.append(yes, no);
    dialog.replaceChildren(this.heading('Delete Window Set', false), text, buttons);
    no.focus();
  }

  /** New: the windows open now, checked; a name; Create and Cancel. */
  private async showNew(): Promise<void> {
    const at = ++this.view;
    const [windows, taken] = await Promise.all([this.actions.windows(), this.actions.taken()]);
    const dialog = this.dialog;
    if (!dialog || at !== this.view) return;
    const toList = () => this.toList();
    this.back = toList;

    const all = document.createElement('label');
    all.className = 'wsm-check wsm-check-all';
    const allBox = document.createElement('input');
    allBox.type = 'checkbox';
    all.append(allBox, document.createTextNode('All windows'));

    const list = document.createElement('div');
    list.className = 'wsm-windows';
    const boxes: { label: string; box: HTMLInputElement }[] = [];
    // This window first, then the others as they answered.
    const ordered = [...windows].sort((a, b) => Number(b.label === this.actions.thisWindow) - Number(a.label === this.actions.thisWindow));
    for (const w of ordered) {
      const row = document.createElement('label');
      row.className = 'wsm-check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = true;
      boxes.push({ label: w.label, box });
      const body = document.createElement('div');
      body.className = 'wsm-window';
      const tabs = document.createElement('div');
      tabs.className = 'wsm-tabs';
      for (const title of w.titles.length ? w.titles : ['Termpaper']) {
        const chip = document.createElement('span');
        chip.className = 'wsm-tab';
        chip.textContent = title;
        tabs.appendChild(chip);
      }
      const meta = document.createElement('div');
      meta.className = 'wsm-meta';
      const parts = [count(w.titles.length, 'tab')];
      if (w.label === this.actions.thisWindow) parts.push('this window');
      if (w.set) parts.push(`in ${w.set.name}`);
      meta.textContent = parts.join(' · ');
      body.append(tabs, meta);
      row.append(box, body);
      list.appendChild(row);
    }
    const syncAll = () => {
      const on = boxes.filter((b) => b.box.checked).length;
      allBox.checked = on === boxes.length && on > 0;
      allBox.indeterminate = on > 0 && on < boxes.length;
      create.disabled = on === 0;
    };
    allBox.addEventListener('change', () => {
      for (const b of boxes) b.box.checked = allBox.checked;
      syncAll();
    });
    for (const b of boxes) b.box.addEventListener('change', syncAll);

    const nameRow = document.createElement('div');
    nameRow.className = 'wsm-name-row';
    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'wsm-name-input';
    name.spellcheck = false;
    name.maxLength = 64;
    name.value = defaultSetName([...taken, ...this.sets.map((s) => s.name)]);
    name.setAttribute('aria-label', 'Name');
    const hint = document.createElement('div');
    hint.className = 'wsm-hint';
    nameRow.append(name, hint);
    name.addEventListener('input', () => {
      hint.textContent = '';
      nameRow.classList.remove('wsm-error');
    });

    const buttons = document.createElement('div');
    buttons.className = 'wsm-buttons';
    const create = this.button('Create', () => {
      const chosen = name.value.trim();
      const why = !isValidPresetName(chosen) ? 'Letters, digits, spaces, - and _ only'
        : this.sets.some((s) => s.name.toLowerCase() === chosen.toLowerCase()) ? 'A window set has this name' : null;
      if (why) {
        hint.textContent = why;
        nameRow.classList.add('wsm-error');
        name.focus();
        return;
      }
      create.disabled = true;
      this.actions.create(chosen, boxes.filter((b) => b.box.checked).map((b) => b.label)).then(() => {
        this.selected = chosen;
        toList();
      }).catch((e) => {
        log.warn('window-set', 'Could not make a window set:', e);
        hint.textContent = 'It could not be made';
        nameRow.classList.add('wsm-error');
        create.disabled = false;
      });
    });
    const cancel = this.button('Cancel', toList);
    buttons.append(create, cancel);
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        create.click();
      }
    });

    dialog.replaceChildren(this.heading('New Window Set', false), all, list, nameRow, buttons);
    syncAll();
    name.focus();
    name.select();
  }
}
