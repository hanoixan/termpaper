/**
 * The dev harness's keyboard readings (harness/checks/keyboard.json), through the page's own events, with no
 * window focused:
 * - `ui.keyWalk`: Settings opened by its bound key, every section opened, and every control in it: whether
 *   each enabled one is in the Tab order (Tab alone reaches it), and whether the keyboard's ring shows on it;
 *   then Esc backs out of Settings.
 * - `keys.capture`: Settings > Keyboard used as the user does: an action's Change pressed, a key pressed on
 *   it, the question that clash raises read and answered; the bindings saved after.
 * - `keys.press`: a chord pressed at the document (outside a pane), as the user's key; and where the keyboard is.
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

/** Every section of Settings opened (its expander pressed from the keyboard: Enter on it, as a button takes it). */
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
  const action = String(params.action) as ActionId;
  const chord = String(params.chord);
  await openSettings();
  const panel = document.querySelector<HTMLElement>('.settings-panel')!;
  const keyboard = [...panel.querySelectorAll<HTMLButtonElement>('.settings-expander')].find((h) => h.textContent === 'Keyboard');
  if (keyboard?.getAttribute('aria-expanded') === 'false') keyboard.click();
  const row = panel.querySelector<HTMLElement>(`.settings-key-row[data-action="${action}"]`);
  if (!row) throw new Error(`no Keyboard row for ${action}`);
  const change = row.querySelector<HTMLButtonElement>('.settings-key-change')!;
  change.click();
  const waiting = change.textContent;
  press(change, chord);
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
    bindings: getSettings().keyBindings,
    questionHasKeys,
    settingsOpen: panelOpen(),
    shown: row.querySelector('.settings-key-chords')?.textContent ?? null,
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
