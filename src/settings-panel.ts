/**
 * The Settings panel: its header (title, search, close), the sections (settings-sections/, built from
 * settings-rows.ts's rows) with the table of contents at their left, the search through them, the
 * settings shown as loaded (`loadValues`), and how it opens and closes, taking and giving back the keyboard.
 */
import { buildThemesSection } from './settings-sections/themes';
import type { KeyboardSettings } from './settings-keys';
import type { Settings } from './settings';
import { onSettingsUnreadable, replaceUnreadableSettings, settingsUnreadable } from './settings';
import { warnWith } from './log';
import { labelMatches, searchTerms } from './settings-search';
import { SettingsToc } from './settings-toc';
import { KeyNav } from './settings-keynav';
import { fieldMenuShown, hideFieldMenu, inFieldMenu } from './context-menu';
import { SettingsRows, type PanelPlatform, type SectionContext, type SectionLoader, type SettingChanged } from './settings-rows';
import { ABOUT_SECTION, buildAboutSection } from './settings-sections/about';
import { buildAdvancedSection } from './settings-sections/advanced';
import { buildBackgroundSection, type BackgroundSection } from './settings-sections/background';
import { buildClipboardSection } from './settings-sections/clipboard';
import { buildColorsSection } from './settings-sections/colors';
import { buildContentSection } from './settings-sections/content';
import { buildCursorSection } from './settings-sections/cursor';
import { buildExperimentalSection } from './settings-sections/experimental';
import { buildFontSection } from './settings-sections/font';
import { buildKeyboardSection } from './settings-sections/keyboard';
import { buildPanesSection } from './settings-sections/panes';
import { buildStartupSection } from './settings-sections/startup';
import { buildTabsSection } from './settings-sections/tabs';
import { buildUpdatesSection } from './settings-sections/updates';
import { buildWindowSection, type WindowLoaders } from './settings-sections/window';
import { RESTART_BUTTON_ID } from './settings-sections/restart';
import { buildThisTabSection } from './settings-sections/this-tab';

/** What the sections show of the settings as loaded, in the order `loadValues` shows them. */
interface SectionLoaders {
  experimental: SectionLoader;
  panes: SectionLoader;
  font: SectionLoader;
  colors: SectionLoader;
  window: WindowLoaders;
  startup: SectionLoader;
  /** This Tab's: the selected tab's own values. */
  thisTab: () => void;
}

export class SettingsPanel {
  private el: HTMLElement;
  private onChanged: SettingChanged;
  /** Settings > Keyboard. */
  private keyboard: KeyboardSettings | null = null;
  /** The rows, and the controls by setting (settings-rows.ts). */
  private rows: SettingsRows;
  /** The sections' loaders. */
  private loaders: SectionLoaders;
  /** The Background section: its errors are told to it. */
  private background: BackgroundSection;
  /** The settings as last loaded: the options saved for the page's address are in them. */
  private loaded: Settings | null = null;
  private isOpen = false;
  private body: HTMLElement;
  private unreadableEl: HTMLElement | null = null;
  private platform: PanelPlatform;
  /** What had the keyboard when the panel opened: it gets it back when the panel closes (its X, Esc). */
  private returnFocus: Element | null = null;
  /** The panel's listeners while it is open. */
  private whileOpen: AbortController | null = null;
  /** The search field in the header, and what says nothing is found. */
  private searchInput!: HTMLInputElement;
  private searchEmpty: HTMLElement | null = null;
  /** The table of contents at the panel's left (settings-toc.ts). */
  private toc: SettingsToc;
  /** The keys between its controls, and a field's selection and typing (settings-keynav.ts). */
  private nav: KeyNav;

  constructor(onChanged: SettingChanged, platform: PanelPlatform = { windowOpacity: true }) {
    this.onChanged = onChanged;
    this.platform = platform;
    this.el = document.createElement('div');
    this.el.className = 'settings-panel';
    // It takes the keyboard when it opens (`open`).
    this.el.tabIndex = -1;

    // Header
    const header = document.createElement('div');
    header.className = 'settings-header';

    const title = document.createElement('span');
    title.textContent = 'Settings';
    title.className = 'settings-title';

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '\u00d7';
    closeBtn.className = 'settings-close';
    closeBtn.addEventListener('click', () => this.close());

    // The search (settings-search.ts): a plain text field, Termpaper's (no engine's clear button or
    // suggestions: no browser surface).
    const search = document.createElement('input');
    search.type = 'text';
    search.className = 'settings-search';
    search.placeholder = 'Search';
    search.spellcheck = false;
    search.autocomplete = 'off';
    search.setAttribute('aria-label', 'Search settings');
    search.addEventListener('input', () => this.applySearch(search.value));
    this.searchInput = search;

    header.appendChild(title);
    header.appendChild(search);
    header.appendChild(closeBtn);
    this.el.appendChild(header);

    const body = document.createElement('div');
    body.className = 'settings-body';
    this.body = body;
    this.showUnreadable(settingsUnreadable());
    onSettingsUnreadable((why) => this.showUnreadable(why));
    this.toc = new SettingsToc(body);

    this.rows = new SettingsRows(body, this.toc, onChanged);
    const ctx: SectionContext = {
      rows: this.rows,
      platform,
      onChanged,
      loaded: () => this.loaded,
      setLoaded: (settings) => { this.loaded = settings; },
      refreshSearch: () => this.refreshSearch(),
      revealRestart: () => this.revealRestart(),
      revealSetting: (key) => this.revealSetting(key),
    };

    // The selected tab's own settings first, then a Global heading over the rest (settings-sections/this-tab.ts).
    const thisTab = buildThisTabSection(ctx, platform.thisTab);
    // The sections, in the owner's order (settings-order.md), each under its heading and named in the table
    // of contents at the panel's left (settings-toc.ts).
    buildContentSection(ctx);
    this.keyboard = buildKeyboardSection(ctx);
    buildClipboardSection(ctx);
    buildCursorSection(ctx);
    const font = buildFontSection(ctx);
    const colors = buildColorsSection(ctx);
    this.background = buildBackgroundSection(ctx);
    const panes = buildPanesSection(ctx);
    buildTabsSection(ctx);
    const windowSection = buildWindowSection(ctx);
    // Themes (experimental: themes/), between Window and Startup; absent while the flag is off.
    buildThemesSection(ctx);
    const startup = buildStartupSection(ctx);
    buildAdvancedSection(ctx);
    // Where Termpaper updates itself.
    if (platform.updates) buildUpdatesSection(ctx, platform.updates);
    // The experimental features (experimental.ts), between Updates and About; none declared, no section.
    const experimental = buildExperimentalSection(ctx);
    // Termpaper's version and licenses (the macOS menu bar's About Termpaper opens here: openAbout).
    buildAboutSection(ctx);
    this.loaders = { experimental, panes, font, colors, window: windowSection, startup, thisTab };

    // Said while a search finds nothing.
    const empty = document.createElement('div');
    empty.className = 'settings-hint settings-search-empty';
    empty.textContent = 'No settings match.';
    empty.hidden = true;
    body.appendChild(empty);
    this.searchEmpty = empty;

    // The table of contents at the left, the settings' scroll view at its right.
    const main = document.createElement('div');
    main.className = 'settings-main';
    main.append(this.toc.element, body);
    this.el.appendChild(main);
    this.nav = new KeyNav({ root: this.el, toc: this.toc, view: body, head: search });
  }

  /**
   * Settings' search (the field in the header): with a phrase, only the settings whose label it finds show
   * (settings-search.ts: any of its words, by its stem or a synonym), each with the lines under it (its
   * hint, the font's preview); a section (Color override) shows open with what it finds in it, or whole
   * where its heading is found, and a block (Settings > Keyboard's) likewise, by its name. Where what is
   * found is in different sections, a divider shows between them, one between two. An empty phrase shows every setting again, each section as it was.
   */
  applySearch(phrase: string): void {
    const terms = searchTerms(phrase);
    const searching = terms.length > 0;
    const HIDE = 'settings-search-hidden';
    const OPEN = 'settings-search-open';
    const body = this.body;
    // Shown but for the search: nothing above it, up to the body, hidden (a section's own hiding aside: the
    // search opens it).
    const natural = (el: Element) => {
      for (let at: Element | null = el; at && at !== body; at = at.parentElement) {
        if (at.hasAttribute('hidden') && !at.classList.contains('settings-section')) return false;
      }
      return true;
    };
    const seq: { el: HTMLElement; sep: boolean; shown: boolean }[] = [];
    let lastFound = true;
    const visit = (parent: Element) => {
      for (const child of Array.from(parent.children) as HTMLElement[]) {
        // A section goes with its heading, just before it.
        if (child.classList.contains('settings-section')) continue;
        child.classList.remove(HIDE, OPEN);
        if (child === this.searchEmpty || child === this.unreadableEl) continue;
        if (child.classList.contains('settings-separator')) {
          seq.push({ el: child, sep: true, shown: false });
          continue;
        }
        // A section's box: its settings within it; its heading is left out while searching (the dividers
        // say where what is found lies in different sections).
        if (child.classList.contains('settings-group')) {
          visit(child);
          continue;
        }
        if (child.classList.contains('settings-group-heading')) {
          child.classList.toggle(HIDE, searching);
          continue;
        }
        const label = child.dataset.searchLabel;
        // A section (its expander, the box after it: Color override, Settings > Keyboard's key bindings): found
        // whole by its name, else by the rows in it.
        if (child.classList.contains('settings-expander')) {
          const section = child.nextElementSibling as HTMLElement | null;
          const whole = labelMatches(label ?? '', terms);
          let any = false;
          for (const row of Array.from(section?.children ?? []) as HTMLElement[]) {
            const found = whole || labelMatches(row.dataset.searchLabel ?? '', terms);
            row.classList.toggle(HIDE, searching && !found);
            any ||= found;
          }
          const show = !searching || whole || any;
          child.classList.toggle(HIDE, !show);
          section?.classList.toggle(HIDE, !show);
          section?.classList.toggle(OPEN, searching && show);
          seq.push({ el: child, sep: false, shown: show && natural(child) });
          lastFound = show;
          continue;
        }
        // A line under a setting (its hint, the font's preview) shows with it.
        const show = !searching || (label !== undefined ? labelMatches(label, terms) : lastFound);
        if (label !== undefined) lastFound = show;
        child.classList.toggle(HIDE, !show);
        seq.push({ el: child, sep: false, shown: show && natural(child) });
      }
    };
    visit(body);
    if (searching) {
      // One divider between two shown runs from different sections, none at either end.
      let before = false;
      let pending: HTMLElement | null = null;
      for (const item of seq) {
        if (item.sep) {
          item.el.classList.add(HIDE);
          if (before && natural(item.el)) pending = item.el;
          continue;
        }
        if (!item.shown) continue;
        if (pending) pending.classList.remove(HIDE);
        pending = null;
        before = true;
      }
    }
    if (this.searchEmpty) this.searchEmpty.hidden = !searching || seq.some((item) => !item.sep && item.shown);
    // The table of contents names only the sections that show something.
    this.toc.refresh();
  }

  get element(): HTMLElement {
    return this.el;
  }

  /** Why the background webpage is not shown (null: it is, or none is asked for). */
  showBackgroundError(why: string | null): void {
    this.background.showBackgroundError(why);
  }

  /**
   * Why Screen space did not work after all in this window (KWin did not report its place: the background
   * stays in the window), or null: it does.
   */
  showScreenSpaceError(why: string | null): void {
    this.background.showScreenSpaceError(why);
  }

  /** Every setting shown as `settings` has it. */
  loadValues(settings: Settings): void {
    const { rows, loaders } = this;
    this.keyboard?.load(settings.keyBindingLists);
    loaders.experimental(settings);
    rows.loadCheckboxes(settings);
    rows.loadSliders(settings);
    loaders.panes(settings);
    loaders.font(settings);
    loaders.colors(settings);
    loaders.window.chrome(settings);
    // Background: an image or a webpage, the other's rows hidden; the opacity is either's.
    this.background.load(settings);
    rows.loadSelects(settings);
    loaders.startup(settings);
    loaders.window.frame(settings);
    loaders.thisTab();
    // Rows shown or hidden by these (Background type's): the search's dividers again; the table of contents.
    this.refreshSearch();
  }

  /** Rows shown or hidden: the search's dividers again (while searching), else the table of contents. */
  private refreshSearch(): void {
    if (this.searchInput.value) this.applySearch(this.searchInput.value);
    else this.toc.refresh();
  }

  /**
   * While settings.json can't be read, a notice at the top of the panel: changes here are not saved
   * (settings.ts), and "Replace it" moves the file aside and saves these.
   */
  private showUnreadable(why: string | null): void {
    this.unreadableEl?.remove();
    this.unreadableEl = null;
    if (why === null) return;
    const notice = document.createElement('div');
    notice.className = 'settings-unreadable';
    const text = document.createElement('div');
    text.className = 'settings-unreadable-text';
    text.textContent = 'settings.json could not be read \u2014 changes here are not saved';
    text.title = why;
    const replace = document.createElement('button');
    replace.className = 'settings-button settings-unreadable-replace';
    replace.textContent = 'Replace it';
    replace.addEventListener('click', () => {
      replaceUnreadableSettings().catch(warnWith('settings', 'Could not replace settings.json:'));
    });
    notice.append(text, replace);
    this.body.prepend(notice);
    this.unreadableEl = notice;
  }

  /**
   * Open the panel. It takes the keyboard (keys meant for it never reach the terminal that had it), its search
   * selected (settings-keynav.ts: a printable key starts a search), and while it is open: Esc closes it and goes no further (never to a shell); a press of any button
   * outside it closes it and goes on to what it lands on; a press in a program's page closes it too.
   */
  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    // Asked again at each opening: a package may have been upgraded under this run meanwhile.
    this.platform.updates?.loadStatus(true).catch(warnWith('update', 'update_status failed:'));
    // This window's own settings as they are now: a restore or a preset may have set them since the load.
    this.loaders.thisTab();
    this.el.classList.add('settings-panel-open');
    const active = document.activeElement;
    this.returnFocus = active && active !== document.body && !this.el.contains(active) ? active : null;
    this.nav.focus(this.searchInput);
    if (document.activeElement !== this.searchInput) this.el.focus({ preventScroll: true });
    this.whileOpen = new AbortController();
    const { signal } = this.whileOpen;
    // Capture on the window: before the terminal (xterm) or anything else hears it.
    window.addEventListener('keydown', (e) => {
      // An Esc that ends an input method's composition (in the search) is the composition's; one with a
      // field's menu open closes the menu alone (context-menu.ts hides it).
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (fieldMenuShown() || this.keyboard?.escape()) {
        // A field's menu, or Settings > Keyboard's question or a Change waiting for its key: Esc is theirs.
        hideFieldMenu();
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      // A field being typed in: back to its selection (settings-keynav.ts).
      if (this.nav.escape()) return;
      // In the search, with a phrase: Esc clears it first.
      if (document.activeElement === this.searchInput && this.searchInput.value) this.clearSearch();
      else this.close();
    }, { capture: true, signal });
    window.addEventListener('mousedown', (e) => {
      const target = e.target instanceof Node ? e.target : null;
      if (target && (this.el.contains(target) || this.platform.opener?.contains(target) || inFieldMenu(target))) return;
      this.close(false);
    }, { capture: true, signal });
    // A press in a page reaches no handler here: its frame takes the keyboard, and the window loses it.
    // (The window losing it to another program leaves the panel open.)
    window.addEventListener('blur', () => {
      setTimeout(() => {
        const now = document.activeElement;
        if (this.isOpen && now instanceof HTMLIFrameElement && !this.el.contains(now)) this.close(false);
      }, 0);
    }, { signal });
  }

  /**
   * Close the panel. A control of the closed panel keeps no keyboard: it goes back to what had it before
   * the panel opened (`refocus`, its X and Esc), or, after a press elsewhere (`refocus` false), to what the
   * press gave it, else (a press that moved no focus) back as well.
   */
  close(refocus = true): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.classList.remove('settings-panel-open');
    // Opened again, it shows every setting.
    if (this.searchInput.value) this.clearSearch();
    this.whileOpen?.abort();
    this.whileOpen = null;
    const back = this.returnFocus;
    this.returnFocus = null;
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.el.contains(active)) active.blur();
    if (refocus) {
      this.giveBack(back);
      return;
    }
    // After the press has run: if it gave nothing the keyboard, what had it before gets it back.
    setTimeout(() => {
      const now = document.activeElement;
      if (this.isOpen || (now && now !== document.body && !this.el.contains(now))) return;
      this.giveBack(back);
    }, 0);
  }

  /** The keyboard to `back`; a page's frame is not given it again (no grant, RFC 11.3): its pane's terminal is. */
  private giveBack(back: Element | null): void {
    if (!back?.isConnected) return;
    if (back instanceof HTMLIFrameElement) this.platform.focusPaneOf?.(back);
    else if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  /** About Termpaper (the macOS menu bar's): the panel opened at its About section, any search cleared. */
  openAbout(): void {
    this.open();
    if (this.searchInput.value) this.clearSearch();
    this.toc.show(ABOUT_SECTION);
  }

  /**
   * The Open Settings key: opens the panel; open already, the keyboard goes to its search, to type in, its
   * phrase selected (Escape alone closes the panel).
   */
  openOrSearch(): void {
    if (!this.isOpen) {
      this.open();
      return;
    }
    this.nav.typeIn(this.searchInput);
  }

  /** Startup's Restart Termpaper button shown (no search hiding it) and focused, not pressed. */
  revealRestart(): void {
    if (this.searchInput.value) this.clearSearch();
    const button = this.el.querySelector<HTMLButtonElement>(`#${RESTART_BUTTON_ID}`);
    if (!button) return;
    button.scrollIntoView?.({ block: 'nearest' });
    button.focus();
  }

  /** Setting `key`'s control shown (no search hiding it) and focused, not changed: This Tab's Make this the default. */
  revealSetting(key: keyof Settings): void {
    if (this.searchInput.value) this.clearSearch();
    const control = this.rows.controls[key];
    if (!control) return;
    control.scrollIntoView?.({ block: 'nearest' });
    control.focus();
  }

  /** This Tab's values shown again: another tab was selected (window/settings.ts). */
  loadThisTab(): void {
    this.loaders.thisTab();
  }

  /** The search emptied: every setting shows again. */
  private clearSearch(): void {
    this.searchInput.value = '';
    this.applySearch('');
  }
}
