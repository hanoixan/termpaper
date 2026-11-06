/**
 * windowChrome: the title bar row's colour (Settings' Window chrome color, src/chrome.ts) and the window's
 * corners.
 *
 * - The row starts in the platform's chrome colour, as window_platform reads it, with the text on it
 *   readable (WCAG's 4.5:1).
 * - A change of the platform's colour (`platform-chrome`, sent here as the app sends it) recolours the row
 *   at once while the setting is unset, and the pane bars keep Termpaper's palette.
 * - The setting recolours it at once, and holds against a platform change; System gives it back.
 * - The page rounds no corner on Windows (DWM rounds Windows 11's; Windows 10's are square). Where it
 *   rounds them (a radius mocked as Linux has it) the clip is on the page, and square while maximized
 *   (the maximized state mocked too: maximizing would activate the window).
 */
import { emit } from '@tauri-apps/api/event';
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import { until } from '../../harness/wait';
import { Checks, Ctx, sleep, SETTLE } from '../app';
import { getSettings, updateSetting } from '../../settings';
import { contrast, MIN_TEXT_CONTRAST, parseHex, platformChrome, setWindowRadius, setWindowSquare, windowRadiusNow } from '../../chrome';

/** `rgb(r, g, b)` (a computed colour) as `#rrggbb`. */
function hexOf(computed: string): string {
  const m = computed.match(/\d+/g) ?? [];
  return `#${m.slice(0, 3).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
}

const barColour = () => hexOf(getComputedStyle(document.getElementById('titlebar')!).backgroundColor);

export async function windowChrome(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowChrome');
  const keep = { set: getSettings().windowChromeColor, platform: platformChrome() };
  const sendPlatform = (colour: string) => emit('platform-chrome', colour);
  try {
    await c.step('the row starts in the platform\'s colour, its text readable', async () => {
      const platform = await invoke<{ chrome: string }>('window_platform');
      c.note(`the platform's chrome colour: ${platform.chrome}`);
      c.ok(/^#[0-9a-f]{6}$/.test(platform.chrome), `window_platform's chrome colour is ${platform.chrome}`);
      if (getSettings().windowChromeColor !== undefined) updateSetting('windowChromeColor', undefined);
      c.ok(barColour() === platform.chrome, `the title bar is ${barColour()}, not the platform's ${platform.chrome}`);
      const tab = document.querySelector<HTMLElement>('.titlebar-tab.active')!;
      const text = parseHex(hexOf(getComputedStyle(tab).color))!;
      const back = parseHex(hexOf(getComputedStyle(tab).backgroundColor))!;
      c.ok(contrast(text, back) >= MIN_TEXT_CONTRAST, `the active tab's text has ${contrast(text, back).toFixed(2)}:1 on it`);
    });

    await c.step('a platform change recolours the row at once, and the pane bars keep theirs', async () => {
      const header = document.querySelector<HTMLElement>('.pane-header');
      const headerWas = header ? getComputedStyle(header).backgroundColor : null;
      await sendPlatform('#f3f3f3');
      await until(() => barColour() === '#f3f3f3' || null, 'the title bar in the platform\'s new colour', 3000, 20);
      const tab = document.querySelector<HTMLElement>('.titlebar-tab.active')!;
      const text = parseHex(hexOf(getComputedStyle(tab).color))!;
      c.ok(contrast(text, parseHex(hexOf(getComputedStyle(tab).backgroundColor))!) >= MIN_TEXT_CONTRAST, 'the active tab\'s text does not read on a light row');
      if (header) c.ok(getComputedStyle(header).backgroundColor === headerWas, 'the pane bar took the chrome colour');
    });

    await c.step('the setting recolours it, holds against the platform, and System gives it back', async () => {
      updateSetting('windowChromeColor', '#336699');
      c.ok(barColour() === '#336699', `the title bar is ${barColour()} after the setting`);
      await sendPlatform('#202020');
      await sleep(SETTLE.nothingHappens);
      c.ok(barColour() === '#336699', `a platform change took the row from the setting (${barColour()})`);
      updateSetting('windowChromeColor', undefined);
      c.ok(barColour() === '#202020', `the title bar is ${barColour()}, not the platform's, after System`);
    });

    await c.step('the page rounds no corner here, and squares those it rounds while maximized', async () => {
      const body = () => getComputedStyle(document.body).clipPath;
      c.ok(windowRadiusNow() === 0 && body() === 'none', `the page rounds the window by ${windowRadiusNow()} px (clip ${body()}): the system rounds Windows'`);
      setWindowRadius(15);
      c.ok(/round 15px/.test(body()), `with the desktop's 15 px the page's clip is ${body()}`);
      setWindowSquare(true);
      c.ok(body() === 'none', `maximized, the page's clip is ${body()}`);
      setWindowSquare(false);
      c.ok(/round 15px/.test(body()), `restored, the page's clip is ${body()}`);
      c.ok(!(await invoke<boolean>('window_is_maximized')), 'the window is maximized');
    });
  } finally {
    setWindowSquare(false);
    setWindowRadius(0);
    await sendPlatform(keep.platform).catch(() => {});
    await until(() => platformChrome() === keep.platform || null, 'the platform\'s colour back', 3000, 20).catch(() => {});
    if (getSettings().windowChromeColor !== keep.set) updateSetting('windowChromeColor', keep.set);
  }
  return c.result();
}
