/**
 * A settings panel's table of contents (Settings, settings-panel.ts; Pane Settings, pane-config.ts): a column
 * of its sections' names at its left. A press on one scrolls its section to the top of the panel's scroll
 * view (the view alone: nothing around it scrolls, as a pane under Pane Settings never does), and the one
 * whose section is at the view's top is marked as the view scrolls. Termpaper's own buttons, in the Tab order:
 * Up and Down (Home, End) move between them, scrolling to each; Enter or Space on one gives the keyboard to
 * its section's first control (Right too, and Up from the first goes to the search: settings-keynav.ts).
 */

/** One section: its entry, and the box it scrolls to. */
interface TocSection {
  id: string;
  entry: HTMLButtonElement;
  section: HTMLElement;
}

/** The controls a section's first is looked for among: those Tab reaches. */
const CONTROLS = 'input, select, textarea, button, [tabindex]:not([tabindex="-1"])';

/** Shown, as the panel leaves it: nothing above it, up to `top`, hidden or left out by a search. */
function shownIn(el: Element, top: Element): boolean {
  for (let at: Element | null = el; at && at !== top; at = at.parentElement) {
    if (at.hasAttribute('hidden') || at.classList.contains('settings-search-hidden')) return false;
  }
  return true;
}

export class SettingsToc {
  readonly element: HTMLElement;
  private readonly sections: TocSection[] = [];
  /**
   * The section last pressed, while the view stays where that press scrolled it: near the end, its heading can
   * be in view without reaching the top, and it is still the one marked.
   */
  private pinned: { id: string; top: number } | null = null;

  /** `scroller`: the panel's scroll view, which holds the sections. */
  constructor(private readonly scroller: HTMLElement, className = 'settings-toc') {
    const nav = document.createElement('nav');
    nav.className = className;
    nav.setAttribute('aria-label', 'Sections');
    nav.addEventListener('keydown', (e) => this.onKey(e));
    this.element = nav;
    scroller.addEventListener('scroll', () => {
      if (this.pinned && Math.abs(this.scroller.scrollTop - this.pinned.top) > 1) this.pinned = null;
      this.mark();
    }, { passive: true });
  }

  /** A section named `title` (two words at most), `section` its box in the scroll view. */
  add(id: string, title: string, section: HTMLElement): void {
    const entry = document.createElement('button');
    entry.type = 'button';
    entry.className = 'settings-toc-item';
    entry.textContent = title;
    entry.dataset.section = id;
    entry.addEventListener('click', (e) => {
      this.show(id);
      // From the keyboard (Enter, Space: no pointer, so no detail), its first control takes the keyboard.
      if (e.detail === 0) this.focusSection(id);
    });
    this.element.appendChild(entry);
    this.sections.push({ id, entry, section });
    this.mark();
  }

  /** The id of the section marked as current, or null when none shows. */
  get current(): string | null {
    return this.sections.find((s) => s.entry.classList.contains('settings-toc-current'))?.id ?? null;
  }

  /** The sections' ids, in order. */
  get ids(): string[] {
    return this.sections.map((s) => s.id);
  }

  /**
   * Scroll section `id` to the view's top: its heading, or its first setting shown where its heading is not
   * (a search leaves headings out). Only the view scrolls.
   */
  show(id: string): void {
    const s = this.sections.find((x) => x.id === id);
    const target = s && this.targetOf(s);
    if (!s || !target) return;
    const view = this.scroller;
    const pad = parseFloat(getComputedStyle(view).paddingTop) || 0;
    const want = view.scrollTop + target.getBoundingClientRect().top - view.getBoundingClientRect().top - pad;
    const max = Math.max(0, view.scrollHeight - view.clientHeight);
    const top = Math.max(0, Math.min(max, Math.round(want)));
    view.scrollTop = top;
    this.pinned = { id, top: view.scrollTop };
    this.mark();
  }

  /**
   * Entries again for what shows: one whose section shows nothing (left out here, or by a search) is hidden;
   * then the current one marked again.
   */
  refresh(): void {
    for (const s of this.sections) s.entry.hidden = !this.targetOf(s);
    this.mark();
  }

  /** The keyboard to section `id`'s first enabled control shown. */
  private focusSection(id: string): void {
    const s = this.sections.find((x) => x.id === id);
    if (!s) return;
    const first = [...s.section.querySelectorAll<HTMLElement>(CONTROLS)]
      .find((el) => !(el as HTMLButtonElement).disabled && shownIn(el, s.section));
    first?.focus({ preventScroll: true });
  }

  /** What a section scrolls to: its heading, else its first element shown; none when it shows nothing. */
  private targetOf(s: TocSection): HTMLElement | null {
    if (!shownIn(s.section, this.scroller)) return null;
    const kids = [...s.section.children] as HTMLElement[];
    const heading = kids.find((el) => el.classList.contains('settings-group-heading') || el.classList.contains('pane-config-section'));
    if (heading && shownIn(heading, s.section)) return heading;
    return kids.find((el) => el !== heading && !el.classList.contains('settings-separator') && shownIn(el, s.section)
      && (el.dataset.searchLabel !== undefined || el.querySelector('[data-search-label]') !== null || el.dataset.key !== undefined)) ?? null;
  }

  /**
   * Mark the current section: the last whose top has reached the view's top (the first, before any has, and
   * with the view at its top);
   * the one last pressed while the view stays where it scrolled to and its section is in view.
   */
  private mark(): void {
    const view = this.scroller;
    const viewTop = view.getBoundingClientRect().top + (parseFloat(getComputedStyle(view).paddingTop) || 0);
    const viewBottom = view.getBoundingClientRect().top + view.clientHeight;
    let current: TocSection | null = null;
    // At the view's top (or before it is laid out), the first section shown.
    const atTop = view.scrollTop <= 0;
    for (const s of this.sections) {
      const target = this.targetOf(s);
      if (!target) continue;
      if (!current) current = s;
      else if (!atTop && target.getBoundingClientRect().top <= viewTop + 2) current = s;
    }
    const pinned = this.pinned && this.sections.find((s) => s.id === this.pinned!.id);
    const pinnedTarget = pinned ? this.targetOf(pinned) : null;
    if (pinned && pinnedTarget && pinnedTarget.getBoundingClientRect().top < viewBottom) current = pinned;
    for (const s of this.sections) {
      const on = s === current;
      s.entry.classList.toggle('settings-toc-current', on);
      if (on) s.entry.setAttribute('aria-current', 'true');
      else s.entry.removeAttribute('aria-current');
    }
  }

  /** Up and Down (Home, End) between the entries shown, each scrolled to as it takes the keyboard. */
  private onKey(e: KeyboardEvent): void {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    const shown = this.sections.filter((s) => !s.entry.hidden);
    const at = shown.findIndex((s) => s.entry === document.activeElement);
    if (at < 0 || shown.length === 0) return;
    // Up from the first: the panel's (settings-keynav.ts: to the search above).
    if (at === 0 && e.key === 'ArrowUp') return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? shown.length - 1
      : Math.max(0, Math.min(shown.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)));
    const to = shown[next]!;
    to.entry.focus({ preventScroll: true });
    this.show(to.id);
  }
}
