/**
 * windowChrome: the title bar row's colour (Settings' Window chrome color, src/chrome.ts) and the window's
 * corners.
 *
 * - The row starts in the platform's chrome colour as window_platform reads it (an active window's, or
 *   an inactive one's: a test window has no focus), with the text on it readable (WCAG's 4.5:1).
 * - With the accent on title bars (mocked: an active and an inactive colour that differ), the row is the
 *   colour for the OS window's own focus, not the page's (DevTools' focus emulation makes the page focused).
 * - A change of the platform's colours (`platform-chrome`, sent here as the app sends it) recolours the
 *   row at once while the setting is unset, and the pane bars keep Termpaper's palette; the row takes the
 *   inactive colour while the window is inactive and the active one while it is active (the focus mocked:
 *   giving it the window would take it from the user).
 * - The setting recolours it at once, active or not, and holds against a platform change; System gives it
 *   back.
 * - Where the platform's two colours are one (Windows without the accent on title bars, GTK), an inactive
 *   window's text and icons dim, as the platforms' own inactive title bars do: the active tab's title still at 4.5:1.
 * - The page clips its corners exactly where window_platform gives a radius (Linux's desktops), never on
 *   Windows (DWM rounds Windows 11's; Windows 10's are square). With a radius (mocked where there is none)
 *   the clip is square while the window is maximized (mocked too: maximizing would activate the window).
 *   The radius and the corners are as they were after.
 * - A window the frontend opens is built as the app's own: its web view's background clear (Windows), and
 *   its corners clipped by the page exactly where this window's are.
 */
import { emit } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, openWindow, sleep, SETTLE } from '../app';
import { evalIn } from '../../harness/input';
import { SIDE } from './windows';
import { getSettings, updateSetting } from '../../settings';
import {
  applyChrome, contrast, MIN_TEXT_CONTRAST, parseHex, platformChrome, setWindowActive, setWindowRadius, setWindowSquare, windowActiveNow,
  windowRadiusNow,
} from '../../chrome';
import type { PlatformChrome } from '../../chrome';
import { systemFrame } from '../../frame';

/** `rgb(r, g, b)` (a computed colour) as `#rrggbb`. */
function hexOf(computed: string): string {
  const m = computed.match(/\d+/g) ?? [];
  return `#${m.slice(0, 3).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
}

const barColour = () => hexOf(getComputedStyle(document.getElementById('titlebar')!).backgroundColor);
const bodyClip = () => getComputedStyle(document.body).clipPath;

/** The active tab's text reads on it. */
function tabReads(): number {
  const tab = document.querySelector<HTMLElement>('.titlebar-tab.active')!;
  return contrast(parseHex(hexOf(getComputedStyle(tab).color))!, parseHex(hexOf(getComputedStyle(tab).backgroundColor))!);
}

export async function windowChrome(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowChrome');
  // Termpaper's frame's row: the system's frame has the system's (windowFrame checks it).
  if (systemFrame()) return c.skip("the system's frame: its strip is the system's colour (windowFrame)");
  const keep = { set: getSettings().windowChromeColor, platform: platformChrome() };
  const platform = await invoke<{ chrome: PlatformChrome; windowRadius: number }>('window_platform');
  const radius = platform.windowRadius;
  // Square now where the page rounds the window (it is maximized): so it is left.
  const wasSquare = radius > 0 && windowRadiusNow() === 0;
  // The OS window's focus (a test window has none), not the page's: DevTools' focus emulation, on in the
  // app suite, makes the page focused while the window stays inactive.
  const focused = await getCurrentWindow().isFocused();
  const wasActive = windowActiveNow();
  const send = (colours: PlatformChrome) => emit('platform-chrome', colours);
  const setActive = (on: boolean) => {
    setWindowActive(on);
    applyChrome(getSettings());
  };
  // Colours read as set, not part way through the tabs' and buttons' colour transitions.
  const still = document.createElement('style');
  still.textContent = '*, *::before, *::after { transition: none !important; }';
  document.head.appendChild(still);
  try {
    await c.step('the row starts in the platform\'s colour, its text readable', async () => {
      c.note(`the platform's chrome colours: ${platform.chrome.active} active, ${platform.chrome.inactive} inactive; a corner radius of ${radius} px`);
      c.ok(/^#[0-9a-f]{6}$/.test(platform.chrome.active) && /^#[0-9a-f]{6}$/.test(platform.chrome.inactive), `window_platform's chrome colours are ${JSON.stringify(platform.chrome)}`);
      if (getSettings().windowChromeColor !== undefined) updateSetting('windowChromeColor', undefined);
      c.ok(wasActive === focused, `the row takes the window as ${wasActive ? 'active' : 'inactive'}, but the window is ${focused ? 'focused' : 'not focused'}`);
      const expected = focused ? platform.chrome.active : platform.chrome.inactive;
      c.ok(barColour() === expected, `the title bar is ${barColour()}, not the platform's ${expected}`);
      // An inactive window's text is dimmed, as the platforms' (the active tab's title still 4.5:1).
      c.ok(tabReads() >= MIN_TEXT_CONTRAST, `the active tab's text has ${tabReads().toFixed(2)}:1 on it, under ${MIN_TEXT_CONTRAST}:1`);
    });

    await c.step('with the accent on title bars (mocked), the row is the colour for the window\'s own focus', async () => {
      // Windows' accent and its inactive colour, as chrome.rs sends them: they differ, as on most machines.
      await send({ active: '#0078d4', inactive: '#202020' });
      const expected = focused ? '#0078d4' : '#202020';
      await until(() => barColour() === expected || null, `the title bar in the ${focused ? 'active' : 'inactive'} colour ${expected} (it is ${barColour()})`, 3000, 20);
    });

    await c.step('a platform change recolours the row at once, and the focused pane\'s bar in the active tab\'s colour', async () => {
      const header = document.querySelector<HTMLElement>('.split-view-leaf-focused > .pane-header');
      const tab = () => getComputedStyle(document.querySelector('.titlebar-tab.active')!).backgroundColor;
      setActive(true);
      await send({ active: '#f3f3f3', inactive: '#f3f3f3' });
      await until(() => barColour() === '#f3f3f3' || null, 'the title bar in the platform\'s new colour', 3000, 20);
      c.ok(tabReads() >= MIN_TEXT_CONTRAST, 'the active tab\'s text does not read on a light row');
      if (header) {
        c.ok(getComputedStyle(header).backgroundColor === tab(), `the focused pane's bar is ${getComputedStyle(header).backgroundColor}, not the active tab's ${tab()}`);
        const reads = contrast(parseHex(hexOf(getComputedStyle(header).color))!, parseHex(hexOf(getComputedStyle(header).backgroundColor))!);
        c.ok(reads >= MIN_TEXT_CONTRAST, `the focused pane bar's text has ${reads.toFixed(2)}:1 on it`);
      }
    });

    await c.step('an inactive window takes the platform\'s inactive colour, an active one the active', async () => {
      await send({ active: '#0078d4', inactive: '#202020' });
      await until(() => barColour() === '#0078d4' || null, 'the active window\'s accent', 3000, 20);
      setActive(false);
      c.ok(barColour() === '#202020', `inactive, the title bar is ${barColour()}, not the inactive colour`);
      setActive(true);
      c.ok(barColour() === '#0078d4', `active again, the title bar is ${barColour()}`);
    });

    await c.step('with one colour for both (Windows without the accent, GTK), an inactive window\'s text and icons dim', async () => {
      await send({ active: '#202020', inactive: '#202020' });
      setActive(true);
      await until(() => barColour() === '#202020' || null, 'the title bar in #202020', 3000, 20);
      const tabText = () => hexOf(getComputedStyle(document.querySelector('.titlebar-tab.active')!).color);
      const icon = () => hexOf(getComputedStyle(document.getElementById('titlebar-new-tab')!).color);
      const active = { text: tabText(), icon: icon(), reads: tabReads() };
      setActive(false);
      const inactive = { text: tabText(), icon: icon(), reads: tabReads() };
      c.note(`active ${JSON.stringify(active)}, inactive ${JSON.stringify(inactive)}`);
      c.ok(inactive.text !== active.text && inactive.reads < active.reads, `inactive, the active tab's text is ${inactive.text}, not dimmer than ${active.text}`);
      c.ok(inactive.icon !== active.icon, `inactive, the buttons' icons are ${inactive.icon}, as active`);
      c.ok(inactive.reads >= MIN_TEXT_CONTRAST, `inactive, the active tab's text has ${inactive.reads.toFixed(2)}:1, under 4.5:1`);
      setActive(true);
      c.ok(tabText() === active.text, `active again, the tab's text is ${tabText()}, not ${active.text}`);
    });

    await c.step('the setting recolours it, holds against the platform, and System gives it back', async () => {
      updateSetting('windowChromeColor', '#336699');
      c.ok(barColour() === '#336699', `the title bar is ${barColour()} after the setting`);
      setActive(false);
      c.ok(barColour() === '#336699', `inactive, the set colour gave way to ${barColour()}`);
      setActive(true);
      await send({ active: '#202020', inactive: '#202020' });
      await sleep(SETTLE.nothingHappens);
      c.ok(barColour() === '#336699', `a platform change took the row from the setting (${barColour()})`);
      updateSetting('windowChromeColor', undefined);
      c.ok(barColour() === '#202020', `the title bar is ${barColour()}, not the platform's, after System`);
    });

    await c.step('a window the frontend opens is built as the app\'s own: transparent, its corners the platform\'s', async () => {
      await openWindow('chrome-2', SIDE);
      // Its web view's own background is clear (Windows; elsewhere the engine has no such setting here).
      const s = await invoke<{ defaultBackgroundAlpha?: number | null }>('selftest_engine', { label: 'chrome-2' });
      if (s?.defaultBackgroundAlpha !== undefined) {
        c.ok(s.defaultBackgroundAlpha === 0, `the second window's web view background has alpha ${s.defaultBackgroundAlpha}: the corners the platform rounds cannot show`);
      }
      // The page rounds it as it rounds this one (the radius where the platform gives one: Linux's).
      const clip = await evalIn<string>('chrome-2', 'getComputedStyle(document.body).clipPath');
      c.ok((radius > 0) === (clip !== 'none'), `the second window's corner clip is ${clip}, with a radius of ${radius} px`);
    });

    await c.step('the page clips its corners where the platform gives a radius, square while maximized', async () => {
      if (/^Win/.test(navigator.platform)) c.ok(radius === 0, `the page rounds a Windows window by ${radius} px: DWM rounds it`);
      const rounded = radius > 0 && !wasSquare;
      c.ok(rounded === /round/.test(bodyClip()), `a radius of ${radius} px${wasSquare ? ' (maximized)' : ''}, and the page's clip is ${bodyClip()}`);
      const mocked = radius > 0 ? radius : 15;
      setWindowRadius(mocked);
      setWindowSquare(false);
      c.ok(new RegExp(`round ${mocked}px`).test(bodyClip()), `with a ${mocked} px radius the page's clip is ${bodyClip()}`);
      setWindowSquare(true);
      c.ok(bodyClip() === 'none', `maximized, the page's clip is ${bodyClip()}`);
      setWindowSquare(false);
      c.ok(new RegExp(`round ${mocked}px`).test(bodyClip()), `restored, the page's clip is ${bodyClip()}`);
    });
  } finally {
    still.remove();
    setWindowRadius(radius);
    setWindowSquare(wasSquare);
    setWindowActive(wasActive);
    await send(keep.platform).catch(() => {});
    await until(() => platformChrome().active === keep.platform.active || null, 'the platform\'s colour back', 3000, 20).catch(() => {});
    if (getSettings().windowChromeColor !== keep.set) updateSetting('windowChromeColor', keep.set);
    applyChrome(getSettings());
  }
  return c.result();
}
