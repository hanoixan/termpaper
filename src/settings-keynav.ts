/**
 * The keyboard in a settings panel (Settings, settings-panel.ts; Pane Settings, pane-config.ts), as the owner
 * designed it: a control is either selected (the keyboard is on it, a ring shows, keys move between controls)
 * or, for a text field, being typed in (the caret shows, keys are the field's).
 *
 * - Up and Down move the selection between the controls of the content column (and between the entries of
 *   the table of contents: settings-toc.ts); Up from the first of either goes to the header's field (Settings'
 *   search), Down from that field to the first control.
 * - Left from a control goes to its section's entry in the table of contents; Right from an entry to its
 *   section's first control. A slider keeps Left and Right (they move it). Right in the content goes nowhere.
 * - A text field arrived at (Tab, the arrows) is selected: it takes no text. Enter, or a printable key (which
 *   goes in, at the end), gives it typing; so does a press on it with the pointer, or a paste key. Typing,
 *   every key but Tab, Enter and Esc is the field's; Enter or Esc commits and goes back to selection, the
 *   field still selected. (Esc in selection is the panel's own: `escape` says whether it was taken here.)
 * - Enter on a selected box ticks it, as Space does; on a list it opens it (Space does too).
 * Every look is Termpaper's (settings.css; context-menu.ts's ring, which a field being typed in does not have).
 */

/** The controls the selection moves between. */
const CONTROLS = 'input, select, textarea, button, [tabindex]:not([tabindex="-1"])';

/** A field's state, on `data-keynav`: selected (no typing), or typing. */
const STATE = 'keynav';

/** A field that takes text (a text input or a text area); the rest are selected and used with keys. */
export function isTextField(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && ['text', 'search', 'url', 'email', 'number', 'password', 'tel'].includes(el.type);
}

/** A slider: Left and Right are its own. */
const isSlider = (el: Element | null) => el instanceof HTMLInputElement && el.type === 'range';

/** A printable key: one character, with no Ctrl, Alt or Cmd (AltGr, Ctrl+Alt on Windows, gives one too). */
export function isPrintable(e: KeyboardEvent): boolean {
  return e.key.length === 1 && !e.metaKey && e.ctrlKey === e.altKey;
}

/** Shown, as the panel leaves it: nothing above it, up to `top`, hidden (but for a section a search opened) or left out by a search. */
export function shownIn(el: Element, top: Element): boolean {
  for (let at: Element | null = el; at && at !== top; at = at.parentElement) {
    if (at.classList.contains('settings-search-hidden')) return false;
    if (at.hasAttribute('hidden') && !at.classList.contains('settings-search-open')) return false;
  }
  return true;
}

/** The controls in `box` the selection can land on, in order: shown and enabled. */
export function controlsIn(box: Element, top: Element = box): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>(CONTROLS)]
    .filter((el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && shownIn(el, top));
}

/** The table of contents, as the keys use it. */
export interface NavToc {
  readonly element: HTMLElement;
  /** Scroll section `id` to the view's top, marking its entry. */
  show(id: string): void;
}

export interface KeyNavParts {
  /** The panel: its keys, its fields' focus. */
  root: HTMLElement;
  /** The table of contents at its left. */
  toc: NavToc;
  /** The content column: its scroll view, its sections (`[data-section]`) in it. */
  view: HTMLElement;
  /** The header's field (Settings' search), above both columns; none in Pane Settings. */
  head?: HTMLInputElement;
}

export class KeyNav {
  /** A field a pointer press is giving the keyboard to: it starts typing. */
  private pressed: Element | null = null;
  /**
   * A field that lost the keyboard to no element (the window losing the system's focus): its state kept, so
   * it is as it was when the window has the focus again. A press or a focus anywhere else forgets it.
   */
  private kept: (HTMLInputElement | HTMLTextAreaElement) | null = null;

  constructor(private readonly parts: KeyNavParts, signal?: AbortSignal) {
    const { root } = parts;
    const doc = root.ownerDocument;
    root.addEventListener('keydown', (e) => this.onKey(e), { signal });
    // Anywhere in the window: a press or a focus off the kept field forgets it.
    const elsewhere = (e: Event) => {
      if (this.kept && e.target !== this.kept) this.forget();
    };
    doc.addEventListener('mousedown', elsewhere, { capture: true, signal });
    doc.addEventListener('focusin', elsewhere, { capture: true, signal });
    root.addEventListener('mousedown', (e) => {
      if (!this.ours(e.target as Element) || (e.button !== 0 && e.button !== 2)) return;
      const field = e.target as HTMLInputElement;
      if (document.activeElement === field) this.type(field);
      else this.pressed = field;
    }, { capture: true, signal });
    root.addEventListener('focusin', (e) => {
      const field = e.target as Element;
      if (!this.ours(field)) return;
      this.kept = null;
      if (this.pressed === field || field.dataset[STATE] === 'typing') this.type(field);
      else this.select(field);
      this.pressed = null;
    }, { signal });
    root.addEventListener('focusout', (e) => {
      const field = e.target as Element;
      if (!this.ours(field)) return;
      // To no element: the window lost the system's focus (or the page's own blur). Kept, as it was.
      if (!(e as FocusEvent).relatedTarget && field.dataset[STATE]) {
        this.kept = field;
        return;
      }
      delete field.dataset[STATE];
      field.readOnly = false;
    }, { signal });
  }

  /** The kept field's state forgotten: it lost the keyboard for good. */
  private forget(): void {
    const field = this.kept;
    this.kept = null;
    if (!field || document.activeElement === field) return;
    delete field.dataset[STATE];
    field.readOnly = false;
  }

  /** A text field of the panel's columns or its header's (not one of a list or a question drawn over it). */
  private ours(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
    return isTextField(el) && (this.parts.view.contains(el) || el === this.parts.head);
  }

  /** Whether `field` is being typed in. */
  static typing(field: Element | null): boolean {
    return isTextField(field) && field.dataset[STATE] === 'typing';
  }

  /** Give `el` the keyboard, selected (Settings' search, as the panel opens). */
  focus(el: HTMLElement): void {
    el.focus({ preventScroll: true });
    if (this.ours(el) && document.activeElement === el && !el.dataset[STATE]) this.select(el);
  }

  /** `field` selected: the keyboard on it, its text kept from keys (no caret). */
  select(field: HTMLInputElement | HTMLTextAreaElement): void {
    field.dataset[STATE] = 'selected';
    field.readOnly = true;
  }

  /** `field` typed in: its caret, its keys. */
  type(field: HTMLInputElement | HTMLTextAreaElement): void {
    field.dataset[STATE] = 'typing';
    field.readOnly = false;
  }

  /** `field` given the keyboard to type in, all its text selected (the Open Settings key at its search). */
  typeIn(field: HTMLInputElement): void {
    field.dataset[STATE] = 'typing';
    if (document.activeElement !== field) field.focus({ preventScroll: true });
    this.type(field);
    field.select();
  }

  /**
   * Esc in the panel: a field being typed in goes back to selection (its text committed), and true; else
   * false, the panel's own Esc.
   */
  escape(): boolean {
    const at = document.activeElement;
    if (!KeyNav.typing(at) || !this.parts.root.contains(at)) return false;
    this.leave(at as HTMLInputElement);
    return true;
  }

  /** Typing ends: the field's text committed (its change, as leaving it gives), the field selected again. */
  private leave(field: HTMLInputElement | HTMLTextAreaElement): void {
    delete field.dataset[STATE];
    field.blur();
    field.focus({ preventScroll: true });
    if (document.activeElement === field) this.select(field);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing) return;
    const at = e.target as HTMLElement;
    const { toc, view, head } = this.parts;
    const mods = e.ctrlKey || e.altKey || e.metaKey;
    if (this.ours(at)) {
      // Focused with no focus event (a window without the system's focus may give none): typing if a pointer
      // press gave it the keyboard, as its focus would have; else, with no state, selected.
      if (this.pressed === at) {
        this.type(at);
        this.pressed = null;
      } else if (!at.dataset[STATE]) this.select(at);
      if (KeyNav.typing(at)) {
        // Typing: Enter commits (a text area's is a new line); the rest is the field's.
        if (e.key === 'Enter' && !mods && at instanceof HTMLInputElement) {
          e.preventDefault();
          this.leave(at);
        }
        return;
      }
      if (e.key === 'Enter' && !mods) {
        e.preventDefault();
        this.type(at);
        at.setSelectionRange(at.value.length, at.value.length);
        return;
      }
      if (isPrintable(e)) {
        e.preventDefault();
        this.type(at);
        const end = at.value.length;
        at.setRangeText(e.key, end, end, 'end');
        at.dispatchEvent(new InputEvent('input', { bubbles: true, data: e.key, inputType: 'insertText' }));
        return;
      }
      // A paste key: the field types, and the paste goes in.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'v') {
        this.type(at);
        return;
      }
      if (e.key === 'Process' || e.keyCode === 229) {
        this.type(at);
        return;
      }
    }
    if (e.key === 'Enter' && !mods && at instanceof HTMLInputElement && at.type === 'checkbox') {
      e.preventDefault();
      at.click();
      return;
    }
    // Enter opens a list, as Space does (where the engine can be asked to).
    if (e.key === 'Enter' && !mods && at instanceof HTMLSelectElement && typeof at.showPicker === 'function') {
      try {
        at.showPicker();
        e.preventDefault();
      } catch {
        // Not from a key the user pressed (or not offered here): Space still opens it.
      }
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) || mods || e.shiftKey) return;
    const inToc = toc.element.contains(at);
    const inView = view.contains(at);
    const atHead = !!head && at === head;
    if (!inToc && !inView && !atHead) return;
    if (inView && isSlider(at) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    // Up and Down along the entries are the table of contents' own (settings-toc.ts), but Up from the first.
    if (inToc && e.key === 'ArrowDown') return;
    e.preventDefault();
    const go = (el: HTMLElement | null | undefined) => {
      if (!el) return;
      el.focus({ preventScroll: true });
      if (this.ours(el) && document.activeElement === el && !el.dataset[STATE]) this.select(el);
      if (view.contains(el)) reveal(view, el);
    };
    const contents = () => controlsIn(view);
    if (atHead) {
      if (e.key === 'ArrowDown') go(contents()[0]);
      else if (e.key === 'ArrowLeft') go(this.entry(this.currentSection()) ?? this.entries()[0]);
      return;
    }
    if (inToc) {
      const entries = this.entries();
      const i = entries.indexOf(at as HTMLButtonElement);
      // Up here is from the first entry (the table of contents moves along the rest).
      if (e.key === 'ArrowUp') go(head);
      else if (e.key === 'ArrowRight' && i >= 0) {
        const id = entries[i]!.dataset.section!;
        toc.show(id);
        const section = view.querySelector(`[data-section="${id}"]`);
        go(section ? controlsIn(section, view)[0] : null);
      }
      return;
    }
    // The content column.
    if (e.key === 'ArrowLeft') {
      const section = at.closest<HTMLElement>('[data-section]');
      go(this.entry(section?.dataset.section ?? null) ?? this.entries()[0]);
      return;
    }
    if (e.key === 'ArrowRight') return;
    const list = contents();
    const i = list.indexOf(at);
    if (e.key === 'ArrowDown') go(list[i + 1]);
    else if (i <= 0) go(head);
    else go(list[i - 1]);
  }

  /** The entries shown, in order. */
  private entries(): HTMLButtonElement[] {
    return [...this.parts.toc.element.querySelectorAll<HTMLButtonElement>('.settings-toc-item')].filter((b) => !b.hidden);
  }

  private entry(id: string | null): HTMLButtonElement | undefined {
    return id === null ? undefined : this.entries().find((b) => b.dataset.section === id);
  }

  /** The section marked in the table of contents. */
  private currentSection(): string | null {
    return this.parts.toc.element.querySelector<HTMLElement>('.settings-toc-current')?.dataset.section ?? null;
  }
}

/** Scroll `view` (only it) so that `el` shows whole, as little as it takes. */
export function reveal(view: HTMLElement, el: HTMLElement): void {
  const box = view.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (box.height === 0) return;
  const pad = 8;
  if (r.top < box.top + pad) view.scrollTop -= box.top + pad - r.top;
  else if (r.bottom > box.bottom - pad) view.scrollTop += Math.min(r.bottom - box.bottom + pad, r.top - box.top - pad);
}
