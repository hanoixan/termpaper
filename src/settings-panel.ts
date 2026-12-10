import { KeyboardSettings } from './settings-keys';
import { CONTENT_MODES } from './protocol/content-mode';
import { invoke } from './invoke';
import type { Settings } from './settings';
import { optionsOf, PageOptionsArea, withOptions } from './background-options';
import { FileArrows } from './background-files';
import { defaultSetting, onSettingsUnreadable, TEXT_WEIGHT_MAX_PX, replaceUnreadableSettings, settingsUnreadable } from './settings';
import { isDragging, wireSlider } from './slider';
import { MAX_WIDTH_PX, MIN_WIDTH_PX, platformScrollBar } from './scroll-bar';
import { fontStack } from './terminal';
import { platformChrome } from './chrome';
import { log, warnWith } from './log';
import { defaultShellOf, listShells, onShellsChanged, shellIcon, shellIconUrl, shellsByName, shellsFileStatus, type ShellInfo } from './shell-picker';
import type { Updates } from './updates';
import { labelMatches, searchTerms } from './settings-search';
import { SettingsToc } from './settings-toc';
import { KeyNav } from './settings-keynav';
import { fieldMenuShown, hideFieldMenu, inFieldMenu } from './context-menu';
import { FOCUSED_CURSORS, UNFOCUSED_CURSORS } from './cursor-style';
import { THEME_SETTINGS } from './theme';
import {
  TAB_MARGIN_MAX_PX, TAB_MARGIN_MIN_PX, TAB_RADIUS_MAX_PX, TAB_RADIUS_MIN_PX, TAB_TITLE_MAX_PT,
  TAB_WIDTH_MAX_PX, TAB_WIDTH_MIN_PX,
} from './tab-look';
import { PANE_BAR_TEXT_MAX_PT, PANE_BAR_TEXT_MIN_PT } from './layout';
import { experimentalFlags } from './experimental';

/** The settings whose value is of type `T`. */
type KeysOf<T> = { [K in keyof Settings]-?: Settings[K] extends T ? K : never }[keyof Settings];
/** The settings whose default is the platform's: absent from settings.json until set here. */
type PlatformKey = 'hideScrollbar' | 'scrollbarWidth' | 'windowChromeColor';

/** A setting changed in the panel: its key, and its new value. */
type SettingChanged = <K extends keyof Settings>(key: K, value: Settings[K]) => void;

/** What this window can do, for the settings that need it, and the panel's place in it. */
interface PanelPlatform {
  /** The window's opacity can be set and shows (window_platform): its slider is left out otherwise. */
  windowOpacity: boolean;
  /**
   * The window has the system's frame (src/frame.ts): its strip is in the system's colour, so Window
   * chrome color is off.
   */
  systemFrame?: boolean;
  /** Windows, in the system's frame: Mica can go under the strip (window_platform's `mica`). */
  mica?: boolean;
  /** The button that opens and closes the panel: a press on it is not a press outside the panel. */
  opener?: HTMLElement;
  /**
   * Give the keyboard to the pane `el` is in (a page's frame had it when the panel opened: closing the panel
   * is no grant, RFC 11.3).
   */
  focusPaneOf?: (el: Element) => void;
  /** This window's updates (updates.ts): Settings' Updates shows them. None: no Updates section. */
  updates?: Updates;
  /** Loads the background webpage again (one that could not be opened, or was left out for safety). */
  backgroundRetry?: () => void;
  /** Why Screen space cannot be had here (Wayland without KWin; screen-space.ts), or none: it can. */
  screenSpaceOff?: string | null;
}

/** How a slider shows its value, and what its setting is of it (`scale`: the setting times it is the slider's value). */
interface SliderFormat {
  format: (v: number) => string;
  scale: number;
}

/** The note under Window frame while the choice is this run's frame. */
const FRAME_HINT = 'Applies at the next start.';

/**
 * The note under Window frame: FRAME_HINT, or, while the choice (`chosen`) is not the frame this run
 * started with (`runningSystem`), what to do for it: Termpaper reads it only as it starts, so every
 * window must close and Termpaper open again.
 */
function frameHintText(chosen: Settings['windowFrame'], runningSystem: boolean): string {
  if ((chosen === 'system') === runningSystem) return FRAME_HINT;
  return `${chosen === 'system' ? 'System' : 'Termpaper'} applies at the next start: close every Termpaper window, then open Termpaper again.`;
}

/** Said under each experimental feature: Termpaper reads them only as it starts (experimental.ts). */
const EXPERIMENTAL_HINT = 'Takes effect when Termpaper next starts.';

/** The line under Screen space where it can be had. */
const SCREEN_SPACE_HINT = 'The background spans every monitor as one picture; each window shows its own part of it.';

const percent = (v: number) => `${v}%`;
const px = (v: number) => `${v}px`;
const offOrPercent = (v: number) => (v === 0 ? 'Off' : `${v}%`);

export class SettingsPanel {
  private el: HTMLElement;
  private onChanged: SettingChanged;
  /** Settings > Keyboard. */
  private keyboard: KeyboardSettings | null = null;
  /** The checkboxes, sliders and colour pickers, by setting. */
  private controls: Partial<Record<keyof Settings, HTMLInputElement>> = {};
  /** The drop-down lists, by setting. */
  private selects: Partial<Record<keyof Settings, HTMLSelectElement>> = {};
  private labels: Partial<Record<keyof Settings, HTMLElement>> = {};
  private bgImageFilenameEl: HTMLElement | null = null;
  private bgOpacityRow: HTMLElement | null = null;
  /** The background's rows for an image (its file) and for a webpage (its URL, its network access), shown by Background type. */
  private bgImageRows: HTMLElement[] = [];
  private bgPageRows: HTMLElement[] = [];
  /** The page's quality and its own settings, under its address (background-options.ts). */
  private pageOptions: PageOptionsArea | null = null;
  /** The settings as last loaded: the options saved for the page's address are in them. */
  private loaded: Settings | null = null;
  private bgPageUrl: HTMLInputElement | null = null;
  /** The arrows to the previous and next file in the image's folder, and in the page's (background-files.ts). */
  private bgImageArrows: FileArrows | null = null;
  private bgPageArrows: FileArrows | null = null;
  /** Why the background webpage is not shown, under its address, with Load again; hidden while it is. */
  private bgPageError: HTMLElement | null = null;
  /** The line under Screen space: what it does, why it is off here, or why it did not work after all. */
  private screenSpaceHint: HTMLElement | null = null;
  private fontSelect: HTMLSelectElement | null = null;
  private fontPreview: HTMLElement | null = null;
  /** Default shell's list: the shells listed, and the setting's own path when it is not one of them. */
  private shellSelect: HTMLSelectElement | null = null;
  private shellsFileInput: HTMLInputElement | null = null;
  /** Beside Default shell's list (a list cannot show images): the icon of the shell chosen there. */
  private shellIconEl: HTMLImageElement | null = null;
  private listedShells: ShellInfo[] = [];
  /** Each slider's format and scale, by setting. */
  private sliderFormats: Partial<Record<keyof Settings, SliderFormat>> = {};
  /** The platform's settings' buttons that give them the platform's value back, shown while one is set. */
  private systemButtons: Partial<Record<PlatformKey, HTMLButtonElement>> = {};
  private isOpen = false;
  private body: HTMLElement;
  private unreadableEl: HTMLElement | null = null;
  private platform: PanelPlatform;
  /** What had the keyboard when the panel opened: it gets it back when the panel closes (its X, Esc). */
  private returnFocus: Element | null = null;
  /** The panel's listeners while it is open. */
  private whileOpen: AbortController | null = null;
  /** The note under Window frame (`frameHintText`). */
  private frameHint: HTMLElement | null = null;
  /** The search field in the header, and what says nothing is found. */
  private searchInput!: HTMLInputElement;
  private searchEmpty: HTMLElement | null = null;
  /** The table of contents at the panel's left (settings-toc.ts). */
  private toc: SettingsToc;
  /** The keys between its controls, and a field's selection and typing (settings-keynav.ts). */
  private nav: KeyNav;
  /** The Experimental section's checkboxes, by flag id. */
  private experimentalBoxes = new Map<string, HTMLInputElement>();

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

    // The sections, in the owner's order (settings-order.md), each under its heading and named in the table
    // of contents at the panel's left (settings-toc.ts).
    const content = this.addGroup('page-content', 'Content');
    this.addSelect(content, 'allowPageContent', 'Allow Page Content', CONTENT_MODES.map(({ value, label }) => ({ value, label })));
    // RFC 11: say what each lets output do.
    this.addHint(content, CONTENT_MODES.map((m) => `${m.label}: ${m.note}.`).join(' '));
    // How ended line feed content becomes a still (spec 2.6).
    this.addSelect(content, 'frozenContentCapture', 'Frozen Content Capture', [
      { value: 'page', label: 'Page render' },
      { value: 'screen', label: 'Screen capture' },
    ]);

    // Termpaper's own key bindings (settings-keys.ts): each action's list of keys, in a fold-out under the
    // section's heading, closed at first (a search opens it to show what it found).
    const keys = this.addGroup('keyboard', 'Keyboard');
    const bindingsSection = this.addSection(keys, 'Key bindings');
    (bindingsSection.previousElementSibling as HTMLElement).dataset.key = 'keyBindingLists';
    this.keyboard = new KeyboardSettings(bindingsSection, (lists) => this.onChanged('keyBindingLists', lists));

    // Copy and paste: the question before a multi-line paste (paste-warning.ts), whose a Shift+right click is
    // (pane-right-click.ts), and OSC 52. Copy's and Paste's keys are Settings > Keyboard's.
    const clipboard = this.addGroup('clipboard', 'Clipboard');
    this.addCheckbox(clipboard, 'warnMultiLinePaste', 'Warn before a multi-line paste', false);
    this.addHint(clipboard, 'Asks first when the program has not asked for bracketed paste, so each line would run as it is pasted.');
    this.addCheckbox(clipboard, 'shiftRightClickToProgram', 'Shift+right-click goes to the program', false);
    this.addHint(clipboard, "On: Shift+right-click in a pane's text is the program's. On the pane bar it still opens the pane menu.");
    this.addCheckbox(clipboard, 'programsSetClipboard', 'Programs may set the clipboard', false);
    this.addHint(clipboard, 'On: a program may put text on the clipboard (OSC 52), as tmux and Neovim do. It may never read it.');

    // The cursor (cursor-style.ts): in the pane with the keyboard, and in the others.
    const cursor = this.addGroup('cursor', 'Cursor');
    this.addSelect(cursor, 'focusedCursor', 'Focused Cursor', [...FOCUSED_CURSORS]);
    this.addSelect(cursor, 'unfocusedCursor', 'Unfocused Cursor', [...UNFOCUSED_CURSORS]);

    const font = this.addGroup('font', 'Font');
    this.addFontSelect(font);
    this.addFontPreview(font);
    this.addSlider(font, 'fontSize', 'Font size', 8, 32, 1, px);
    this.addSlider(font, 'textWeight', 'Text weight', 0, TEXT_WEIGHT_MAX_PX * 100, 5, (v) => `${(v / 100).toFixed(2)}px`, 100);
    this.addSlider(font, 'textWeightBlend', 'Blend', 0, 100, 1, (v) => String(v));
    this.addHint(font, 'Text weight thickens regular text. Blend sets how much it follows the text color: 0 none, 50 darker text more, 100 every color darker than mid-grey fully; lighter text is never thickened.');
    this.addSlider(font, 'terminalPadding', 'Terminal padding', 0, 32, 1, px);

    // The colours: the text's, the background's, then the overrides of the text's.
    const colors = this.addGroup('colors', 'Colors');
    this.addColorPicker(colors, 'defaultTextColor', 'Default text color');
    this.addColorPicker(colors, 'backgroundColor', 'Background color');
    const overrides = this.addSection(colors, 'Color override');
    this.addSlider(overrides, 'overrideTemperature', 'Temperature', -100, 100, 1, (v) => (v / 100).toFixed(2), 100);
    this.addSlider(overrides, 'overrideSaturation', 'Saturation', -100, 100, 1, percent);
    this.addSlider(overrides, 'overrideBrightnessLevel', 'Brightness', 0, 100, 1, percent);
    this.addSlider(overrides, 'overrideContrast', 'Contrast', -100, 100, 1, percent);

    // Behind the panes: an image, or a webpage (background-page.ts), with the opacity of either; the rows of
    // the type not chosen hidden.
    const background = this.addGroup('background', 'Background');
    this.addSelect(background, 'backgroundType', 'Background type', [
      { value: 'image', label: 'Image' },
      { value: 'webpage', label: 'Webpage' },
    ]);
    this.bgImageRows = [this.addFilePicker(background, 'backgroundImagePath', 'Background image')];
    this.bgPageRows = [this.addPageUrl(background)];
    this.bgOpacityRow = this.addSlider(background, 'backgroundImageOpacity', 'Background opacity', 0, 100, 1, percent, 1, 12);
    this.bgPageRows.push(this.addPageOptions(background));
    this.addScreenSpace(background);
    this.bgPageRows.push(
      this.addCheckbox(background, 'backgroundSoftwareGl', 'Animate without a GPU', false),
      this.addHint(background, 'Where WebGL is drawn in software (no GPU, or a remote or virtual machine), a page shows a '
        + 'still picture. On: it animates anyway, on the CPU.'),
      this.addCheckbox(background, 'backgroundSound', 'Backgrounds may react to sound', false),
      this.addHint(background, 'On: a page that reacts to sound is given what the system plays, as its loudness in 32 bands, '
        + 'while it shows. Off: nothing is listened to.'),
      this.addCheckbox(background, 'backgroundPageNetwork', 'Background has network access', false),
      this.addHint(background, 'Off: only the page itself loads, from its folder or address, and nothing else reaches the network. '
        + 'On: it loads as a page does, but keeps no cookies or storage, and shows no frames from other sites.'),
    );

    const panes = this.addGroup('panes', 'Panes');
    // The bar's height follows its text (layout.ts paneHeaderMetrics): 5 pt a 10 px bar, 24 pt a 47 px one.
    this.addSlider(panes, 'paneBarTextSizePt', 'Pane bar text size', PANE_BAR_TEXT_MIN_PT, PANE_BAR_TEXT_MAX_PT, 1, (v) => `${v} pt`);
    this.addCheckbox(panes, 'paneHeaderHoverOnly', 'Show pane bar only on hover', false);
    this.addCheckbox(panes, 'equalizePanes', 'Equal pane sizes on split/close', false);
    // Dragging the strip's top edge sets it too, up to a pane's rows less 2 (mini-split.ts).
    this.addSlider(panes, 'miniSplitRows', 'Mini split rows', 0, 60, 1, (v) => (v === 0 ? 'Off' : `${Math.max(2, v)} rows`));
    // The panes' scroll bar (scroll-bar.ts): each setting is the platform's until set here.
    this.addSystemCheckbox(panes, 'hideScrollbar', 'Hide scroll bar');
    this.addSlider(panes, 'scrollbarWidth', 'Scroll bar width', MIN_WIDTH_PX, MAX_WIDTH_PX, 1, px);
    this.addCheckbox(panes, 'rememberCommands', 'Remember previous commands', false);
    this.addHint(panes, "On: each pane keeps its last 16 commands, from its shell's prompt marks (OSC 133), in the pane menu. Off: none are kept.");
    this.addSlider(panes, 'focusMinWidth', 'Focused pane min width', 0, 95, 5, offOrPercent);
    this.addSlider(panes, 'focusMinHeight', 'Focused pane min height', 0, 95, 5, offOrPercent);
    this.addCheckbox(panes, 'paneShowsTimeModified', 'Show Time Last Modified', false);

    // The tabs' sizes (tab-look.ts: the strip takes its height from the two fonts), and what they do.
    const tabs = this.addGroup('tabs', 'Tabs');
    this.addSlider(tabs, 'tabTitleSizePt', 'Tab title size', 0, TAB_TITLE_MAX_PT, 1, (v) => (v === 0 ? 'Off' : `${v} pt`));
    this.addSlider(tabs, 'tabWidth', 'Tab width', TAB_WIDTH_MIN_PX, TAB_WIDTH_MAX_PX, 1, px);
    // The room above the tabs and left of the first (the strip's height follows), and the tabs' upper corners.
    this.addSlider(tabs, 'tabMargin', 'Tab margin', TAB_MARGIN_MIN_PX, TAB_MARGIN_MAX_PX, 1, px);
    this.addSlider(tabs, 'tabCornerRadius', 'Tab corner round', TAB_RADIUS_MIN_PX, TAB_RADIUS_MAX_PX, 1, px);
    this.addCheckbox(tabs, 'viewTabOnHover', 'View tab on hover', false);
    this.addCheckbox(tabs, 'showTabActivity', 'Show tab activity', false);
    this.addSelect(tabs, 'spawnBehavior', 'Spawn behavior', [
      { value: 'newWindow', label: 'New Window' },
      { value: 'newTab', label: 'New Tab' },
    ]);

    // The window: its theme (System, Light or Dark, live: theme.ts), its opacity, where it can be made
    // see-through, its frame (Termpaper's or the system's, read at start), and its chrome's colour (the
    // platform's until set here; always, in the system's frame).
    const win = this.addGroup('window', 'Window');
    this.addSelect(win, 'theme', 'Theme', [...THEME_SETTINGS]);
    if (platform.windowOpacity) this.addSlider(win, 'windowOpacity', 'Window opacity', 10, 100, 1, percent);
    this.addSelect(win, 'windowFrame', 'Window frame', [
      { value: 'termpaper', label: 'Termpaper' },
      { value: 'system', label: 'System' },
    ]);
    // Read when Termpaper starts: said, and said plainly while the choice is not this run's frame.
    this.frameHint = this.addHint(win, FRAME_HINT);
    if (platform.mica) this.addCheckbox(win, 'windowMica', 'Mica backdrop', false);
    this.addChromeColorPicker(win);
    if (platform.systemFrame) this.addHint(win, "In the system frame, the title bar is the system's color.");
    this.addCheckbox(win, 'hideBarWhenMaximized', 'Hide menu bar when maximized', false);
    this.addHint(win, 'Maximized (on the Mac, full screen or zoomed to fill the screen), the bar with the tabs hides. Rest the mouse at the window\'s top edge to show it.');

    const startup = this.addGroup('startup', 'Startup');
    this.addShellSelect(startup);
    this.addShellsFile(startup);
    this.addCheckbox(startup, 'showLaunchWindow', 'Show launch window at start', false);
    this.addCheckbox(startup, 'windowAudioStartsMuted', 'Mute at window start', false);

    // What termpaper.log keeps (applog.rs): warnings and errors, and with this on, what each step did.
    const advanced = this.addGroup('advanced', 'Advanced');
    this.addCheckbox(advanced, 'detailedLog', 'Detailed log (for bug reports)', false);
    this.addHint(advanced, 'Off: the log keeps warnings and errors. On: what each step did too. Applies at once.');

    // Where Termpaper updates itself.
    if (platform.updates) this.addUpdates(platform.updates);

    // The experimental features (experimental.ts), at the very bottom; none declared, no section.
    this.addExperimental();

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
   * where its heading is found, and a block (Settings > Keyboard's) likewise, by its name. Where what is found is in different sections, a divider shows between
   * them, one between two. An empty phrase shows every setting again, each section as it was.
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

  /** Installed monospace fonts, each listed in its own face; applied as soon as it is selected. */
  private addFontSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'settings-row';
    const lbl = document.createElement('span');
    lbl.textContent = 'Font';
    lbl.className = 'settings-label settings-label-wide';
    const select = document.createElement('select');
    select.className = 'settings-select settings-font-select';
    const apply = () => this.onChanged('fontFamily', select.value);
    select.addEventListener('input', apply);
    select.addEventListener('change', apply);
    this.fontSelect = select;
    row.appendChild(lbl);
    row.appendChild(select);
    row.dataset.searchLabel = 'Font';
    row.dataset.key = 'fontFamily';
    parent.appendChild(row);

    invoke<string[]>('list_monospace_fonts').then((fonts) => {
      // Rebuild in sorted order; keep the saved font even if it isn't installed.
      const current = select.value;
      select.replaceChildren();
      for (const family of fonts) this.ensureFontOption(family);
      if (current) {
        this.ensureFontOption(current);
        select.value = current;
      }
    }).catch((err) => log.warn('settings', 'Could not list fonts:', err));
  }

  /**
   * Default shell: the shells listed (list_shells), by name, after "Default" (the first listed, the app's
   * own default). A saved path no longer listed stays, under its file name, until another is chosen.
   */
  private addShellSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'settings-row';
    const lbl = document.createElement('span');
    lbl.textContent = 'Default shell';
    lbl.className = 'settings-label settings-label-wide';
    const select = document.createElement('select');
    select.className = 'settings-select';
    select.dataset.setting = 'defaultShell';
    this.shellSelect = select;
    this.ensureShellOption('', 'Default');
    select.addEventListener('change', () => {
      this.onChanged('defaultShell', select.value);
      this.showShellIcon();
    });
    this.shellIconEl = shellIcon(null, 'shell-icon settings-shell-icon');
    row.appendChild(lbl);
    row.appendChild(this.shellIconEl);
    row.appendChild(select);
    row.dataset.searchLabel = 'Default shell';
    row.dataset.key = 'defaultShell';
    parent.appendChild(row);

    // Listed again when the shells files change: the options but Default made afresh.
    const fill = () => listShells().then((shells) => {
      const current = select.value;
      for (const option of Array.from(select.options)) if (option.value !== '') option.remove();
      for (const shell of shellsByName(shells)) this.ensureShellOption(shell.path, shell.name);
      if (current) this.ensureShellOption(current);
      select.value = current;
      this.listedShells = shells;
      this.showShellIcon();
    }).catch(warnWith('settings', 'Could not list the shells:'));
    onShellsChanged(() => { void fill(); });
    void fill();
  }

  /** The Default shell's icon: the chosen shell's, Default's the first listed (`defaultShellOf`). */
  private showShellIcon(): void {
    if (!this.shellIconEl || !this.shellSelect) return;
    const url = shellIconUrl(defaultShellOf(this.listedShells, this.shellSelect.value));
    if (this.shellIconEl.src !== url) this.shellIconEl.src = url;
  }

  /**
   * Shells file: the user's shells file (reference/designs/shell-config.md), committed as the background
   * webpage's address is (Enter, or leaving the field). Under it the file read, and what is wrong with the
   * shells files, kept up to date as they change.
   */
  private addShellsFile(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'settings-block';
    const lbl = document.createElement('div');
    lbl.textContent = 'Shells file';
    lbl.className = 'settings-label settings-label-above';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'settings-text';
    input.dataset.setting = 'shellsFile';
    input.placeholder = 'shells.json in the config folder';
    input.addEventListener('change', () => this.onChanged('shellsFile', input.value.trim()));
    this.shellsFileInput = input;
    const hint = document.createElement('div');
    hint.className = 'settings-hint settings-hint-flush';
    hint.textContent = "Your own shells, added to Termpaper's or changing them by id. A full path (a shared one too), ~/..., or blank for the config folder's.";
    const where = document.createElement('div');
    where.className = 'settings-hint settings-hint-flush settings-mono settings-shells-file';
    const problems = document.createElement('div');
    problems.className = 'settings-hint settings-hint-flush settings-error settings-shells-problems';
    problems.hidden = true;
    const show = () => {
      shellsFileStatus().then((status) => {
        if (!status) return;
        where.textContent = status.userFile ? `${status.userFileExists ? 'Read' : 'None yet'}: ${status.userFile}` : '';
        problems.hidden = status.problems.length === 0;
        problems.textContent = status.problems.join('\n');
      }).catch(warnWith('settings', "Could not read the shells files' state:"));
    };
    onShellsChanged(show);
    show();
    row.append(lbl, input, hint, where, problems);
    row.dataset.searchLabel = 'Shells file';
    row.dataset.key = 'shellsFile';
    parent.appendChild(row);
  }

  private ensureShellOption(path: string, name?: string): void {
    if (!this.shellSelect) return;
    if (Array.from(this.shellSelect.options).some((o) => o.value === path)) return;
    const option = document.createElement('option');
    option.value = path;
    option.textContent = name ?? (path.replace(/\\/g, '/').split('/').pop() || path);
    this.shellSelect.appendChild(option);
  }

  private ensureFontOption(family: string): void {
    if (!this.fontSelect) return;
    if (Array.from(this.fontSelect.options).some((o) => o.value === family)) return;
    const option = document.createElement('option');
    option.value = family;
    option.textContent = family;
    option.style.fontFamily = `"${family}", monospace`;
    this.fontSelect.appendChild(option);
  }

  /**
   * Updates (updates.ts): the check at start, and a row saying where this copy stands, with Check now or
   * Install and restart, or Restart once a newer program is installed over this one. Shown on the platforms
   * with installers (Windows, Linux, macOS).
   */
  private addUpdates(updates: Updates): void {
    const parent = this.addGroup('updates', 'Updates');
    parent.classList.add('settings-updates-section');
    parent.hidden = true;
    this.addCheckbox(parent, 'checkForUpdates', 'Check for updates at start', false);
    const row = document.createElement('div');
    row.className = 'settings-row settings-updates';
    const text = document.createElement('span');
    text.className = 'settings-label settings-label-wide settings-update-text';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-button settings-update-button';
    let action: 'check' | 'install' | 'restart' | null = null;
    button.addEventListener('click', () => {
      if (action === 'install') updates.install().catch(warnWith('update', 'The update could not be installed:'));
      else if (action === 'restart') updates.restart().catch(warnWith('update', 'Termpaper could not restart:'));
      else if (action === 'check') updates.check().catch(warnWith('update', 'The check for updates failed:'));
    });
    updates.onChange((view) => {
      action = view.button;
      text.textContent = view.text;
      button.hidden = view.button === null;
      button.textContent = view.button === 'install' ? 'Install and restart' : view.button === 'restart' ? 'Restart' : 'Check now';
      button.disabled = view.busy;
      parent.hidden = !view.shown;
      // Shown or hidden during a search: its dividers again; its entry in the table of contents.
      if (this.searchInput.value) this.applySearch(this.searchInput.value);
      else this.toc.refresh();
    });
    row.append(text, button);
    row.dataset.searchLabel = 'Updates';
    parent.appendChild(row);
    updates.loadStatus().catch(warnWith('update', 'update_status failed:'));
  }

  /**
   * Experimental: a checkbox for each experimental feature (contract.json's experimental.flags), with its
   * description and that it applies at the next start. Each saves the whole section, the ids no flag
   * declares as they were (`experimental` in settings.ts). Left out while no flag is declared.
   */
  private addExperimental(): void {
    const flags = experimentalFlags();
    if (flags.length === 0) return;
    const parent = this.addGroup('experimental', 'Experimental');
    for (const flag of flags) {
      const key = `experimental.${flag.id}`;
      const row = document.createElement('div');
      row.className = 'settings-row';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'settings-checkbox';
      // Named by its setting, as the dev harness finds it.
      input.dataset.setting = key;
      const lbl = document.createElement('span');
      lbl.textContent = flag.label;
      row.append(input, lbl);
      input.addEventListener('change', () => {
        this.onChanged('experimental', { ...this.loaded?.experimental, [flag.id]: input.checked });
      });
      // Found by its label, and by the section's name.
      row.dataset.searchLabel = `${flag.label} (Experimental)`;
      row.dataset.key = key;
      parent.appendChild(row);
      this.experimentalBoxes.set(flag.id, input);
      this.addHint(parent, `${flag.description} ${EXPERIMENTAL_HINT}`);
    }
  }

  private addFontPreview(parent: HTMLElement): void {
    const preview = document.createElement('div');
    preview.textContent = 'The quick brown fox 0O 1lI {}[] => !=';
    preview.className = 'settings-font-preview';
    this.fontPreview = preview;
    parent.appendChild(preview);
  }

  private addSeparator(parent: HTMLElement): void {
    const sep = document.createElement('div');
    sep.className = 'settings-separator';
    parent.appendChild(sep);
  }

  /**
   * One of the panel's sections (settings-order.md): a box in the body, with a line between it and the one
   * before, its heading, and an entry in the table of contents; its settings go in the box returned.
   */
  private addGroup(id: string, title: string): HTMLElement {
    const group = document.createElement('div');
    group.className = 'settings-group';
    group.dataset.section = id;
    if (this.body.querySelector('.settings-group')) this.addSeparator(group);
    const heading = document.createElement('div');
    heading.className = 'settings-group-heading';
    heading.textContent = title;
    group.appendChild(heading);
    this.body.appendChild(group);
    this.toc.add(id, title, group);
    return group;
  }

  /**
   * A section of settings under a heading that shows and hides it, hidden at first; its settings go in
   * the element returned.
   */
  private addSection(parent: HTMLElement, title: string): HTMLElement {
    const heading = document.createElement('button');
    heading.type = 'button';
    heading.className = 'settings-expander';
    heading.textContent = title;
    heading.setAttribute('aria-expanded', 'false');
    const section = document.createElement('div');
    section.className = 'settings-section';
    section.hidden = true;
    heading.addEventListener('click', () => {
      section.hidden = !section.hidden;
      heading.setAttribute('aria-expanded', String(!section.hidden));
    });
    heading.dataset.searchLabel = title;
    parent.append(heading, section);
    return section;
  }

  /** A line of small text under the control before it. */
  private addHint(parent: HTMLElement, text: string): HTMLElement {
    const hint = document.createElement('div');
    hint.textContent = text;
    hint.className = 'settings-hint';
    parent.appendChild(hint);
    return hint;
  }

  private addCheckbox(parent: HTMLElement, key: KeysOf<boolean>, label: string, disabled: boolean): HTMLElement {
    const row = document.createElement('div');
    row.className = 'settings-row';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.disabled = disabled;
    input.className = 'settings-checkbox';
    // Named by its setting, as the dev harness finds it.
    input.dataset.setting = key;
    this.controls[key] = input;

    const lbl = document.createElement('span');
    lbl.textContent = label;
    if (disabled) lbl.className = 'settings-dimmed';

    row.appendChild(input);
    row.appendChild(lbl);

    if (disabled) {
      const badge = document.createElement('span');
      badge.textContent = 'Coming soon';
      badge.className = 'settings-badge';
      row.appendChild(badge);
    }

    input.addEventListener('change', () => {
      this.onChanged(key, input.checked);
    });

    row.dataset.searchLabel = label;
    row.dataset.key = key;
    parent.appendChild(row);
    return row;
  }

  /**
   * Screen space, for either background (screen-space.ts): off, with why, where a window cannot know its
   * place; then it shows unticked, whatever is saved.
   */
  private addScreenSpace(parent: HTMLElement): void {
    const why = this.platform.screenSpaceOff ?? null;
    const row = this.addCheckbox(parent, 'backgroundScreenSpace', 'Screen space', false);
    const input = this.controls.backgroundScreenSpace;
    if (why && input) {
      input.disabled = true;
      row.classList.add('settings-block-disabled');
      row.title = why;
    }
    this.screenSpaceHint = this.addHint(parent, why ?? SCREEN_SPACE_HINT);
  }

  /**
   * Why Screen space did not work after all in this window (KWin did not report its place: the background
   * stays in the window), or null: it does.
   */
  showScreenSpaceError(why: string | null): void {
    const hint = this.screenSpaceHint;
    if (!hint || this.platform.screenSpaceOff) return;
    hint.textContent = why ?? SCREEN_SPACE_HINT;
    hint.classList.toggle('settings-error', why !== null);
  }

  /**
   * Page settings, under the webpage's address: its Quality, and the settings the page declares, each saved
   * for the address it has (`backgroundPageOptions`).
   */
  private addPageOptions(parent: HTMLElement): HTMLElement {
    const area = new PageOptionsArea(
      (address, options) => this.onChanged('backgroundPageOptions', withOptions(this.loaded?.backgroundPageOptions, address, options)),
      (address) => optionsOf(this.loaded?.backgroundPageOptions, address),
    );
    this.pageOptions = area;
    area.element.dataset.key = 'backgroundPageOptions';
    parent.appendChild(area.element);
    return area.element;
  }

  /**
   * The background webpage's place: a full path, a `file:` URL or an `http(s)` one. Taken as it is
   * committed (Enter, or leaving the field), not at each key: each change loads the page again.
   */
  private addPageUrl(parent: HTMLElement): HTMLElement {
    const row = document.createElement('div');
    row.className = 'settings-block';
    const lbl = document.createElement('div');
    lbl.textContent = 'Background webpage';
    lbl.className = 'settings-label settings-label-above';
    // Over the address: the previous and next page in its folder, which load as one picked would.
    this.bgPageArrows = new FileArrows('webpage', (url) => {
      input.value = url;
      this.onChanged('backgroundPageUrl', url);
    });
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'settings-text';
    input.dataset.setting = 'backgroundPageUrl';
    input.placeholder = 'A path, file:// or http(s):// address';
    input.addEventListener('change', () => this.onChanged('backgroundPageUrl', input.value.trim()));
    this.bgPageUrl = input;
    // Browse...: a page from a file dialog that opens in the folder of those installed with Termpaper, as a
    // file:// address (background_page.rs `pick_background_page`).
    const browse = document.createElement('button');
    browse.type = 'button';
    browse.className = 'settings-button settings-browse settings-page-browse';
    browse.textContent = 'Browse…';
    browse.addEventListener('click', () => {
      invoke<string | null>('pick_background_page').then((url) => {
        if (!url) return;
        input.value = url;
        this.onChanged('backgroundPageUrl', url);
      }).catch(warnWith('settings', 'Could not pick a background page:'));
    });
    const field = document.createElement('div');
    field.className = 'settings-file-row';
    field.append(input, browse);
    // A local page reads its own folder and the folders under it, never a hidden one.
    const hint = document.createElement('div');
    hint.className = 'settings-hint settings-hint-flush';
    hint.textContent = 'A full path, ~/..., file:// or http(s)://. A local page can read the files of its own folder: give it a folder of its own.';
    // Why the page is not shown, then Load again on a line of its own under it, at the field's left edge.
    const error = document.createElement('div');
    error.className = 'settings-page-error';
    error.hidden = true;
    const why = document.createElement('div');
    why.className = 'settings-hint settings-hint-flush settings-error';
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'settings-button settings-browse';
    again.textContent = 'Load again';
    again.addEventListener('click', () => this.platform.backgroundRetry?.());
    error.append(why, again);
    this.bgPageError = error;
    row.append(this.fileHead(lbl, this.bgPageArrows), field, hint, error);
    row.dataset.searchLabel = 'Background webpage';
    row.dataset.key = 'backgroundPageUrl';
    parent.appendChild(row);
    return row;
  }

  /**
   * A slider from `min` to `max` for a number setting, which is the slider's value divided by `scale`.
   * Dragged by Termpaper (slider.ts); a double click gives it the setting's default.
   */
  private addSlider(
    parent: HTMLElement,
    key: KeysOf<number | undefined>,
    label: string,
    min: number,
    max: number,
    step: number,
    format: (v: number) => string,
    scale = 1,
    indent?: number,
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = 'settings-block';
    if (indent) row.style.paddingLeft = `${indent}px`;

    const labelRow = document.createElement('div');
    labelRow.className = 'settings-slider-labels';

    const lbl = document.createElement('span');
    lbl.textContent = label;
    lbl.className = 'settings-label';

    const val = document.createElement('span');
    val.textContent = format(min);
    val.className = 'settings-value';
    this.labels[key] = val;

    labelRow.appendChild(lbl);
    labelRow.appendChild(val);

    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.className = 'settings-slider';
    input.dataset.setting = key;
    this.controls[key] = input;
    this.sliderFormats[key] = { format, scale };

    input.addEventListener('input', () => {
      const raw = Number(input.value);
      val.textContent = format(raw);
      this.onChanged(key, raw / scale);
    });
    // The default of a platform's setting is no value: the platform's, which it shows.
    wireSlider(input, () => {
      this.setSlider(key, this.defaultOf(key), true);
      this.onChanged(key, defaultSetting(key));
    });

    row.appendChild(labelRow);
    row.appendChild(input);
    row.dataset.searchLabel = label;
    row.dataset.key = key;
    parent.appendChild(row);
    return row;
  }

  /**
   * A checkbox for a setting whose default is the platform's (`hideScrollbar`): while it is not set it
   * shows the platform's value and says so; once set, a button gives it the platform's back (unset).
   */
  private addSystemCheckbox(parent: HTMLElement, key: 'hideScrollbar', label: string): void {
    const row = document.createElement('div');
    row.className = 'settings-row';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'settings-checkbox';
    // Named by its setting, as the dev harness finds it.
    input.dataset.setting = key;
    this.controls[key] = input;
    const lbl = document.createElement('span');
    lbl.textContent = label;
    lbl.className = 'settings-label-wide';
    const system = document.createElement('button');
    system.type = 'button';
    system.className = 'settings-button settings-system';
    system.addEventListener('click', () => this.onChanged(key, undefined));
    this.systemButtons[key] = system;
    input.addEventListener('change', () => this.onChanged(key, input.checked));
    row.append(input, lbl, system);
    row.dataset.searchLabel = label;
    row.dataset.key = key;
    parent.appendChild(row);
  }

  /** A slider's default: its setting's, or for a platform's setting the platform's. */
  private defaultOf(key: KeysOf<number | undefined>): number {
    return (defaultSetting(key) as number | undefined) ?? platformScrollBar().width;
  }

  private addColorPicker(parent: HTMLElement, key: KeysOf<string>, label: string): void {
    const row = document.createElement('div');
    row.className = 'settings-row';

    const lbl = document.createElement('span');
    lbl.textContent = label;
    lbl.className = 'settings-label settings-label-wide';

    const hexLabel = document.createElement('span');
    hexLabel.className = 'settings-mono';
    this.labels[key] = hexLabel;

    const input = document.createElement('input');
    input.type = 'color';
    input.className = 'settings-color';
    this.controls[key] = input;

    input.addEventListener('input', () => {
      hexLabel.textContent = input.value;
      this.onChanged(key, input.value);
    });

    row.appendChild(lbl);
    row.appendChild(hexLabel);
    row.appendChild(input);
    row.dataset.searchLabel = label;
    row.dataset.key = key;
    parent.appendChild(row);
  }

  /**
   * The title bar row's colour (`windowChromeColor`, src/chrome.ts): while it is not set the picker shows
   * the platform's, its System button dim; once set, that button gives it the platform's back (unset).
   */
  private addChromeColorPicker(parent: HTMLElement): void {
    const key = 'windowChromeColor';
    const row = document.createElement('div');
    row.className = 'settings-row';
    const lbl = document.createElement('span');
    lbl.textContent = 'Window chrome color';
    lbl.className = 'settings-label settings-label-wide';
    // Its value is the picker's title, not a label beside it: the row has the System button too.
    const input = document.createElement('input');
    input.type = 'color';
    input.className = 'settings-color';
    // Off in the system's frame, whose strip has the system's colour.
    const off = !!this.platform.systemFrame;
    input.disabled = off;
    if (off) lbl.classList.add('settings-dimmed');
    this.controls[key] = input;
    input.addEventListener('input', () => {
      input.title = input.value;
      this.onChanged(key, input.value);
    });
    const system = document.createElement('button');
    system.type = 'button';
    system.className = 'settings-button settings-system';
    system.addEventListener('click', () => this.onChanged(key, undefined));
    this.systemButtons[key] = system;
    row.append(lbl, input, system);
    row.dataset.searchLabel = 'Window chrome color';
    row.dataset.key = key;
    parent.appendChild(row);
  }

  private addFilePicker(parent: HTMLElement, key: KeysOf<string>, label: string): HTMLElement {
    const row = document.createElement('div');
    row.className = 'settings-block';

    const lbl = document.createElement('div');
    lbl.textContent = label;
    lbl.className = 'settings-label settings-label-above';

    const controlRow = document.createElement('div');
    controlRow.className = 'settings-file-row';

    const filenameEl = document.createElement('span');
    filenameEl.textContent = 'None';
    filenameEl.className = 'settings-mono settings-filename';
    this.bgImageFilenameEl = filenameEl;

    const browseBtn = document.createElement('button');
    browseBtn.textContent = '...';
    browseBtn.className = 'settings-button settings-browse';
    browseBtn.addEventListener('click', () => {
      invoke<string | null>('pick_image_file').then((path) => {
        if (path) {
          this.onChanged(key, path);
          this.displayFilename(path);
          this.updateBgOpacityEnabled(true);
        }
      }).catch(warnWith('settings', 'Could not pick an image:'));
    });

    const clearBtn = document.createElement('button');
    clearBtn.textContent = '\u00d7';
    clearBtn.className = 'settings-button settings-clear';
    clearBtn.addEventListener('click', () => {
      this.onChanged(key, '');
      this.displayFilename('');
      this.updateBgOpacityEnabled(false);
    });

    controlRow.appendChild(filenameEl);
    controlRow.appendChild(browseBtn);
    controlRow.appendChild(clearBtn);
    // Over the file: the previous and next image in its folder.
    this.bgImageArrows = new FileArrows('image', (path) => {
      this.onChanged(key, path);
      this.displayFilename(path);
      this.updateBgOpacityEnabled(true);
    });
    row.appendChild(this.fileHead(lbl, this.bgImageArrows));
    row.appendChild(controlRow);
    row.dataset.searchLabel = label;
    row.dataset.key = key;
    parent.appendChild(row);
    return row;
  }

  /** A file's label, with the arrows to its folder's previous and next file at its right. */
  private fileHead(lbl: HTMLElement, arrows: FileArrows): HTMLElement {
    const head = document.createElement('div');
    head.className = 'settings-file-head';
    head.append(lbl, arrows.element);
    return head;
  }

  private addSelect<K extends KeysOf<string>>(parent: HTMLElement, key: K, label: string, options: { value: Settings[K]; label: string }[]): void {
    const row = document.createElement('div');
    row.className = 'settings-row';
    const lbl = document.createElement('span');
    lbl.textContent = label;
    lbl.className = 'settings-label settings-label-wide';
    const select = document.createElement('select');
    select.className = 'settings-select';
    for (const opt of options) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      select.appendChild(o);
    }
    this.selects[key] = select;
    select.addEventListener('change', () => {
      const chosen = options.find((o) => o.value === select.value);
      if (chosen) this.onChanged(key, chosen.value);
    });
    row.appendChild(lbl);
    row.appendChild(select);
    row.dataset.searchLabel = label;
    row.dataset.key = key;
    parent.appendChild(row);
  }

  /** Why the background webpage is not shown (null: it is, or none is asked for). */
  showBackgroundError(why: string | null): void {
    const row = this.bgPageError;
    if (!row) return;
    row.hidden = why === null;
    const text = row.querySelector('.settings-error');
    if (text) text.textContent = why ?? '';
  }

  private displayFilename(path: string): void {
    if (!this.bgImageFilenameEl) return;
    if (!path) {
      this.bgImageFilenameEl.textContent = 'None';
    } else {
      const name = path.replace(/\\/g, '/').split('/').pop() || path;
      this.bgImageFilenameEl.textContent = name;
    }
    this.bgImageFilenameEl.classList.toggle('settings-filename-chosen', !!path);
  }

  private updateBgOpacityEnabled(hasImage: boolean): void {
    if (!this.bgOpacityRow) return;
    // Dimmed, its slider off, without an image or a page.
    this.bgOpacityRow.classList.toggle('settings-block-disabled', !hasImage);
    const input = this.controls.backgroundImageOpacity;
    if (input) input.disabled = !hasImage;
  }

  loadValues(settings: Settings): void {
    this.keyboard?.load(settings.keyBindingLists);
    // As saved: this run's may differ until the next start.
    for (const [id, box] of this.experimentalBoxes) box.checked = settings.experimental[id] === true;
    // Checkboxes
    for (const key of ['windowAudioStartsMuted', 'showLaunchWindow', 'paneHeaderHoverOnly', 'windowMica', 'paneShowsTimeModified', 'detailedLog', 'checkForUpdates', 'viewTabOnHover', 'warnMultiLinePaste', 'shiftRightClickToProgram', 'programsSetClipboard', 'rememberCommands', 'hideBarWhenMaximized'] as const) {
      if (this.controls[key]) this.controls[key].checked = settings[key];
    }
    if (this.controls.showTabActivity) {
      this.controls.showTabActivity.checked = settings.showTabActivity;
    }
    if (this.controls.equalizePanes) {
      this.controls.equalizePanes.checked = settings.equalizePanes;
    }

    // Sliders
    for (const key of Object.keys(this.sliderFormats) as KeysOf<number | undefined>[]) this.setSlider(key, settings[key] ?? this.defaultOf(key));

    // Hide scroll bar: the system's value while unset, said so; a button to go back to it once set. The
    // width: its default (12 px on every platform, scrollbar.rs) while unset, said so.
    const system = platformScrollBar();
    const hide = this.controls.hideScrollbar;
    if (hide) hide.checked = settings.hideScrollbar ?? system.hide;
    const hideSystem = this.systemButtons.hideScrollbar;
    if (hideSystem) {
      hideSystem.textContent = settings.hideScrollbar === undefined ? 'System' : `System: ${system.hide ? 'On' : 'Off'}`;
      hideSystem.disabled = settings.hideScrollbar === undefined;
    }
    const width = this.labels.scrollbarWidth;
    if (width && settings.scrollbarWidth === undefined && !(this.controls.scrollbarWidth && isDragging(this.controls.scrollbarWidth))) {
      width.textContent += ' (default)';
    }

    // Font
    if (this.fontSelect) {
      this.ensureFontOption(settings.fontFamily);
      this.fontSelect.value = settings.fontFamily;
    }
    if (this.fontPreview) {
      this.fontPreview.style.fontFamily = fontStack(settings.fontFamily);
      this.fontPreview.style.fontSize = `${settings.fontSize}px`;
    }

    // Color pickers
    this.setColor('backgroundColor', settings.backgroundColor);
    this.setColor('defaultTextColor', settings.defaultTextColor);
    // The chrome's: the platform's while unset, its System button dim; that button goes back to it once set.
    const chrome = this.controls.windowChromeColor;
    const chromeSystem = this.systemButtons.windowChromeColor;
    const chromeUnset = settings.windowChromeColor === undefined;
    if (chrome) {
      chrome.value = (!this.platform.systemFrame && settings.windowChromeColor) || platformChrome().active;
      chrome.title = chrome.value;
    }
    if (chromeSystem) {
      chromeSystem.textContent = 'System';
      chromeSystem.title = `The system's: ${platformChrome().active}`;
      chromeSystem.disabled = chromeUnset || !!this.platform.systemFrame;
    }

    // Background: an image or a webpage, the other's rows hidden; the opacity is either's.
    const page = settings.backgroundType === 'webpage';
    for (const row of this.bgImageRows) row.hidden = page;
    for (const row of this.bgPageRows) row.hidden = !page;
    this.displayFilename(settings.backgroundImagePath);
    this.bgImageArrows?.show(settings.backgroundImagePath);
    this.bgPageArrows?.show(settings.backgroundPageUrl);
    if (this.bgPageUrl && document.activeElement !== this.bgPageUrl) this.bgPageUrl.value = settings.backgroundPageUrl;
    this.loaded = settings;
    this.pageOptions?.show(page ? settings.backgroundPageUrl : '');
    if (this.controls.backgroundPageNetwork) this.controls.backgroundPageNetwork.checked = settings.backgroundPageNetwork;
    if (this.controls.backgroundSound) this.controls.backgroundSound.checked = settings.backgroundSound;
    if (this.controls.backgroundSoftwareGl) this.controls.backgroundSoftwareGl.checked = settings.backgroundSoftwareGl;
    if (this.controls.backgroundScreenSpace) this.controls.backgroundScreenSpace.checked = settings.backgroundScreenSpace && !this.platform.screenSpaceOff;
    this.updateBgOpacityEnabled(page ? !!settings.backgroundPageUrl.trim() : !!settings.backgroundImagePath);

    // Select controls
    for (const key of ['theme', 'spawnBehavior', 'frozenContentCapture', 'windowFrame', 'backgroundType', 'focusedCursor', 'unfocusedCursor', 'allowPageContent'] as const) {
      const select = this.selects[key];
      if (select) select.value = settings[key];
    }
    if (this.shellSelect) {
      this.ensureShellOption(settings.defaultShell);
      this.shellSelect.value = settings.defaultShell;
      this.showShellIcon();
    }
    if (this.shellsFileInput && document.activeElement !== this.shellsFileInput) this.shellsFileInput.value = settings.shellsFile;
    if (this.frameHint) this.frameHint.textContent = frameHintText(settings.windowFrame, !!this.platform.systemFrame);
    // Rows shown or hidden by these (Background type's): the search's dividers again; the table of contents.
    if (this.searchInput.value) this.applySearch(this.searchInput.value);
    else this.toc.refresh();
  }

  /** Show `value` of `key` on its slider; not on one being dragged (its value is the pointer's) unless `always`. */
  private setSlider(key: KeysOf<number | undefined>, value: number, always = false): void {
    const input = this.controls[key];
    const shown = this.sliderFormats[key];
    if (!input || !shown || (!always && isDragging(input))) return;
    const raw = Math.round(value * shown.scale);
    input.value = String(raw);
    const label = this.labels[key];
    if (label) label.textContent = shown.format(raw);
  }

  private setColor(key: KeysOf<string>, value: string): void {
    const input = this.controls[key];
    if (input) {
      input.value = value;
      const label = this.labels[key];
      if (label) label.textContent = value;
    }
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
   * selected (settings-keynav.ts: a printable key starts a search), and
   * while it is open: Esc closes it and goes no further (never to a shell); a press of any button
   * outside it closes it and goes on to what it lands on; a press in a program's page closes it too.
   */
  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    // Asked again at each opening: a package may have been upgraded under this run meanwhile.
    this.platform.updates?.loadStatus(true).catch(warnWith('update', 'update_status failed:'));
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

  /** The search emptied: every setting shows again. */
  private clearSearch(): void {
    this.searchInput.value = '';
    this.applySearch('');
  }
}
