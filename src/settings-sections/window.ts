/**
 * Settings' Window section: its theme (System, Light or Dark, live: theme.ts), its opacity, where it can be
 * made see-through, its frame (Termpaper's or the system's, read at start), Mica, its chrome's color (the
 * platform's until set here; always, in the system's frame) and full screen mode.
 */
import { platformChrome } from '../chrome';
import type { Settings } from '../settings';
import { percent, type SectionContext, type SectionLoader } from '../settings-rows';
import { THEME_SETTINGS } from '../theme';
import { restartLink } from './restart';

/** The note under Window frame while the choice is this run's frame. */
const FRAME_HINT = 'Applies at the next start.';

/**
 * The note under Window frame: FRAME_HINT, or, while the choice (`chosen`) is not the frame this run
 * started with (`runningSystem`), that it applies at the next start, before a link to Restart Termpaper
 * (null: no link).
 */
function frameHintText(chosen: Settings['windowFrame'], runningSystem: boolean): string | null {
  if ((chosen === 'system') === runningSystem) return null;
  return `${chosen === 'system' ? 'System' : 'Termpaper'} applies at the next start: `;
}

/** The Window section's loaders: its chrome color, and the note under Window frame. */
export interface WindowLoaders {
  chrome: SectionLoader;
  frame: SectionLoader;
}

export function buildWindowSection(ctx: SectionContext): WindowLoaders {
  const { rows, platform } = ctx;
  const win = rows.addGroup('window', 'Window');
  rows.addSelect(win, 'theme', 'Theme', [...THEME_SETTINGS]);
  if (platform.windowOpacity) rows.addSlider(win, 'windowOpacity', 'Window opacity', 10, 100, 1, percent);
  rows.addSelect(win, 'windowFrame', 'Window frame', [
    { value: 'termpaper', label: 'Termpaper' },
    { value: 'system', label: 'System' },
  ]);
  // Read when Termpaper starts: said, and said plainly while the choice is not this run's frame.
  const frameHint = rows.addHint(win, FRAME_HINT);
  if (platform.mica) rows.addCheckbox(win, 'windowMica', 'Mica backdrop');
  addChromeColorPicker(ctx, win);
  if (platform.systemFrame) rows.addHint(win, "In the system frame, the title bar is the system's color.");
  rows.addCheckbox(win, 'hideBarWhenMaximized', 'Hide menu bar when maximized');
  rows.addHint(win, 'Maximized (on the Mac, full screen or zoomed to fill the screen), the bar with the tabs hides. Rest the mouse at the window\'s top edge to show it.');

  return {
    // The chrome's: the platform's while unset, its System button dim; that button goes back to it once set.
    chrome: (settings) => {
      const chrome = rows.controls.windowChromeColor;
      const chromeSystem = rows.systemButtons.windowChromeColor;
      const chromeUnset = settings.windowChromeColor === undefined;
      if (chrome) {
        chrome.value = (!platform.systemFrame && settings.windowChromeColor) || platformChrome().active;
        chrome.title = chrome.value;
      }
      if (chromeSystem) {
        chromeSystem.textContent = 'System';
        chromeSystem.title = `The system's: ${platformChrome().active}`;
        chromeSystem.disabled = chromeUnset || !!platform.systemFrame;
      }
    },
    frame: (settings) => {
      const text = frameHintText(settings.windowFrame, !!platform.systemFrame);
      if (text === null) frameHint.textContent = FRAME_HINT;
      else frameHint.replaceChildren(text, restartLink(ctx.revealRestart));
    },
  };
}

/**
 * The title bar row's color (`windowChromeColor`, src/chrome.ts): while it is not set the picker shows
 * the platform's, its System button dim; once set, that button gives it the platform's back (unset).
 */
function addChromeColorPicker({ rows, platform, onChanged }: SectionContext, parent: HTMLElement): void {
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
  // Off in the system's frame, whose strip has the system's color.
  const off = !!platform.systemFrame;
  input.disabled = off;
  if (off) lbl.classList.add('settings-dimmed');
  rows.controls[key] = input;
  input.addEventListener('input', () => {
    input.title = input.value;
    onChanged(key, input.value);
  });
  const system = document.createElement('button');
  system.type = 'button';
  system.className = 'settings-button settings-system';
  system.addEventListener('click', () => onChanged(key, undefined));
  rows.systemButtons[key] = system;
  row.append(lbl, input, system);
  row.dataset.searchLabel = 'Window chrome color';
  row.dataset.key = key;
  parent.appendChild(row);
}
