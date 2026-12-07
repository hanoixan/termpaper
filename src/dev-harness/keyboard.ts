/**
 * The dev harness's keyboard readings (harness/checks/keyboard.json), through the page's own events, with no
 * window focused:
 * - `ui.keyWalk`: Settings opened by its bound key, every section opened, and every control in it: whether
 *   each enabled one is in the Tab order (Tab alone reaches it), and whether the keyboard's ring shows on it;
 *   then Esc backs out of Settings.
 * - `keys.capture`: Settings > Keyboard used as the user does, its key bindings' fold-out opened: an action's
 *   + pressed and a key pressed on it (`op` add, the default), a key's − (remove), its ↺ (revert) or Reset all
 *   keys (resetAll); the question that raises read and answered; the bindings saved after. `op` open: the
 *   fold-out opened, nothing else; with `still`, that element too, waited for until it stays put.
 * - `keys.press`: a chord pressed at the document (outside a pane), as the user's key; and where the keyboard is.
 * - `keys.settingsNav`: Settings' (or the open Pane Settings') selection and typing (settings-keynav.ts) used
 *   from the keyboard: the arrows through the table of contents and the settings, a text field's typing.
 */
import { getSettings } from '../settings';
import { bindings } from '../key-bindings';
import type { ActionId } from '../keys/bindings';

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));
const seen = (el: Element) => el.getClientRects().length > 0 && !el.closest('[hidden]');

/** A chord as the keydown that presses it ("Ctrl+Shift+T": key T at KeyT, with Ctrl and Shift). */
function chordEvent(chord: string): KeyboardEventInit {
  const parts = chord.split('+');
  const key = parts.pop()!;
  const mods = new Set(parts);
  const places: Record<string, [string, string]> = {
    Comma: [',', 'Comma'], Period: ['.', 'Period'], Slash: ['/', 'Slash'], Semicolon: [';', 'Semicolon'], Quote: ["'", 'Quote'],
    BracketLeft: ['[', 'BracketLeft'], BracketRight: [']', 'BracketRight'], Backslash: ['\\', 'Backslash'], Minus: ['-', 'Minus'],
    Equal: ['=', 'Equal'], Backquote: ['`', 'Backquote'], Space: [' ', 'Space'],
  };
  let k = key;
  let code = key;
  if (/^[A-Z]$/.test(key)) [k, code] = [mods.has('Shift') ? key : key.toLowerCase(), `Key${key}`];
  else if (/^[0-9]$/.test(key)) [k, code] = [key, `Digit${key}`];
  else if (places[key]) [k, code] = places[key]!;
  return {
    key: k, code, ctrlKey: mods.has('Ctrl'), altKey: mods.has('Alt'), shiftKey: mods.has('Shift'), metaKey: mods.has('Cmd'),
    bubbles: true, cancelable: true,
  };
}

/** `chord` pressed (and let go) at `target`. */
function press(target: EventTarget, chord: string): KeyboardEvent {
  const init = chordEvent(chord);
  const down = new KeyboardEvent('keydown', init);
  target.dispatchEvent(down);
  target.dispatchEvent(new KeyboardEvent('keyup', init));
  return down;
}

const panelOpen = () => !!document.querySelector('.settings-panel-open');

/** Settings open, by its bound key; true when it opened. */
async function openSettings(): Promise<boolean> {
  if (panelOpen()) return true;
  const chord = bindings().chords('openSettings')[0];
  if (!chord) throw new Error('Open Settings has no key');
  press(document.body, chord);
  for (let i = 0; i < 50 && !panelOpen(); i++) await pause(20);
  await frame();
  return panelOpen();
}

/** Every fold-out of Settings opened (Color override: its expander pressed from the keyboard, Enter on it, as a button takes it). */
function openSections(panel: HTMLElement): number {
  let opened = 0;
  for (const heading of panel.querySelectorAll<HTMLButtonElement>('.settings-expander[aria-expanded="false"]')) {
    heading.click();
    opened++;
  }
  return opened;
}

export async function keyWalk(params: Record<string, unknown>) {
  const openedByKey = await openSettings();
  const panel = document.querySelector<HTMLElement>('.settings-panel')!;
  const sections = openSections(panel);
  await frame();
  const controls = [...panel.querySelectorAll<HTMLElement>('input, select, textarea, button, [tabindex]')]
    .filter((el) => el !== panel && seen(el) && el.getAttribute('tabindex') !== '-1');
  const enabled = controls.filter((el) => !(el as HTMLButtonElement).disabled);
  // In the Tab order: focusable by Tab (tabIndex 0 or more), not inert, its own focus taking it there.
  const missed: string[] = [];
  const ringless: string[] = [];
  const name = (el: HTMLElement) => `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(' ')[0]}` : ''}[${el.closest('[data-search-label]')?.getAttribute('data-search-label') ?? el.textContent?.trim().slice(0, 20) ?? ''}]`;
  for (const el of enabled) {
    el.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    if (el.tabIndex < 0 || document.activeElement !== el) {
      missed.push(name(el));
      continue;
    }
    const st = getComputedStyle(el);
    if (st.outlineStyle === 'none' || parseFloat(st.outlineWidth) < 1) ringless.push(name(el));
  }
  // The ring as the stylesheet has it, where the engine shows it only for a focus that came from a key.
  const ringRule = [...document.styleSheets].some((s) => {
    try {
      return [...s.cssRules].some((r) => r.cssText.includes(':focus-visible') && r.cssText.includes('--tp-focus-ring'));
    } catch {
      return false;
    }
  });
  // Esc backs out: from a control, then from the panel.
  let escapes = 0;
  const leave = params.leave !== false;
  if (leave) {
    for (; escapes < 3 && panelOpen(); escapes++) {
      press(document.activeElement ?? panel, 'Escape');
      await pause(60);
    }
  }
  const ringsShown = enabled.length - missed.length - ringless.length;
  return {
    openedByKey,
    sections,
    controls: controls.length,
    enabled: enabled.length,
    missed,
    reachedAll: missed.length === 0 && enabled.length > 0,
    ringless: ringless.slice(0, 10),
    ringsShown,
    ringRule,
    ringOk: ringRule && (ringless.length === 0 || ringsShown === 0),
    closedByEscape: leave ? !panelOpen() : null,
    escapes,
  };
}

export async function keysCapture(params: Record<string, unknown>) {
  const op = String(params.op ?? 'add');
  const action = String(params.action ?? '') as ActionId;
  const chord = String(params.chord ?? '');
  await openSettings();
  const panel = document.querySelector<HTMLElement>('.settings-panel')!;
  // The key bindings' fold-out opened, as the user opens it.
  const fold = panel.querySelector<HTMLButtonElement>('[data-section="keyboard"] .settings-expander[aria-expanded="false"]');
  fold?.click();
  if (op === 'open') {
    const opened = !!panel.querySelector('[data-section="keyboard"] .settings-expander[aria-expanded="true"]');
    // With `still`: that element scrolled into view, and waited for until it stays where it is, the panel's
    // slide in finished (its animations done) and two reads of its box 100 ms apart the same, for a click
    // through the system's input path at its place (os.mouse takes the place at once).
    const sel = typeof params.still === 'string' ? params.still : null;
    if (!sel) return { opened };
    const el = panel.querySelector<HTMLElement>(sel);
    if (!el) throw new Error(`nothing matches ${sel}`);
    el.scrollIntoView({ block: 'center' });
    const start = performance.now();
    const box = () => { const r = el.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`; };
    const first = box();
    let animating = 0;
    for (const a of panel.getAnimations({ subtree: true })) {
      animating++;
      await Promise.race([a.finished.catch(() => {}), pause(3000)]);
    }
    let last = box();
    let still = false;
    for (let i = 0; i < 50 && !still; i++) {
      await pause(100);
      const now = box();
      still = now === last;
      last = now;
    }
    return { opened, still, first, at: last, moved: first !== last, animating, waitedMs: Math.round(performance.now() - start) };
  }
  const row = panel.querySelector<HTMLElement>(`.settings-key-row[data-action="${action}"]`);
  if (!row && op !== 'resetAll') throw new Error(`no Keyboard row for ${action}`);
  let waiting: string | null = null;
  if (op === 'add') {
    const add = row!.querySelector<HTMLButtonElement>('.settings-key-add')!;
    add.click();
    waiting = add.textContent;
    press(add, chord);
  } else if (op === 'remove') {
    const remove = row!.querySelector<HTMLButtonElement>(`.settings-key-binding[data-chord="${chord}"] .settings-key-remove`);
    if (!remove) throw new Error(`${action} has no ${chord}`);
    remove.click();
  } else if (op === 'revert') {
    row!.querySelector<HTMLButtonElement>('.settings-key-reset')!.click();
  } else if (op === 'resetAll') {
    panel.querySelector<HTMLButtonElement>('.settings-key-reset-all')!.click();
  } else {
    throw new Error(`keys.capture: no op ${op}`);
  }
  await frame();
  const question = panel.querySelector<HTMLElement>('.settings-key-clash');
  const asked = question?.querySelector('.settings-key-clash-text')?.textContent ?? null;
  const yes = question?.querySelector('.settings-key-clash-yes')?.textContent ?? null;
  const questionHasKeys = !!question && document.activeElement === question.querySelector('.settings-key-clash-yes');
  if (question) {
    if (params.answer === 'yes') question.querySelector<HTMLButtonElement>('.settings-key-clash-yes')!.click();
    else if (params.answer === 'escape') press(document.activeElement ?? question, 'Escape');
    else question.querySelector<HTMLButtonElement>('.settings-key-clash-no')!.click();
  }
  await pause(100);
  return {
    asked,
    bindings: getSettings().keyBindingLists,
    questionHasKeys,
    settingsOpen: panelOpen(),
    shown: row ? [...row.querySelectorAll('.settings-key-chord')].map((c) => c.textContent).join(', ') : null,
    waiting,
    yes,
  };
}

export function keysPress(params: Record<string, unknown>) {
  // Where the keyboard is: the element, and the panel it is in.
  const active = () => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const panel = el.closest('.pane-config') ? 'pane-config' : el.closest('.settings-panel') ? 'settings' : el.closest('.xterm') ? 'pane' : 'other';
    return { panel, tag: el.tagName.toLowerCase() };
  };
  // No chord: only where the keyboard is.
  if (typeof params.chord !== 'string') return { active: active() };
  const chord = params.chord;
  const target = typeof params.selector === 'string' ? document.querySelector(params.selector) ?? document.body : document.body;
  const e = press(target, chord);
  return { action: bindings().actionOfChord(chord), active: active(), chord, taken: e.defaultPrevented };
}

/** `key` pressed where the keyboard is (and let go); whether something took it. */
function pressHere(key: string): boolean {
  const at = document.activeElement ?? document.body;
  const init: KeyboardEventInit = { key, bubbles: true, cancelable: true };
  const down = new KeyboardEvent('keydown', init);
  at.dispatchEvent(down);
  at.dispatchEvent(new KeyboardEvent('keyup', init));
  return down.defaultPrevented;
}

/** Keys the engine would put in the field being typed in (a page's own events put nothing in): put in as it would. */
function typeHere(text: string): boolean {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement)) return false;
  for (const ch of text) {
    // Typing: the field's own key, which nothing takes.
    if (pressHere(ch)) return false;
    field.setRangeText(ch, field.value.length, field.value.length, 'end');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
  }
  return true;
}

/** The control the keyboard is on, named: its setting's row (`data-key`), a TOC entry (`toc:<id>`), or its class. */
function where(): string {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return 'none';
  if (el.classList.contains('settings-toc-item')) return `toc:${el.dataset.section}`;
  const row = el.closest<HTMLElement>('[data-key]')?.dataset.key;
  return row ?? (String(el.className).split(' ')[0] || el.tagName.toLowerCase());
}

/** A field's state: selected (read only: no caret, no typing) or typing. */
const stateOf = (el: Element | null) => (el instanceof HTMLInputElement ? `${el.dataset.keynav ?? 'none'}${el.readOnly ? ':ro' : ''}` : 'not a field');

/**
 * Settings' keys (settings-keynav.ts), as the user presses them, through the page's own events (`panel`
 * "settings": Settings opened by its key; "pane": the Pane Settings open):
 * - Settings: the search selected as it opens (`searchSelected`); a printable key types in it and the next
 *   keys search (`typingSearches`: Tabs found, Font not); Esc gives back its selection, the phrase kept
 *   (`escSelects`), Esc again clears it (`escClears`); Down to the first setting, then Down along every
 *   control shown, in order, each scrolled into the view (`walkMissed`, `outOfView`), staying on the last
 *   (`lastStays`); Up back (`upMoves`); a slider keeps Left and Right (`sliderKeeps`); Left to the section's
 *   entry (`leftToToc`), Down along the entries, Right into that section's first control (`rightToSection`);
 *   Up from the first entry to the search (`upToSearch`).
 * - Pane Settings: Down from the shell to Starting folder, selected (`fieldSelected`); a key types in it
 *   (`keyTypes`), the arrows then its own (`arrowsTheField`); Esc selects it again, the panel open
 *   (`escSelects`); Enter types (`enterTypes`), Enter again selects (`enterSelects`); Left to the entry, Down,
 *   Right into Background (`leftRight`). The field put back as it was.
 * With `leave` (the default), Esc after: the panel closed (`closedByEscape`).
 */
export async function settingsNav(params: Record<string, unknown>) {
  const leave = params.leave !== false;
  if (params.panel === 'pane') {
    const panel = document.querySelector<HTMLElement>('.pane-config:not(.pane-config-closing)');
    if (!panel) throw new Error('no Pane Settings open');
    panel.querySelector<HTMLElement>('.pane-config-shell')?.focus({ preventScroll: true });
    const start = where();
    pressHere('ArrowDown');
    const field = document.activeElement as HTMLInputElement;
    const was = field.value;
    const fieldSelected = where() === 'startCwd' && stateOf(field) === 'selected:ro';
    pressHere('x');
    const keyTypes = field.value === `${was}x` && stateOf(field) === 'typing';
    const arrowsTheField = !pressHere('ArrowDown') && document.activeElement === field;
    pressHere('Escape');
    await frame();
    const escSelects = document.activeElement === field && stateOf(field) === 'selected:ro' && panel.classList.contains('pane-config-open');
    pressHere('Enter');
    const enterTypes = stateOf(field) === 'typing';
    pressHere('Enter');
    const enterSelects = document.activeElement === field && stateOf(field) === 'selected:ro' && panel.classList.contains('pane-config-open');
    // Back as it was.
    field.value = was;
    field.dispatchEvent(new Event('change', { bubbles: true }));
    pressHere('ArrowLeft');
    const left = where();
    pressHere('ArrowDown');
    const down = where();
    pressHere('ArrowRight');
    const right = where();
    const leftRight = left === 'toc:shell' && down === 'toc:background' && right === 'background.type';
    if (leave) {
      pressHere('Escape');
      await pause(300);
    }
    return {
      arrowsTheField, enterSelects, enterTypes, escSelects, fieldSelected, keyTypes, leftRight,
      path: [start, left, down, right],
      closedByEscape: leave ? !document.querySelector('.pane-config:not(.pane-config-closing)') : null,
    };
  }

  // Settings, closed first: opened by its key, as the user opens it.
  for (let i = 0; i < 4 && panelOpen(); i++) {
    pressHere('Escape');
    await pause(60);
  }
  const openedByKey = await openSettings();
  const panel = document.querySelector<HTMLElement>('.settings-panel')!;
  const search = panel.querySelector<HTMLInputElement>('.settings-search')!;
  const view = panel.querySelector<HTMLElement>('.settings-body')!;
  const toc = panel.querySelector<HTMLElement>('.settings-toc')!;
  const entries = () => [...toc.querySelectorAll<HTMLElement>('.settings-toc-item')].filter((e) => !e.hidden);
  const searchSelected = document.activeElement === search && stateOf(search) === 'selected:ro';

  // Typing searches.
  const firstTaken = pressHere('t');
  const typed = firstTaken && stateOf(search) === 'typing' && typeHere('abs');
  await frame();
  const shownSections = entries().map((e) => e.dataset.section);
  const typingSearches = typed && search.value === 'tabs' && shownSections.includes('tabs') && !shownSections.includes('font');
  pressHere('Escape');
  const escSelects = panelOpen() && document.activeElement === search && stateOf(search) === 'selected:ro' && search.value === 'tabs';
  pressHere('Escape');
  await frame();
  const escClears = panelOpen() && search.value === '' && entries().length > 3;

  // Down along the settings: every control shown, in order, each in the view.
  const expected = [...view.querySelectorAll<HTMLElement>('input, select, textarea, button, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => seen(el) && !(el as HTMLButtonElement).disabled && el.tabIndex >= 0);
  const walkMissed: string[] = [];
  const outOfView: string[] = [];
  const box = view.getBoundingClientRect();
  pressHere('ArrowDown');
  for (let i = 0; i < expected.length; i++) {
    const el = expected[i]!;
    if (document.activeElement !== el) {
      walkMissed.push(`${i}:${where()}`);
      el.focus({ preventScroll: true });
    }
    const r = el.getBoundingClientRect();
    if (r.top < box.top - 1 || r.bottom > box.bottom + 1) outOfView.push(where());
    if (i < expected.length - 1) pressHere('ArrowDown');
  }
  const last = expected[expected.length - 1];
  pressHere('ArrowDown');
  const lastStays = !!last && document.activeElement === last;
  pressHere('ArrowUp');
  const upMoves = document.activeElement === expected[expected.length - 2];

  // A slider keeps Left and Right.
  const fontSize = panel.querySelector<HTMLInputElement>('input[data-setting="fontSize"]')!;
  fontSize.focus({ preventScroll: true });
  const sliderKeeps = !pressHere('ArrowRight') && !pressHere('ArrowLeft') && document.activeElement === fontSize;
  // Left to the section's entry; along the entries; Right into a section.
  panel.querySelector<HTMLElement>('.settings-group[data-section="clipboard"] input')!.focus({ preventScroll: true });
  pressHere('ArrowLeft');
  const leftToToc = where() === 'toc:clipboard';
  pressHere('ArrowDown');
  const nextEntry = where();
  pressHere('ArrowRight');
  await frame();
  const cursorSection = panel.querySelector('.settings-group[data-section="cursor"]');
  const rightToSection = nextEntry === 'toc:cursor' && !!cursorSection && document.activeElement === cursorSection.querySelector('select');
  entries()[0]?.focus({ preventScroll: true });
  pressHere('ArrowUp');
  const upToSearch = document.activeElement === search && stateOf(search) === 'selected:ro';
  entries()[0]?.click();

  let escapes = 0;
  if (leave) {
    for (; escapes < 3 && panelOpen(); escapes++) {
      pressHere('Escape');
      await pause(60);
    }
  }
  return {
    closedByEscape: leave ? !panelOpen() : null,
    controls: expected.length,
    escClears,
    escSelects,
    lastStays,
    leftToToc,
    openedByKey,
    outOfView: outOfView.slice(0, 10),
    rightToSection,
    searchSelected,
    sliderKeeps,
    typingSearches,
    upMoves,
    upToSearch,
    walkMissed: walkMissed.slice(0, 10),
  };
}
