import { parseKeyBindings, type KeyBindings } from './keys/bindings';
import { contentModeOf, DEFAULT_CONTENT_MODE, type ContentMode } from './protocol/content-mode';
import { parsePageOptionsMap, withoutRemoved, type PageOptions } from './background-options';
import { invoke } from './invoke';
import type { ITheme } from '@xterm/xterm';
import { PANE_BAR_TEXT_DEFAULT_PT, PANE_BAR_TEXT_MAX_PT, PANE_BAR_TEXT_MIN_PT, stableStringify } from './layout';
import { type CaptureMethod, parseCaptureMethod } from './freeze/policy';
import { describeError, log, warnWith } from './log';
import { applyChrome, parseHex } from './chrome';
import { imagePad, onScreenGeometry, paddedPlacement, screenGeometry, setScreenSpaceWanted } from './screen-space';
import {
  clampTabSize, TAB_TITLE_DEFAULT_PT, TAB_TITLE_MAX_PT, TAB_WIDTH_DEFAULT_PX,
  TAB_WIDTH_MAX_PX, TAB_WIDTH_MIN_PX, TAB_MARGIN_DEFAULT_PX, TAB_MARGIN_MAX_PX, TAB_MARGIN_MIN_PX, TAB_PADDING_DEFAULT_PX, TAB_PADDING_MAX_PX, TAB_PADDING_MIN_PX, TAB_RADIUS_DEFAULT_PX,
  TAB_RADIUS_MAX_PX, TAB_RADIUS_MIN_PX, FOCUS_OUTLINE_DEFAULT_COLOR, FOCUS_OUTLINE_STYLES, type FocusOutlineColor,
  type FocusOutlineStyle,
} from './tab-look';
import { experimentalDefaults, parseExperimental } from './experimental';
import { parseHintPatterns, type UserPattern } from './hints/patterns';
import { cursorChoice, FOCUSED_CURSORS, UNFOCUSED_CURSORS, type FocusedCursor, type UnfocusedCursor } from './cursor-style';
import { themeMode, themeSettingOf, type ThemeSetting } from './theme';
import { parseColorScheme, schemeFor, type AnsiColor, type ColorScheme, type ColorSchemeSetting } from './color-scheme';

/** Settings' Minimum Unfocused Pane Size: its range's top, and its default (about 4 rows of the default font). */
export const MIN_UNFOCUSED_PANE_MAX_PX = 512;
export const MIN_UNFOCUSED_PANE_DEFAULT_PX = 64;

export interface Settings {
  /** Each new window starts with its audio muted (spec 4.4). */
  windowAudioStartsMuted: boolean;
  /**
   * The launch window at a plain start (launch-popup.ts): a new window in a shell, a window set, or the
   * last state. Off, Termpaper starts in `defaultShell`. A settings.json with only the old
   * `restoreSession` off is moved once (`parseSettings`): off here too.
   */
  showLaunchWindow: boolean;
  /** The shell a new window or tab starts in when none is chosen: a path from list_shells; '' for the first listed. */
  defaultShell: string;
  /**
   * The user's shells file (reference/designs/shell-config.md), which adds to Termpaper's shells or changes
   * them by id: a full path, `~/...`, or one relative to the config folder; '' for the config folder's
   * shells.json. Read in Rust (shell.rs `user_file_in`), which takes it from settings.json itself.
   */
  shellsFile: string;
  windowOpacity: number;
  /**
   * Settings' Theme (theme.ts): System (the default), Light or Dark. The app resolves it to the mode the
   * window is drawn in (src-tauri/src/theme.rs), and reads it from settings.json at start; a change in
   * Settings is told to it at once (`applyAll`).
   */
  theme: ThemeSetting;
  /**
   * The panes' color scheme (color-scheme.ts): one for both modes, or a pair `{ light, dark }`. Absent
   * (the default), Background color and Default text color where either is set, else the default pair
   * (Catppuccin Latte in the light mode, those two colors' defaults in the dark).
   */
  colorScheme?: ColorSchemeSetting;
  backgroundColor: string;
  /** What is behind the panes: the image (`backgroundImagePath`), or a webpage (`backgroundPageUrl`). */
  backgroundType: BackgroundType;
  backgroundImagePath: string;
  /** How much of the image or the page shows through the background color, 0 to 100. */
  backgroundImageOpacity: number;
  /**
   * The background webpage (background-page.ts): a local page (a full path or a `file:` URL) or an
   * `http(s)` one; '' for none.
   */
  backgroundPageUrl: string;
  /**
   * The background webpage may use the network as any page does. Off, only its own document loads, and
   * nothing else from the network (src-tauri/src/background_page.rs).
   */
  backgroundPageNetwork: boolean;
  /**
   * A background webpage that reacts to sound is given the system's (a spectrum and a level, never its
   * samples: src-tauri/src/system_sound.rs). Off, nothing is captured, and such a page moves by itself.
   */
  backgroundSound: boolean;
  /**
   * A background webpage animates where WebGL is drawn in software (no GPU: SwiftShader, llvmpipe, WARP).
   * Off, such a page shows its still picture, which costs nothing; on, it runs on the CPU.
   */
  backgroundSoftwareGl: boolean;
  /**
   * Each background webpage's options, by its address: its quality and the values of the settings it
   * declares (background-options.ts). A page with none saved has its own defaults.
   */
  backgroundPageOptions: Record<string, PageOptions>;
  /**
   * The background (image or webpage) spans the whole desktop, every monitor, as one picture, and each
   * window shows its own part of it (screen-space.ts). Off where a window cannot know its place.
   */
  backgroundScreenSpace: boolean;
  defaultTextColor: string;
  /** The color overrides (Settings' Color override), on every color the terminals draw (`terminalColorTransform`) and the background. */
  overrideTemperature: number;
  overrideSaturation: number;
  /**
   * Brightness, 0 to 100: 50 is normal, below darkens toward black (0), above brightens as the old
   * `overrideBrightness` (0 normal) did from 1 to 100. A settings.json with only the old key is moved
   * once (`parseSettings`): the old v is 50 + v/2.
   */
  overrideBrightnessLevel: number;
  overrideContrast: number;
  showTabActivity: boolean;
  /** Hovering a tab shows its view until the mouse leaves it (tab-hover.ts). */
  viewTabOnHover: boolean;
  /**
   * The tabs' title size in pt; 0 shows no title (tab-look.ts). The shell line's size (`tabShellSizePt`) went
   * with the shell line, a tab showing its shell's icon instead: a saved value is not a key, so not taken.
   */
  tabTitleSizePt: number;
  /** A tab's width in px, TAB_WIDTH_MIN_PX to TAB_WIDTH_MAX_PX. */
  tabWidth: number;
  /** The room above the tabs and left of the first in px, TAB_MARGIN_MIN_PX to TAB_MARGIN_MAX_PX (tab-look.ts). */
  tabMargin: number;
  /** More room round each tab's title in px, TAB_PADDING_MIN_PX to TAB_PADDING_MAX_PX: the tabs grow (tab-look.ts). */
  tabPadding: number;
  /** The radius of a tab's upper corners in px, TAB_RADIUS_MIN_PX to TAB_RADIUS_MAX_PX. */
  tabCornerRadius: number;
  /** The line round a focused tab, and the new tab and new window buttons (tab-look.ts). */
  focusOutlineStyle: FocusOutlineStyle;
  /** Its color: the tabs' font color, or `focusOutlineCustomColor`. */
  focusOutlineColor: FocusOutlineColor;
  /** The custom color, #rrggbb: the lighter orange of the logo by default. */
  focusOutlineCustomColor: string;
  spawnBehavior: string;
  /** A new tab's Maximize Focused Pane (Settings' This Tab sets a tab's own). */
  maximizeFocusedPaneByDefault: boolean;
  /**
   * With Maximize Focused Pane on, the least an unfocused pane's text area is, across and down, in px
   * (0 to MIN_UNFOCUSED_PANE_MAX_PX): its bar, padding and scroll bar's gutter come on top (split-view-leaf.ts `minPanePx`).
   */
  minUnfocusedPaneSize: number;
  terminalPadding: number;
  fontFamily: string;
  fontSize: number;
  equalizePanes: boolean;
  /**
   * The text size in pt of the bar at the top of each pane; its height follows (layout.ts paneHeaderMetrics).
   * It replaced the bar's height (`paneHeaderHeight`), whose saved value is not taken: everyone gets 9 pt.
   */
  paneBarTextSizePt: number;
  /** Show the pane bar only while the mouse is over the pane. */
  paneHeaderHoverOnly: boolean;
  /** Rows in the live strip shown while a pane is scrolled back; 0 is off. */
  miniSplitRows: number;
  /** The cursor in the pane with the keyboard, and in the others (cursor-style.ts). */
  focusedCursor: FocusedCursor;
  unfocusedCursor: UnfocusedCursor;
  /** Settings' Show Time Last Modified: the pane bar shows when its pane last changed (pane-header.ts). Off by default. */
  paneShowsTimeModified: boolean;
  /**
   * Settings' Scrollback: the most rows of history a pane keeps, as a whole number, or "unlimited" (the
   * default). The newest 10,000 stay in memory, the older ones in a file on disk (scrollback-store.ts).
   */
  scrollbackLines: string;
  /**
   * Allow Page Content (RFC 6.7, protocol/content-mode.ts): Ask First (the default), Always or Ignore. It
   * replaced "Always allow content from programs" (alwaysAllowContent), whose saved value is dropped.
   */
  allowPageContent: ContentMode;
  /**
   * Settings > Keyboard: the lists of keys of Termpaper's own actions the user changed (keys/bindings.ts); the
   * rest are their platform's defaults. The older `keyBindings` is not read (no key name of it is kept): keys
   * changed before the lists start again at the defaults.
   */
  keyBindingLists: KeyBindings;
  /** How ended line feed content is frozen to a still: page render (default) or screen capture (spec 2.6). */
  frozenContentCapture: CaptureMethod;
  /**
   * The panes' scroll bar is transparent while not used (scroll-bar.ts). Absent (the default), the
   * platform's own setting, read at each start; set in Settings, it is stored.
   */
  hideScrollbar?: boolean;
  /** The panes' scroll bar width in px, 2 to 16. Absent (the default), the platform's, clamped to that range. */
  scrollbarWidth?: number;
  /**
   * The title bar row's color, `#rrggbb` (src/chrome.ts). Absent (the default), the platform's own chrome
   * color, read at each start and followed as it changes.
   */
  windowChromeColor?: string;
  /**
   * The windows' frame (src/frame.ts): Termpaper's own title bar, or the system's frame and window buttons
   * with the tab strip beside or below them. Read by the app at start: a change applies at the next start.
   */
  windowFrame: WindowFrame;
  /** Windows, in the system's frame: Mica under the tab strip, else the frame's color. */
  windowMica: boolean;
  /** Full screen mode (full-screen.ts): a maximized window hides its bar until the mouse is at its top edge. */
  hideBarWhenMaximized: boolean;
  /**
   * Detailed log (for bug reports): termpaper.log gets info lines too, not only warnings and errors
   * (src-tauri/src/applog.rs). The app follows settings.json, so it applies at once.
   */
  detailedLog: boolean;
  /** The first window asks GitHub's releases for a later Termpaper a while after the start (updates.ts). */
  checkForUpdates: boolean;
  /**
   * A check for updates offers the latest release or release candidate, whichever GitHub created last, not
   * only the latest release (src-tauri/src/update_channel.rs).
   */
  includeRcs: boolean;
  /** A question before a paste of more than one line into a program that has not asked for bracketed paste (paste-warning.ts). */
  warnMultiLinePaste: boolean;
  /**
   * Shift+right click on a pane's text is the program's, as a right click with Shift (pane-right-click.ts), not
   * the pane menu's; on the pane's bar it still opens the menu.
   */
  shiftRightClickToProgram: boolean;
  /** Each pane keeps the commands typed at its prompt, as its shell marks them, in its menu (command-history.ts). */
  rememberCommands: boolean;
  /**
   * Hints' own patterns (experimental `hints`, hints/patterns.ts): each a regular expression and what choosing a
   * match does (open, copy, editor, preview). Edited in settings.json.
   */
  hintPatterns: UserPattern[];
  /**
   * The URL a hint's file:line opens (experimental `hints`), with {file}, {line} and {col}: an editor's own
   * scheme, such as vscode://file/{file}:{line}:{col}. Empty: the file opens as a path does.
   */
  hintsEditorUrl: string;
  /** A program may set the clipboard with OSC 52 (osc52.ts): on by default; off, such a set is refused. Reading it is never allowed. */
  programsSetClipboard: boolean;
  /**
   * The experimental features (experimental.ts, contract.json's experimental.flags), by id: each declared one
   * true or false (off by default), and ids no flag declares kept as they were, unread. Read once, as
   * Termpaper starts: the run keeps what it found (`isExperimentalEnabled`), and a change applies at the next.
   */
  experimental: Record<string, unknown>;
}

/** What Settings' Background type is: an image or a webpage. */
export type BackgroundType = 'image' | 'webpage';

/** The windows' frame: Termpaper's (today's look) or the system's. */
export type WindowFrame = 'termpaper' | 'system';

const DEFAULTS: Readonly<Settings> = {
  windowAudioStartsMuted: true,
  showLaunchWindow: true,
  defaultShell: '',
  shellsFile: '',
  windowOpacity: 100,
  theme: 'system',
  backgroundColor: '#1e1e2e',
  backgroundType: 'image',
  backgroundImagePath: '',
  backgroundImageOpacity: 100,
  backgroundPageUrl: '',
  backgroundPageNetwork: false,
  backgroundSound: false,
  backgroundSoftwareGl: false,
  backgroundPageOptions: {},
  backgroundScreenSpace: false,
  defaultTextColor: '#ffffff',
  overrideTemperature: 0,
  overrideSaturation: 0,
  overrideBrightnessLevel: 50,
  overrideContrast: 0,
  showTabActivity: true,
  viewTabOnHover: true,
  tabTitleSizePt: TAB_TITLE_DEFAULT_PT,
  tabWidth: TAB_WIDTH_DEFAULT_PX,
  tabMargin: TAB_MARGIN_DEFAULT_PX,
  tabPadding: TAB_PADDING_DEFAULT_PX,
  tabCornerRadius: TAB_RADIUS_DEFAULT_PX,
  focusOutlineStyle: 'solid',
  focusOutlineColor: 'custom',
  focusOutlineCustomColor: FOCUS_OUTLINE_DEFAULT_COLOR,
  spawnBehavior: 'newWindow',
  maximizeFocusedPaneByDefault: false,
  minUnfocusedPaneSize: MIN_UNFOCUSED_PANE_DEFAULT_PX,
  terminalPadding: 8,
  fontFamily: 'Cascadia Code',
  fontSize: 14,
  equalizePanes: false,
  paneBarTextSizePt: PANE_BAR_TEXT_DEFAULT_PT,
  paneHeaderHoverOnly: false,
  miniSplitRows: 6,
  focusedCursor: 'underline',
  unfocusedCursor: 'faintUnderline',
  paneShowsTimeModified: false,
  scrollbackLines: 'unlimited',
  allowPageContent: DEFAULT_CONTENT_MODE,
  keyBindingLists: {},
  windowFrame: 'system',
  windowMica: false,
  hideBarWhenMaximized: false,
  detailedLog: false,
  checkForUpdates: true,
  includeRcs: false,
  warnMultiLinePaste: true,
  shiftRightClickToProgram: false,
  programsSetClipboard: true,
  rememberCommands: false,
  hintPatterns: [],
  hintsEditorUrl: '',
  experimental: experimentalDefaults(),
  frozenContentCapture: 'page',
};

let current: Settings = { ...DEFAULTS };

/** A setting's default: what it is with no settings.json. */
export function defaultSetting<K extends keyof Settings>(key: K): Settings[K] {
  return DEFAULTS[key];
}

/**
 * Settings from a file's text: known keys over the defaults. Throws if it isn't a JSON object.
 * @internal Exported for its tests.
 */
export function parseSettings(raw: string): Settings {
  // A byte order mark (Windows PowerShell 5.1's UTF-8, older Notepad) is not part of the JSON.
  const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('settings.json is not an object');
  const merged: Settings = { ...DEFAULTS };
  const take = <K extends keyof Settings>(key: K, value: unknown) => {
    // Of the default's type: what the setting is.
    if (typeof value === typeof DEFAULTS[key]) merged[key] = value as Settings[K];
  };
  for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    if (key in parsed) take(key, (parsed as Record<string, unknown>)[key]);
  }
  // Brightness saved before 50 was normal (`overrideBrightness`, 0 normal): the same look on the new
  // scale. Once: what is saved has the new key only, which is taken as it is from then on.
  const old = (parsed as Record<string, unknown>).overrideBrightness;
  if (!('overrideBrightnessLevel' in parsed) && typeof old === 'number' && Number.isFinite(old)) {
    merged.overrideBrightnessLevel = 50 + Math.max(0, Math.min(100, old)) / 2;
  }
  // Restoring turned off before the launch window was (`restoreSession`): Termpaper started in a new
  // window, as it does with the launch window off. Once: what is saved has the new key only.
  if (!('showLaunchWindow' in parsed) && (parsed as Record<string, unknown>).restoreSession === false) merged.showLaunchWindow = false;
  // Pages once installed with Termpaper and since removed: what was saved for them is dropped (an address
  // still set to one shows the page's not-found notice).
  merged.backgroundPageOptions = withoutRemoved(parsePageOptionsMap((parsed as Record<string, unknown>).backgroundPageOptions));
  merged.frozenContentCapture = parseCaptureMethod(merged.frozenContentCapture);
  if (merged.backgroundType !== 'webpage') merged.backgroundType = 'image';
  // The tabs' sizes, within Settings' ranges (tab-look.ts).
  merged.tabTitleSizePt = clampTabSize(merged.tabTitleSizePt, 0, TAB_TITLE_MAX_PT, TAB_TITLE_DEFAULT_PT);
  merged.tabWidth = clampTabSize(merged.tabWidth, TAB_WIDTH_MIN_PX, TAB_WIDTH_MAX_PX, TAB_WIDTH_DEFAULT_PX);
  merged.tabMargin = clampTabSize(merged.tabMargin, TAB_MARGIN_MIN_PX, TAB_MARGIN_MAX_PX, TAB_MARGIN_DEFAULT_PX);
  merged.tabPadding = clampTabSize(merged.tabPadding, TAB_PADDING_MIN_PX, TAB_PADDING_MAX_PX, TAB_PADDING_DEFAULT_PX);
  merged.tabCornerRadius = clampTabSize(merged.tabCornerRadius, TAB_RADIUS_MIN_PX, TAB_RADIUS_MAX_PX, TAB_RADIUS_DEFAULT_PX);
  merged.minUnfocusedPaneSize = Math.round(clampTabSize(merged.minUnfocusedPaneSize, 0, MIN_UNFOCUSED_PANE_MAX_PX, MIN_UNFOCUSED_PANE_DEFAULT_PX));
  // The focused tab's outline: an unknown style or color is the default's, a custom color not #rrggbb too.
  if (!FOCUS_OUTLINE_STYLES.includes(merged.focusOutlineStyle)) merged.focusOutlineStyle = 'solid';
  if (merged.focusOutlineColor !== 'font') merged.focusOutlineColor = 'custom';
  if (typeof merged.focusOutlineCustomColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(merged.focusOutlineCustomColor)) {
    merged.focusOutlineCustomColor = FOCUS_OUTLINE_DEFAULT_COLOR;
  }
  // The pane bar's text size, within Settings' range (the old `paneHeaderHeight` is not a key: dropped).
  merged.paneBarTextSizePt = clampTabSize(merged.paneBarTextSizePt, PANE_BAR_TEXT_MIN_PT, PANE_BAR_TEXT_MAX_PT, PANE_BAR_TEXT_DEFAULT_PT);
  merged.allowPageContent = contentModeOf(merged.allowPageContent);
  merged.keyBindingLists = parseKeyBindings((parsed as Record<string, unknown>).keyBindingLists);
  merged.experimental = parseExperimental((parsed as Record<string, unknown>).experimental);
  merged.hintPatterns = parseHintPatterns((parsed as Record<string, unknown>).hintPatterns);
  merged.focusedCursor = cursorChoice(merged.focusedCursor, FOCUSED_CURSORS, DEFAULTS.focusedCursor);
  merged.unfocusedCursor = cursorChoice(merged.unfocusedCursor, UNFOCUSED_CURSORS, DEFAULTS.unfocusedCursor);
  merged.theme = themeSettingOf(merged.theme);
  merged.scrollbackLines = scrollbackSetting(merged.scrollbackLines);
  // As the app reads it at start (frame.rs): Termpaper's for "termpaper" alone.
  if (merged.windowFrame !== 'termpaper') merged.windowFrame = 'system';
  // The settings with the platform's default (none in DEFAULTS): taken when of their type, else absent.
  const { hideScrollbar, scrollbarWidth, windowChromeColor, colorScheme } = parsed as Record<string, unknown>;
  const scheme = parseColorScheme(colorScheme);
  if (scheme) merged.colorScheme = scheme;
  if (typeof hideScrollbar === 'boolean') merged.hideScrollbar = hideScrollbar;
  if (typeof scrollbarWidth === 'number' && Number.isFinite(scrollbarWidth)) merged.scrollbarWidth = scrollbarWidth;
  if (typeof windowChromeColor === 'string' && parseHex(windowChromeColor)) merged.windowChromeColor = windowChromeColor.toLowerCase();
  return merged;
}

/**
 * Why settings.json could not be read the last time this window read it (at start, or after it changed on
 * disk), or null. While set, the window saves nothing, so the user's file is never replaced: not by the
 * defaults (a window that never read it), nor over a hand edit not yet finished. The Settings panel says
 * so, and offers to replace the file (`replaceUnreadableSettings`). A successful read ends it.
 */
let unreadable: string | null = null;
const unreadableListeners = new Set<(why: string | null) => void>();

export function settingsUnreadable(): string | null {
  return unreadable;
}

/** Calls `listener` whenever settings.json becomes unreadable (why) or readable again (null); a stop function. */
export function onSettingsUnreadable(listener: (why: string | null) => void): () => void {
  unreadableListeners.add(listener);
  return () => unreadableListeners.delete(listener);
}

/** Records the outcome of a read: each change of state is logged once and told to the listeners. */
function setUnreadable(why: string | null): void {
  const was = unreadable;
  unreadable = why;
  if ((was === null) === (why === null)) return;
  if (why !== null) log.warn('settings', 'settings.json could not be read; changes are not saved until it can be:', why);
  else log.warn('settings', 'settings.json can be read again; changes are saved');
  for (const listener of unreadableListeners) listener(why);
}

/** settings.json, read and parsed: the settings, or why not (the read failed, or it does not parse). */
async function readSettingsFile(): Promise<Settings | { why: string }> {
  let raw: string;
  try {
    // A read refused for a moment (another program has the file open) is tried again in Rust first.
    raw = await invoke<string>('read_settings');
  } catch (e) {
    return { why: describeError(e) };
  }
  try {
    return parseSettings(raw);
  } catch (e) {
    return { why: `it does not parse (${describeError(e)})` };
  }
}

export async function loadSettings(): Promise<Settings> {
  const read = await readSettingsFile();
  if ('why' in read) {
    current = { ...DEFAULTS };
    setUnreadable(read.why);
  } else {
    current = read;
    setUnreadable(null);
  }
  return current;
}

/**
 * Re-read settings.json after it changed on disk (edited by hand, or saved by
 * another window) and apply it if it differs. A file that can't be read is
 * ignored, so a half-typed edit never resets anything, and is not saved over.
 */
export async function reloadSettings(): Promise<void> {
  const read = await readSettingsFile();
  if ('why' in read) {
    setUnreadable(read.why);
    return;
  }
  setUnreadable(null);
  const text = stableStringify(read);
  // This window's own earlier write, read back after a newer change here (the file's change is told to
  // every window, the writer too, a moment later): taking it would undo that change (hand check 5, WSL:
  // a mini split dragged off came back at the rows dragged before). The newer one's save is on its way.
  // Its echo ends it and every write before it: the file is past them, so the same text later is a
  // change from elsewhere (another window or a hand edit back to it), and taken. A write unechoed for
  // ECHO_MS is past too.
  const now = Date.now();
  while (written.length > 0 && now - written[0]!.at > ECHO_MS) written.shift();
  const echo = written.findIndex((w) => w.text === text);
  if (echo >= 0) written.splice(0, echo + 1);
  if (text === stableStringify(current) || echo >= 0) return;
  written.length = 0;
  current = read;
  applyAll();
}

/**
 * The Settings panel's "Replace it": the unreadable settings.json is moved aside (settings.json.bad-<time>,
 * never deleted), and the settings in use are saved in its place.
 */
export async function replaceUnreadableSettings(): Promise<void> {
  const aside = await invoke<string | null>('set_aside_settings');
  if (aside) log.warn('settings', `the unreadable settings.json was moved to ${aside}`);
  setUnreadable(null);
  await saveSettings();
}

/** The save being written: writes are async in Rust, so each waits for the one before, and the file ends with the latest. */
let saving: Promise<void> = Promise.resolve();
/**
 * This window's last few writes whose echoes may still come, oldest first, as written and when: their
 * echoes are not changes from elsewhere (`reloadSettings`).
 */
const written: { text: string; at: number }[] = [];
const WRITTEN_KEPT = 8;
/** How long a write's echo is waited for. */
const ECHO_MS = 5000;

/** @internal Exported for its tests. */
export function saveSettings(): Promise<void> {
  if (unreadable !== null) return Promise.resolve();
  const next = saving.then(() => {
    const data = stableStringify(current);
    // The same text again is one write to wait for (one echo may come for both).
    if (written[written.length - 1]?.text === data) written.pop();
    written.push({ text: data, at: Date.now() });
    if (written.length > WRITTEN_KEPT) written.shift();
    return invoke<void>('write_settings', { data });
  });
  saving = next.catch((e) => log.warn('settings', 'Could not save the settings:', e));
  return next;
}

export function getSettings(): Settings {
  return current;
}

export function updateSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  updateSettingSaved(key, value).catch(() => {}); // logged by saveSettings
}

/** Several settings set at once (a theme applied: settings-sections/themes.ts), one save and one apply. */
export function updateSettingsSaved(values: Partial<Settings>): Promise<void> {
  Object.assign(current, values);
  const saved = saveSettings();
  applyAll();
  return saved;
}

/** `updateSetting`, its promise the save (settings.json written), for whoever must know it is on disk. */
export function updateSettingSaved<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
  current[key] = value;
  const saved = saveSettings();
  applyAll();
  return saved;
}

let onSettingsChanged: ((settings: Settings) => void) | null = null;

/** What draws the terminals again once the background behind them shows or goes (window/settings.ts). */
let redrawTerminals: (() => void) | null = null;

/**
 * The terminals drawn again, in the next frame, once the window's background shows or goes (its page shown,
 * its image there or not): the panes and their viewports then turn clear or opaque, and WebKitGTK composites
 * them anew, showing a terminal's WebGL canvas as it last presented a frame. A frame drawn before (when its
 * renderer turned see-through, as Settings changed) stayed on the screen opaque, the page or image showing
 * only round the terminal, until the program wrote again; WebKit's own snapshot of the page had it clear.
 */
export function setRedrawTerminals(redraw: () => void): void {
  redrawTerminals = redraw;
}

let redrawAsked = false;
/** How often the background has changed its look, and the count the terminals were last drawn again for. */
let looksChanged = 0;
let redrawnFor = 0;

export function backgroundLooksChanged(): void {
  looksChanged++;
  if (redrawAsked || !redrawTerminals || typeof requestAnimationFrame === 'undefined') return;
  redrawAsked = true;
  requestAnimationFrame(() => {
    redrawAsked = false;
    const now = looksChanged;
    redrawTerminals?.();
    redrawnFor = now;
  });
}

/** Whether the terminals have been drawn again since the background last changed its look (the dev harness). */
export function terminalsRedrawnOverBackground(): boolean {
  return redrawnFor === looksChanged;
}

export function setOnSettingsChanged(cb: (settings: Settings) => void): void {
  onSettingsChanged = cb;
}

/** The theme last told to the app (`applyAll`): told again only as it changes. */
let themeTold: ThemeSetting | null = null;

/** The app takes the theme (theme.rs `set_theme_setting`): it resolves the mode and tells every window. */
function tellTheme(): void {
  if (current.theme === themeTold) return;
  themeTold = current.theme;
  invoke('set_theme_setting', { theme: current.theme }).catch(warnWith('settings', 'set_theme_setting failed:'));
}

/** The mode changed (theme.ts): the panes and the background take its scheme, the chrome its palette. */
export function themeModeChanged(): void {
  applyAll();
}

/** Every setting applied again as it is (a pane's theme changed: themes/pane-themes.ts). */
export function reapplySettings(): void {
  applyAll();
}

function applyAll(): void {
  tellTheme();
  applyWindowOpacity();
  applyChrome(current);
  applyBackgroundColor();
  // Before the image and the page are placed: they follow the screen's geometry while it is asked for.
  setScreenSpaceWanted(current.backgroundScreenSpace && transparentPanes(current));
  applyBackgroundImage();
  if (onSettingsChanged) onSettingsChanged(current);
}

function applyBackgroundColor(): void {
  const bg = shownBackgroundColor();
  const root = document.getElementById('termpaper-root');
  // Over the background webpage the panes' root holds the color the opacity leaves (`pageOverlay`), once,
  // for every pane and the space between them; the panes themselves are clear.
  if (root) root.style.backgroundColor = pageShown ? pageOverlay() : bg;
  for (const leaf of document.querySelectorAll<HTMLElement>('.split-view-leaf')) {
    if (ownBackgrounds?.style(leaf)) continue;
    leaf.style.backgroundColor = paneColor();
  }
}

/**
 * The panes with a background of their own (pane-backdrop.ts): `style` styles a layer of such a pane (its
 * own, or its mini split's) and says so, false for a layer of the window's; `color` is such a layer's
 * color, null for the window's.
 */
let ownBackgrounds: { style(layer: HTMLElement): boolean; color(layer: Element): string | null } | null = null;

export function setOwnBackgrounds(own: typeof ownBackgrounds): void {
  ownBackgrounds = own;
}

/** The background color over a background, as much as `opacity` (0 to 100) leaves of it: an image's or a page's overlay. */
export function overlayColor(opacity: number): string {
  const [r, g, b] = hexToRgb(shownBackgroundColor());
  return `rgba(${r},${g},${b},${1 - opacity / 100})`;
}

/** Whether Settings offers Window opacity here (window_platform): where it does not, the window is opaque. */
let windowOpacityShows = true;

export function setWindowOpacitySupported(on: boolean): void {
  windowOpacityShows = on;
}

/** The setting's opacity, or 1 where Settings does not offer it: a stored value (a compositor gone since,
 * a settings file from another machine) never dims a window the user cannot change. It is kept, for
 * when it is offered again. */
function applyWindowOpacity(): void {
  const opacity = windowOpacityShows ? current.windowOpacity / 100 : 1;
  invoke('set_window_opacity', { opacity }).catch(warnWith('settings', 'set_window_opacity failed:'));
}

export function applyInitial(): void {
  applyAll();
}

// ---------------------------------------------------------------------------
// Theme computation
// ---------------------------------------------------------------------------

/** The panes' color scheme in the window's mode (color-scheme.ts `schemeFor`). */
function terminalScheme(settings: Settings = current): ColorScheme {
  return schemeFor(settings, themeMode(), DEFAULTS);
}

/**
 * The terminals' theme: the colors as chosen, before the color overrides, which every terminal applies
 * to every color it draws (`terminalColorTransform`): this theme's, the 256-color palette, true color,
 * and those a program sets (OSC 4, 10, 11, 12). So a change of the overrides leaves the theme as it is,
 * and with it the colors a program set (a new theme puts the terminal's palette back to the theme's).
 */
export function computeTerminalTheme(settings: Settings = current): ITheme {
  const scheme = terminalScheme(settings);
  const theme: ITheme = {
    background: scheme.background,
    foreground: scheme.foreground,
    cursor: scheme.foreground,
  };
  for (const key of Object.keys(scheme.ansi) as AnsiColor[]) theme[key] = scheme.ansi[key];
  return theme;
}

function overridesOf(settings: Settings): ColorOverrides {
  return {
    temperature: settings.overrideTemperature,
    saturation: settings.overrideSaturation,
    brightness: settings.overrideBrightnessLevel,
    contrast: settings.overrideContrast,
  };
}

/** The last transform made, and the overrides it is for: the same overrides give the same function. */
let transformMade: { key: string; transform: ((rgb: number) => number) | undefined } | null = null;

/**
 * The color overrides as a terminal's color transform (xterm's `setColorTransform`: 0xRRGGBB in and
 * out), undefined while they change nothing. The same function while the overrides stay the same, so
 * setting it again on every settings change redraws nothing.
 */
export function terminalColorTransform(settings: Settings = current): ((rgb: number) => number) | undefined {
  const overrides = overridesOf(settings);
  const key = JSON.stringify(overrides);
  if (transformMade?.key !== key) {
    transformMade = { key, transform: overridesChangeNothing(overrides) ? undefined : (rgb) => overrideRgb(rgb, overrides) };
  }
  return transformMade.transform;
}

/** The background color as the terminals draw it: through the color overrides. */
export function shownBackgroundColor(): string {
  const overrides = overridesOf(current);
  const { background } = terminalScheme();
  return overridesChangeNothing(overrides) ? background : applyColorOverrides(background, overrides);
}

// ---------------------------------------------------------------------------
// Background image
// ---------------------------------------------------------------------------

let cachedImageDataUrl = '';
let loadedImagePath = '';
/** The image's own size, once decoded: screen space covers the desktop with it (`imagePlacement`). */
let imageSize: { width: number; height: number } | null = null;

/** The image whose size is being decoded (`measureImage`), so it is decoded once. */
let measuring = '';
/** Screen space's image: padded with its edge (`padImage`), and by how much, in the image's px. */
let screenImage: { url: string; pad: { x: number; y: number } } | null = null;

/** The screen space image let go of (its padded copy's blob). */
function dropScreenImage(): void {
  if (screenImage?.url.startsWith('blob:')) URL.revokeObjectURL(screenImage.url);
  screenImage = null;
}

/**
 * The image with each side padded by its edge texels, stretched (`imagePad`): the clamped sampling a
 * texture's CLAMP_TO_EDGE gives, so a window drawn a frame behind its move, or hanging off the desktop,
 * shows the picture's edge carried on, not the background color. Called back with its blob URL and
 * padding, or with the image itself unpadded where a canvas cannot be had or would be too big.
 */
function padImage(img: HTMLImageElement, dataUrl: string, done: (url: string, pad: { x: number; y: number }) => void): void {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const pad = imagePad(w, h);
  const canvas = typeof document === 'undefined' || !pad.x || !pad.y ? null : document.createElement('canvas');
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx || typeof canvas.toBlob !== 'function') {
    done(dataUrl, { x: 0, y: 0 });
    return;
  }
  const { x, y } = pad;
  canvas.width = w + 2 * x;
  canvas.height = h + 2 * y;
  // Each edge's last row or column stretched outward, nearest: its texels, unblended.
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, x, y);
  ctx.drawImage(img, 0, 0, w, 1, x, 0, w, y);
  ctx.drawImage(img, 0, h - 1, w, 1, x, y + h, w, y);
  ctx.drawImage(img, 0, 0, 1, h, 0, y, x, h);
  ctx.drawImage(img, w - 1, 0, 1, h, x + w, y, x, h);
  ctx.drawImage(img, 0, 0, 1, 1, 0, 0, x, y);
  ctx.drawImage(img, w - 1, 0, 1, 1, x + w, 0, x, y);
  ctx.drawImage(img, 0, h - 1, 1, 1, 0, y + h, x, y);
  ctx.drawImage(img, w - 1, h - 1, 1, 1, x + w, y + h, x, y);
  canvas.toBlob((blob) => {
    if (blob) done(URL.createObjectURL(blob), pad);
    else done(dataUrl, { x: 0, y: 0 });
  }, 'image/png');
}

/**
 * The image's own size, and its padded copy (`padImage`), for screen space alone: made once per image, when
 * screen space first needs it.
 */
function measureImage(dataUrl: string): void {
  if (!dataUrl || measuring === dataUrl || typeof Image === 'undefined') return;
  measuring = dataUrl;
  const img = new Image();
  img.onload = () => {
    if (cachedImageDataUrl !== dataUrl) return;
    padImage(img, dataUrl, (url, pad) => {
      if (cachedImageDataUrl !== dataUrl) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
        return;
      }
      dropScreenImage();
      screenImage = { url, pad };
      imageSize = { width: img.naturalWidth, height: img.naturalHeight };
      if (screenGeometry()) applyPaneBackgrounds();
    });
  };
  img.src = dataUrl;
}

/**
 * Whether the panes' text is drawn over a background (their renderers' default background transparent): an
 * image chosen, or a webpage. Until the image or the page shows, the pane's own color is under the text.
 */
export function transparentPanes(s: Settings = current): boolean {
  return s.backgroundType === 'webpage' ? !!s.backgroundPageUrl.trim() : !!s.backgroundImagePath;
}

/** The image the settings show: none while the background is a webpage. */
function imagePath(): string {
  return current.backgroundType === 'image' ? current.backgroundImagePath : '';
}

/** The background webpage shows behind the panes (background-page.ts): their colors let it through. */
let pageShown = false;

/** The background webpage's frame has loaded (true) or is gone (false): the panes' colors follow. */
export function setBackgroundPageShown(on: boolean): void {
  if (on === pageShown) return;
  pageShown = on;
  applyBackgroundColor();
  applyPaneBackgrounds();
}

/**
 * A pane's own color: the background color, or clear over the background webpage (its root has the
 * overlay); a layer of a pane with a background of its own (`layer`), that pane's.
 */
export function paneColor(layer?: Element | null): string {
  const own = layer ? ownBackgrounds?.color(layer) : null;
  if (own) return own;
  return pageShown ? 'transparent' : shownBackgroundColor();
}

/** Over the background webpage: the background color as much as the opacity leaves of it, as the image's overlay. */
function pageOverlay(): string {
  return overlayColor(current.backgroundImageOpacity);
}

function applyBackgroundImage(): void {
  const path = imagePath();
  if (path) {
    if (loadedImagePath !== path) {
      loadedImagePath = path;
      invoke<string>('read_image_base64', { path })
        .then((dataUrl) => {
          cachedImageDataUrl = dataUrl;
          imageSize = null;
          dropScreenImage();
          measuring = '';
          applyPaneBackgrounds();
        })
        .catch((e) => {
          log.warn('settings', 'Could not read the background image:', e);
          loadedImagePath = '';
          cachedImageDataUrl = '';
          imageSize = null;
          dropScreenImage();
          applyPaneBackgrounds();
        });
    } else {
      applyPaneBackgrounds();
    }
  } else {
    loadedImagePath = '';
    cachedImageDataUrl = '';
    imageSize = null;
    dropScreenImage();
    applyPaneBackgrounds();
  }
}

/** What draws the background image: each pane, and each mini split's strip, whole. */
const IMAGE_LAYERS = '.split-view-leaf, .mini-split';

/**
 * Sets the background image on every pane and every mini split's strip (`IMAGE_LAYERS`, `root` itself
 * among them, under `root`: the whole page by default; a mini split opened later gets its own the same
 * way), fixed to the window, so the panes and the strips show one picture. It fills the whole pane, to
 * its bottom: on the terminal's viewport, as it was, it ended where the terminal's rows do, short of the
 * pane's bottom by up to a row and the padding (hand check 4). The viewports are transparent meanwhile
 * (`tp-background-image` on the root, panes.css), so the image shows behind the terminal's text.
 */
export function applyPaneBackgrounds(root: ParentNode = document): void {
  const image = !!cachedImageDataUrl && !pageShown;
  const screen = image ? placeScreenImage() : false;
  const html = document.documentElement.classList;
  const was = `${html.contains('tp-background-image')} ${html.contains('tp-background-page')}`;
  html.toggle('tp-background-image', image);
  // Over the background webpage the panes are clear (their root has the overlay), and a mini split's strip
  // is clear, its pane's text under it hidden (mini-split.ts): the strip shows the page as the pane does.
  html.toggle('tp-background-page', pageShown);
  if (`${image} ${pageShown}` !== was) backgroundLooksChanged();
  const layers = [...root.querySelectorAll<HTMLElement>(IMAGE_LAYERS)];
  if (root instanceof HTMLElement && root.matches(IMAGE_LAYERS)) layers.unshift(root);
  for (const layer of layers) {
    if (ownBackgrounds?.style(layer)) continue;
    layer.style.backgroundColor = paneColor();
    if (image) {
      // The background color over the image, as much as the opacity leaves of it: how much of the image shows.
      const overlay = overlayColor(current.backgroundImageOpacity);
      // In screen space the padded copy (`padImage`), its edge carried on past the picture.
      const url = screen && screenImage ? screenImage.url : cachedImageDataUrl;
      layer.style.backgroundImage = `linear-gradient(${overlay}, ${overlay}), url(${url})`;
      // In screen space the image's layer has the desktop's size and place (`placeScreenImage`), the
      // overlay the window's; else both cover the window.
      layer.style.backgroundSize = screen ? `auto, var(${SCREEN_SIZE})` : 'cover';
      layer.style.backgroundPosition = screen ? `0 0, var(${SCREEN_POSITION})` : 'center';
      layer.style.backgroundRepeat = 'no-repeat';
      layer.style.backgroundAttachment = 'fixed';
    } else {
      layer.style.backgroundImage = '';
      layer.style.backgroundSize = '';
      layer.style.backgroundPosition = '';
      layer.style.backgroundRepeat = '';
      layer.style.backgroundAttachment = '';
    }
  }
}

/** The image's size and place in screen space, as properties on the root that every layer reads. */
const SCREEN_SIZE = '--tp-screen-bg-size';
const SCREEN_POSITION = '--tp-screen-bg-position';
/** The layers are in screen space (their size and place the properties'), as last applied. */
let layersInScreen = false;

/**
 * Screen space: the image's size and place on the desktop, in the window's CSS px, set as the root's
 * properties (`SCREEN_SIZE`, `SCREEN_POSITION`): true while they hold, false for the window's own.
 */
function placeScreenImage(): boolean {
  // Only as Settings asks: a pane's own may want screen space while the window's does not.
  const g = current.backgroundScreenSpace ? screenGeometry() : null;
  const root = document.documentElement;
  // Decoded only once screen space asks for it: placed when it is.
  if (g && !imageSize) measureImage(cachedImageDataUrl);
  if (!g || !imageSize || !screenImage) {
    root.style.removeProperty(SCREEN_SIZE);
    root.style.removeProperty(SCREEN_POSITION);
    layersInScreen = false;
    return false;
  }
  const r = paddedPlacement(g, imageSize.width, imageSize.height, screenImage.pad);
  root.style.setProperty(SCREEN_SIZE, `${r.width}px ${r.height}px`);
  root.style.setProperty(SCREEN_POSITION, `${r.left}px ${r.top}px`);
  layersInScreen = true;
  return true;
}

// Each move of the window (a drag's every step) changes the root's two properties alone; screen space
// begun or left sets every layer again.
onScreenGeometry(() => {
  const image = !!cachedImageDataUrl && !pageShown;
  if (image && layersInScreen && screenGeometry() && imageSize && screenImage) placeScreenImage();
  else applyPaneBackgrounds();
});

// ---------------------------------------------------------------------------
// HSV utilities
// ---------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  hex = hex.replace('#', '');
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map(c => c.toString(16).padStart(2, '0')).join('');
}

/** Settings' Color override: temperature from -1 to 1, brightness from 0 to 100 (50 normal), the others from -100 to 100. */
interface ColorOverrides {
  temperature: number;
  saturation: number;
  brightness: number;
  contrast: number;
}

/**
 * `hex` with the color overrides applied. None changes a color at 0.
 * @internal Exported for its tests.
 */
export function applyColorOverrides(hex: string, overrides: ColorOverrides): string {
  const [r, g, b] = hexToRgb(hex);
  const out = overrideRgb((r << 16) | (g << 8) | b, overrides);
  return rgbToHex(out >> 16 & 0xff, out >> 8 & 0xff, out & 0xff);
}

/** Whether the overrides leave every color as it is (each at its neutral value, or nearer than a step). */
function overridesChangeNothing(o: ColorOverrides): boolean {
  return o.temperature === 0 && o.saturation === 0 && o.brightness === 50 && o.contrast === 0;
}

/** `v`, or the nearest end of [min, max]. */
function within(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** A channel (0 to 1) as 0 to 255, spread from the middle gray by `k` (contrast). */
function contrastChannel(c: number, k: number): number {
  return within(Math.round(128 + (Math.round(c * 255) - 128) * k), 0, 255);
}

/**
 * `rgb` (0xRRGGBB) with the color overrides applied: `applyColorOverrides` on a number.
 */
function overrideRgb(rgb: number, overrides: ColorOverrides): number {
  // A hand-edited settings.json may hold any number: each counts as the nearest end of its range.
  const temperature = within(overrides.temperature, -1, 1);
  const saturation = within(overrides.saturation, -100, 100);
  const brightness = within(overrides.brightness, 0, 100);
  const contrast = within(overrides.contrast, -100, 100);
  // To HSV, in scalars: a transform runs for every color drawn the first time, and allocates nothing.
  const r0 = (rgb >> 16 & 0xff) / 255, g0 = (rgb >> 8 & 0xff) / 255, b0 = (rgb & 0xff) / 255;
  const max = Math.max(r0, g0, b0);
  const d = max - Math.min(r0, g0, b0);
  let h = 0;
  let s = max === 0 ? 0 : d / max;
  let v = max;
  if (d !== 0) {
    if (max === r0) h = ((g0 - b0) / d + (g0 < b0 ? 6 : 0)) / 6;
    else if (max === g0) h = ((b0 - r0) / d + 2) / 6;
    else h = ((r0 - g0) / d + 4) / 6;
  }

  // Temperature: shift hue by temperature * 30 degrees (temperature is -1 to +1)
  h = (h + temperature * (30 / 360) + 1) % 1;

  // Saturation: above 0, lerp S toward 1.0; below, toward 0 (gray at -100)
  s = saturation >= 0 ? s + (1 - s) * (saturation / 100) : s * (1 + saturation / 100);

  // Brightness: 50 normal; below, V scaled toward 0 (black at 0); above, lerp V toward 1.0 (all of it at 100)
  v = brightness >= 50 ? v + (1 - v) * ((brightness - 50) / 50) : v * (brightness / 50);

  // Contrast: each channel away from the middle gray (twice as far at 100), or toward it (all of it at -100)
  const k = 1 + contrast / 100;

  // Back to RGB.
  let r = 0, g = 0, b = 0;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
  }
  return (contrastChannel(r, k) << 16) | (contrastChannel(g, k) << 8) | contrastChannel(b, k);
}

/**
 * The scrollback setting as kept: a whole number of rows (written as digits), else "unlimited".
 * @internal Exported for its tests.
 */
export function scrollbackSetting(value: unknown): string {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? String(n) : 'unlimited';
}
