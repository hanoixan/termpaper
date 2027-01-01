/**
 * The Settings panel's rows: a section's box and heading, and each kind of control a setting has
 * (checkbox, drop-down list, slider, color picker, the platform's checkbox), each named by its setting
 * and kept by it, so the panel can show the settings as loaded. The sections (settings-sections/) are
 * built from these.
 */
import type { FileArrows } from './background-files';
import type { Settings } from './settings';
import { defaultSetting } from './settings';
import { isDragging, wireSlider } from './slider';
import { platformScrollBar } from './scroll-bar';
import type { SettingsToc } from './settings-toc';
import type { Updates } from './updates';
import type { ThisTabSettings } from './settings-sections/this-tab';

/** The settings whose value is of type `T`. */
export type KeysOf<T> = { [K in keyof Settings]-?: Settings[K] extends T ? K : never }[keyof Settings];
/** The settings whose default is the platform's: absent from settings.json until set here. */
type PlatformKey = 'hideScrollbar' | 'scrollbarWidth' | 'windowChromeColor';

/** A setting changed in the panel: its key, and its new value. */
export type SettingChanged = <K extends keyof Settings>(key: K, value: Settings[K]) => void;

/** What this window can do, for the settings that need it, and the panel's place in it. */
export interface PanelPlatform {
  /** The window's opacity can be set and shows (window_platform): its slider is left out otherwise. */
  windowOpacity: boolean;
  /**
   * The window has the system's frame (src/frame.ts): its strip is in the system's color, so Window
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
  /** The selected tab's own settings (Settings' This Tab part); none: shown off and disabled. */
  thisTab?: ThisTabSettings;
}

/** What a section's builder has: the rows to build with, and the panel's state it needs. */
export interface SectionContext {
  readonly rows: SettingsRows;
  readonly platform: PanelPlatform;
  readonly onChanged: SettingChanged;
  /** The settings as last loaded: the options saved for the page's address, and the experimental flags, are in them. */
  loaded(): Settings | null;
  /** The settings now loaded, kept for `loaded` (the Background section sets them as it shows them). */
  setLoaded(settings: Settings): void;
  /** Rows shown or hidden: the search's dividers again (while searching), and the table of contents. */
  refreshSearch(): void;
  /** Shows and focuses Startup's Restart Termpaper button (a search cleared first), without pressing it. */
  revealRestart(): void;
  /** Shows and focuses setting `key`'s control (a search cleared first), without changing it. */
  revealSetting(key: keyof Settings): void;
}

/** Shows a section's settings as loaded (`SettingsPanel.loadValues`). */
export type SectionLoader = (settings: Settings) => void;

/** How a slider shows its value, and what its setting is of it (`scale`: the setting times it is the slider's value). */
interface SliderFormat {
  format: (v: number) => string;
  scale: number;
}

/** The checkboxes `loadCheckboxes` shows (the platform's and the sections' own are shown by them). */
const CHECKBOXES = [
  'windowAudioStartsMuted', 'showLaunchWindow', 'paneHeaderHoverOnly', 'windowMica', 'paneShowsTimeModified', 'detailedLog', 'checkForUpdates', 'includeRcs', 'maximizeFocusedPaneByDefault',
  'viewTabOnHover', 'warnMultiLinePaste', 'shiftRightClickToProgram', 'programsSetClipboard', 'rememberCommands', 'hideBarWhenMaximized',
  'showTabActivity', 'equalizePanes', 'backgroundPageNetwork', 'backgroundSound', 'backgroundSoftwareGl',
] as const;

/** The drop-down lists `loadSelects` shows. */
const SELECTS = ['theme', 'spawnBehavior', 'frozenContentCapture', 'windowFrame', 'backgroundType', 'focusedCursor', 'unfocusedCursor', 'allowPageContent', 'scrollbackLines'] as const;

/** The panel's rows, and its controls by setting. */
export class SettingsRows {
  /** The checkboxes, sliders and color pickers, by setting. */
  readonly controls: Partial<Record<keyof Settings, HTMLInputElement>> = {};
  /** The drop-down lists, by setting. */
  readonly selects: Partial<Record<keyof Settings, HTMLSelectElement>> = {};
  readonly labels: Partial<Record<keyof Settings, HTMLElement>> = {};
  /** Each slider's format and scale, by setting. */
  private readonly sliderFormats: Partial<Record<keyof Settings, SliderFormat>> = {};
  /** The platform's settings' buttons that give them the platform's value back, shown while one is set. */
  readonly systemButtons: Partial<Record<PlatformKey, HTMLButtonElement>> = {};

  constructor(private readonly body: HTMLElement, private readonly toc: SettingsToc, private readonly onChanged: SettingChanged) {}

  private addSeparator(parent: HTMLElement): void {
    const sep = document.createElement('div');
    sep.className = 'settings-separator';
    parent.appendChild(sep);
  }

  /**
   * One of the panel's sections (settings-order.md): a box in the body, with a line between it and the one
   * before, its heading, and an entry in the table of contents; its settings go in the box returned.
   */
  addGroup(id: string, title: string): HTMLElement {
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
  addSection(parent: HTMLElement, title: string): HTMLElement {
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
  addHint(parent: HTMLElement, text: string): HTMLElement {
    const hint = document.createElement('div');
    hint.textContent = text;
    hint.className = 'settings-hint';
    parent.appendChild(hint);
    return hint;
  }

  addCheckbox(parent: HTMLElement, key: KeysOf<boolean>, label: string): HTMLElement {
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

    row.appendChild(input);
    row.appendChild(lbl);

    input.addEventListener('change', () => {
      this.onChanged(key, input.checked);
    });

    row.dataset.searchLabel = label;
    row.dataset.key = key;
    parent.appendChild(row);
    return row;
  }

  /**
   * A slider from `min` to `max` for a number setting, which is the slider's value divided by `scale`.
   * Dragged by Termpaper (slider.ts); a double click gives it the setting's default.
   */
  addSlider(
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
  addSystemCheckbox(parent: HTMLElement, key: 'hideScrollbar', label: string): void {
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
  defaultOf(key: KeysOf<number | undefined>): number {
    return (defaultSetting(key) as number | undefined) ?? platformScrollBar().width;
  }

  addColorPicker(parent: HTMLElement, key: KeysOf<string>, label: string): void {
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

  addSelect<K extends KeysOf<string>>(parent: HTMLElement, key: K, label: string, options: { value: Settings[K]; label: string }[]): void {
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

  /** A file's label, with the arrows to its folder's previous and next file at its right. */
  fileHead(lbl: HTMLElement, arrows: FileArrows): HTMLElement {
    const head = document.createElement('div');
    head.className = 'settings-file-head';
    head.append(lbl, arrows.element);
    return head;
  }

  /** The plain checkboxes, as loaded. */
  loadCheckboxes(settings: Settings): void {
    for (const key of CHECKBOXES) {
      if (this.controls[key]) this.controls[key].checked = settings[key];
    }
  }

  /** Every slider, as loaded (a platform's setting unset: the platform's value). */
  loadSliders(settings: Settings): void {
    for (const key of Object.keys(this.sliderFormats) as KeysOf<number | undefined>[]) this.setSlider(key, settings[key] ?? this.defaultOf(key));
  }

  /** The drop-down lists, as loaded. */
  loadSelects(settings: Settings): void {
    for (const key of SELECTS) {
      const select = this.selects[key];
      if (select) select.value = settings[key];
    }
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

  /** Show `value` of `key` on its color picker, and its hex beside it. */
  setColor(key: KeysOf<string>, value: string): void {
    const input = this.controls[key];
    if (input) {
      input.value = value;
      const label = this.labels[key];
      if (label) label.textContent = value;
    }
  }
}

/** A slider's value in percent. */
export const percent = (v: number) => `${v}%`;
/** A slider's value in px. */
export const px = (v: number) => `${v}px`;
