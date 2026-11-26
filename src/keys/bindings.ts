/**
 * Termpaper's own key bindings (Settings > Keyboard): each action's keys, its defaults or the user's own,
 * saved in settings.json as `keyBindings` (only the actions changed: an empty list unbinds one).
 *
 * A key is a chord: its modifiers and its key, as "Ctrl+Shift+C" ("Cmd" for the Mac's Command key, the
 * DOM's metaKey). Letters and digits are named by the key's place (the event's code: KeyC, Digit0), so a
 * binding holds whatever the layout types there; punctuation the same (Comma, Equal, Minus, Backquote),
 * and other keys by name (F11, Insert, ArrowLeft, Delete, ContextMenu).
 *
 * While an action keeps its defaults, its keys are matched as they always were (`builtin`: Ctrl+C copies
 * only with a selection, the number pad's + makes the font bigger, a layout's own minus key, Shift+Alt+← and
 * → together split); once bound by the user, by its chords alone. The keys pipeline (split-view.ts
 * handleKeyAccelerator, keys/font-keys.ts, keys/clipboard-keys.ts, keys/pane-keys.ts, main.ts and the pages'
 * runtime) asks here.
 */
import { keyPlatform } from './clipboard-keys';

export type ActionId =
  | 'openSettings' | 'openPaneSettings' | 'openWindowSets' | 'paneMenu'
  | 'fontBigger' | 'fontSmaller' | 'fontReset'
  | 'copy' | 'paste' | 'selectionCursor'
  | 'newTab' | 'closeTab' | 'nextTab' | 'previousTab' | 'newWindow'
  | 'splitRight' | 'splitDown' | 'closePane'
  | 'focusLeft' | 'focusRight' | 'focusUp' | 'focusDown'
  | 'resizeLeft' | 'resizeRight' | 'resizeUp' | 'resizeDown'
  | 'toggleMaximized';

export interface ActionDef {
  id: ActionId;
  label: string;
  group: 'Settings' | 'Font' | 'Clipboard' | 'Tabs and windows' | 'Panes';
  /** Its default chords, on the Mac or not. */
  defaults: (mac: boolean) => string[];
  /** Said of the defaults where their chords do not say it all (Ctrl+C with a selection, a chord of arrows). */
  defaultNote?: (mac: boolean) => string;
}

const both = (pc: string[], mac: string[]) => (m: boolean) => (m ? mac : pc);

/** The actions, in Settings' order. */
export const ACTIONS: readonly ActionDef[] = [
  { id: 'openSettings', label: 'Open Settings', group: 'Settings', defaults: both(['Ctrl+Comma'], ['Cmd+Comma']) },
  { id: 'openPaneSettings', label: 'Open Pane Settings', group: 'Settings', defaults: both(['Ctrl+Shift+Comma'], ['Shift+Cmd+Comma']) },
  { id: 'openWindowSets', label: 'Open Window Sets', group: 'Settings', defaults: both(['Ctrl+Shift+O'], ['Shift+Cmd+O']) },
  { id: 'paneMenu', label: 'Pane menu', group: 'Settings', defaults: both(['ContextMenu', 'Shift+F10'], ['ContextMenu']) },
  { id: 'fontBigger', label: 'Font bigger', group: 'Font', defaults: both(['Ctrl+Equal'], ['Cmd+Equal']), defaultNote: (m) => `${m ? 'Cmd' : 'Ctrl'} with +, = or the number pad's +` },
  { id: 'fontSmaller', label: 'Font smaller', group: 'Font', defaults: both(['Ctrl+Minus'], ['Cmd+Minus']), defaultNote: (m) => `${m ? 'Cmd' : 'Ctrl'} with - or the number pad's -` },
  { id: 'fontReset', label: 'Font size from Settings', group: 'Font', defaults: both(['Ctrl+0'], ['Cmd+0']) },
  { id: 'copy', label: 'Copy', group: 'Clipboard', defaults: both(['Ctrl+Shift+C', 'Ctrl+Insert'], ['Cmd+C']), defaultNote: (m) => (m ? '' : 'and Ctrl+C while text is selected') },
  { id: 'paste', label: 'Paste', group: 'Clipboard', defaults: both(['Ctrl+Shift+V', 'Shift+Insert'], ['Cmd+V']), defaultNote: (m) => (m ? '' : 'and Ctrl+V where Settings says so') },
  { id: 'selectionCursor', label: 'Select with the keyboard', group: 'Clipboard', defaults: () => ['Alt+Backquote'] },
  { id: 'newTab', label: 'New tab', group: 'Tabs and windows', defaults: both(['Ctrl+Shift+T'], ['Cmd+T']) },
  { id: 'closeTab', label: 'Close tab', group: 'Tabs and windows', defaults: both(['Ctrl+Shift+W'], ['Cmd+W']) },
  { id: 'nextTab', label: 'Next tab', group: 'Tabs and windows', defaults: both(['Ctrl+Tab'], ['Ctrl+Tab']) },
  { id: 'previousTab', label: 'Previous tab', group: 'Tabs and windows', defaults: both(['Ctrl+Shift+Tab'], ['Ctrl+Shift+Tab']) },
  { id: 'newWindow', label: 'New window', group: 'Tabs and windows', defaults: both(['Ctrl+Shift+N'], ['Cmd+N']) },
  { id: 'toggleMaximized', label: 'Maximize or restore the window', group: 'Tabs and windows', defaults: () => ['Alt+F11'] },
  { id: 'splitRight', label: 'Split right', group: 'Panes', defaults: () => [], defaultNote: () => 'Shift+Alt with ← and → held together' },
  { id: 'splitDown', label: 'Split down', group: 'Panes', defaults: () => [], defaultNote: () => 'Shift+Alt with ↑ and ↓ held together' },
  { id: 'closePane', label: 'Close pane', group: 'Panes', defaults: () => ['Alt+Shift+Delete'] },
  { id: 'focusLeft', label: 'Pane to the left', group: 'Panes', defaults: () => ['Alt+ArrowLeft'] },
  { id: 'focusRight', label: 'Pane to the right', group: 'Panes', defaults: () => ['Alt+ArrowRight'] },
  { id: 'focusUp', label: 'Pane above (the tab strip from the top)', group: 'Panes', defaults: () => ['Alt+ArrowUp'] },
  { id: 'focusDown', label: 'Pane below', group: 'Panes', defaults: () => ['Alt+ArrowDown'] },
  { id: 'resizeLeft', label: 'Grow the pane left', group: 'Panes', defaults: () => ['Alt+Shift+ArrowLeft'] },
  { id: 'resizeRight', label: 'Grow the pane right', group: 'Panes', defaults: () => ['Alt+Shift+ArrowRight'] },
  { id: 'resizeUp', label: 'Grow the pane up', group: 'Panes', defaults: () => ['Alt+Shift+ArrowUp'] },
  { id: 'resizeDown', label: 'Grow the pane down', group: 'Panes', defaults: () => ['Alt+Shift+ArrowDown'] },
];

const BY_ID = new Map(ACTIONS.map((a) => [a.id, a]));

function actionDef(id: ActionId): ActionDef {
  return BY_ID.get(id)!;
}

/** The user's bindings as saved: an action's chords in place of its defaults (an empty list: unbound). */
export type KeyBindings = Partial<Record<ActionId, string[]>>;

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Cmd'] as const;
/** Keys named by their place (KeyboardEvent.code) rather than what they type. */
const CODE_NAMES: Record<string, string> = {
  Comma: 'Comma', Period: 'Period', Slash: 'Slash', Semicolon: 'Semicolon', Quote: 'Quote', BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight', Backslash: 'Backslash', Minus: 'Minus', Equal: 'Equal', Backquote: 'Backquote',
  Space: 'Space', NumpadAdd: 'NumpadAdd', NumpadSubtract: 'NumpadSubtract',
};
/** How a key is shown in Settings (otherwise its own name). */
const SHOWN: Record<string, string> = {
  Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Minus: '-', Equal: '=', Backquote: '`', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  NumpadAdd: 'Num +', NumpadSubtract: 'Num -', ContextMenu: 'Menu',
};
const BARE_MODIFIERS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'OS', 'Fn']);

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

/** The key of a chord, from an event: its place for letters, digits and punctuation, else its name. */
function keyName(e: Pick<KeyboardEvent, 'key' | 'code'>): string | null {
  if (BARE_MODIFIERS.has(e.key)) return null;
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter) return letter[1]!;
  const digit = /^Digit([0-9])$/.exec(e.code);
  if (digit) return digit[1]!;
  if (CODE_NAMES[e.code]) return CODE_NAMES[e.code]!;
  if (e.key === ' ') return 'Space';
  if ([...e.key].length === 1) return e.key.toUpperCase();
  return e.key && e.key !== 'Unidentified' && e.key !== 'Dead' ? e.key : null;
}

/** The chord an event is ("Ctrl+Shift+C"), or null for a modifier alone. */
export function chordOf(e: KeyEventLike): string | null {
  const key = keyName(e);
  if (key === null) return null;
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Cmd'].filter(Boolean);
  return [...mods, key].join('+');
}

/**
 * A chord as typed or saved, in its one spelling, or null if it is none (no key, a modifier twice).
 * @internal Exported for its tests.
 */
export function normalChord(text: string): string | null {
  const parts = text.split('+').map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length === 0) return null;
  const key = parts[parts.length - 1]!;
  const mods = parts.slice(0, -1).map((m) => ({ control: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', option: 'Alt', shift: 'Shift', cmd: 'Cmd', meta: 'Cmd', command: 'Cmd' })[m.toLowerCase()]);
  if (mods.some((m) => !m) || new Set(mods).size !== mods.length) return null;
  if (BARE_MODIFIERS.has(key) || MODIFIERS.includes(key as typeof MODIFIERS[number])) return null;
  const k = key.length === 1 ? key.toUpperCase() : key;
  // A key: one character, or a DOM key name (F8, ArrowLeft, Insert, Comma), capitalized.
  if (k.length > 1 && !/^[A-Z][A-Za-z0-9]+$/.test(k)) return null;
  return [...MODIFIERS.filter((m) => mods.includes(m)), k].join('+');
}

/** A chord as Settings shows it: "Ctrl+Shift+," ("⌘" spelled Cmd). */
export function shownChord(chord: string): string {
  const parts = chord.split('+');
  const key = parts.pop()!;
  return [...parts, SHOWN[key] ?? key].join('+');
}

/** Saved bindings, taken where they are an action's list of chords; anything else is left out. */
export function parseKeyBindings(value: unknown): KeyBindings {
  const out: KeyBindings = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, chords] of Object.entries(value as Record<string, unknown>)) {
    if (!BY_ID.has(id as ActionId) || !Array.isArray(chords)) continue;
    const list = chords.filter((c): c is string => typeof c === 'string').map(normalChord).filter((c): c is string => c !== null);
    out[id as ActionId] = [...new Set(list)];
  }
  return out;
}

/** The bindings in force: the user's where they have changed an action, else its defaults. */
export class Bindings {
  constructor(readonly user: KeyBindings, readonly mac: boolean = keyPlatform() === 'mac') {}

  /** Whether the user changed `id` (its chords then are all of its keys). */
  changed(id: ActionId): boolean {
    return this.user[id] !== undefined;
  }

  /** `id`'s chords in force. */
  chords(id: ActionId): string[] {
    return this.user[id] ?? actionDef(id).defaults(this.mac);
  }

  /** Whether `e` is one of `id`'s chords (`builtin`: how its defaults are matched while unchanged). */
  matches(id: ActionId, e: KeyEventLike, builtin?: (e: KeyEventLike) => boolean): boolean {
    if (!this.changed(id) && builtin) return builtin(e);
    const chord = chordOf(e);
    return chord !== null && this.chords(id).includes(chord);
  }

  /** The action among `ids` whose chord `e` is, or null. */
  actionOf(e: KeyEventLike, ids: readonly ActionId[] = ACTIONS.map((a) => a.id)): ActionId | null {
    const chord = chordOf(e);
    if (chord === null) return null;
    return ids.find((id) => this.chords(id).includes(chord)) ?? null;
  }

  /** The action whose chord `chord` is, or null. */
  actionOfChord(chord: string): ActionId | null {
    return ACTIONS.find((a) => this.chords(a.id).includes(chord))?.id ?? null;
  }

  /** The action other than `except` that has `chord`, or null: a clash between Termpaper's own keys. */
  holder(chord: string, except?: ActionId): ActionId | null {
    return ACTIONS.find((a) => a.id !== except && this.chords(a.id).includes(chord))?.id ?? null;
  }

  /** Every chord in force, for the pages' runtime (keys a page leaves to Termpaper). */
  allChords(): string[] {
    return [...new Set(ACTIONS.flatMap((a) => this.chords(a.id)))];
  }
}

/**
 * Keys programs commonly use: binding one to Termpaper takes it from every program, so Settings asks first.
 * Each with what it does in them.
 */
const PROGRAM_KEYS: Readonly<Record<string, string>> = {
  'Ctrl+C': 'interrupts a program',
  'Ctrl+D': 'ends input (exits a shell)',
  'Ctrl+Z': 'suspends a program',
  'Ctrl+R': "searches a shell's history",
  'Ctrl+A': 'goes to the start of the line',
  'Ctrl+E': 'goes to the end of the line',
  'Ctrl+K': 'cuts to the end of the line',
  'Ctrl+U': 'cuts to the start of the line',
  'Ctrl+W': 'cuts the word before the cursor',
  'Ctrl+Y': 'pastes what was cut',
  'Ctrl+L': 'clears the screen',
  'Ctrl+P': 'goes to the previous command',
  'Ctrl+N': 'goes to the next command',
  'Ctrl+F': 'goes forward a character',
  'Ctrl+B': 'goes back a character',
  'Ctrl+T': 'swaps two characters',
  'Ctrl+O': 'opens a file in an editor',
  'Ctrl+S': 'saves in an editor (or stops output)',
  'Ctrl+Q': 'quits an editor (or resumes output)',
  'Ctrl+X': 'cuts, or starts an editor\'s commands',
  'Ctrl+V': 'pastes, or types the next key as it is',
  'Ctrl+H': 'deletes a character',
  'Ctrl+G': 'cancels in Emacs and readline',
  'Ctrl+Space': 'sets a mark in Emacs',
  'Ctrl+ArrowLeft': 'goes back a word',
  'Ctrl+ArrowRight': 'goes forward a word',
  'Alt+B': 'goes back a word',
  'Alt+F': 'goes forward a word',
  'Alt+D': 'deletes the next word',
  'Alt+Period': 'puts in the last argument',
  Tab: 'completes',
  Enter: 'runs the line',
  Escape: 'leaves a mode in an editor',
  Backspace: 'deletes a character',
  ArrowUp: 'goes to the previous command',
  ArrowDown: 'goes to the next command',
  ArrowLeft: 'moves the cursor',
  ArrowRight: 'moves the cursor',
  Home: 'goes to the start of the line',
  End: 'goes to the end of the line',
  PageUp: 'pages up in a program',
  PageDown: 'pages down in a program',
  Delete: 'deletes a character',
  F1: 'opens a program\'s help',
};

/** What a program commonly does with `chord`, or null where none is listed. */
export function programUse(chord: string): string | null {
  return PROGRAM_KEYS[chord] ?? null;
}
