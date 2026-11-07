/**
 * windowFrame: Settings' Window frame (src/frame.ts, src-tauri/src/frame.rs), in the run's frame.
 *
 * The run's frame is the one its profile's settings had at the start (scripts/self-test.ps1 -WindowFrame
 * writes it there): Termpaper's for every other scene, the system's for this scene's own run.
 * - Both: window_platform and the page have the frame the settings had at start.
 * - Termpaper's: a change of the setting does nothing to the running window (it applies at the next
 *   start): its own window buttons stay, and window_frame still says Termpaper's.
 * - The system's:
 *   - Termpaper's window buttons are hidden, and the strip has the room the frame gives it.
 *   - The strip is the system's colour whatever Window chrome color says, which Settings has greyed out.
 *   - On Windows, found without the pointer (`selftest_frame_hits`): DWM's caption buttons answer
 *     minimize, maximize and close (8, 9, 20) on the window itself, where the web view is cut away; the top
 *     band resizes (HTTOP, 12); the strip's empty space is a caption (2), its own `app-region: drag`, and a
 *     tab is the page's (1).
 *   - A second window is in the system's frame too.
 */
import { invoke } from '../../invoke';
import type { SceneResult } from '../../harness/runner';
import { evalIn } from '../../harness/input';
import { until } from '../../harness/wait';
import { Checks, Ctx, openWindow, SETTLE, sleep } from '../app';
import { SIDE } from './windows';
import { getSettings, updateSetting } from '../../settings';
import { frameNow, systemFrame } from '../../frame';
import { chromeColour, platformChrome, windowActiveNow } from '../../chrome';

interface Metrics {
  mode: string;
  platform: string;
  stripHeight: number;
  left: number;
  right: number;
  top: number;
}

interface Hits {
  buttons: { window: number; cut: boolean }[] | null;
  band: { height: number; window: number };
  at: { class: string; code: number }[];
  maximized: boolean;
}

const HTCLIENT = 1;
const HTCAPTION = 2;
const HTMINBUTTON = 8;
const HTMAXBUTTON = 9;
const HTTOP = 12;
const HTCLOSE = 20;

const px = (v: string) => Math.round(parseFloat(v));

const centre = (el: Element) => {
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
};

export async function windowFrame(_ctx: Ctx): Promise<SceneResult> {
  const c = new Checks('windowFrame');
  const expected = (await invoke<string | null>('selftest_env', { name: 'TERMPAPER_SELFTEST_WINDOW_FRAME' })) === 'system' ? 'system' : 'termpaper';
  const platform = await invoke<{ frame: Metrics }>('window_platform');
  const keep = { frame: getSettings().windowFrame, chrome: getSettings().windowChromeColor };
  const controls = document.getElementById('titlebar-controls')!;
  try {
    await c.step('the window has the frame its settings had at the start', async () => {
      c.note(`the run's frame: ${platform.frame.mode} (${JSON.stringify(platform.frame)})`);
      c.ok(platform.frame.mode === expected, `window_platform's frame is ${platform.frame.mode}, but the profile's settings had ${expected}`);
      c.ok(frameNow().mode === expected, `the page's frame is ${frameNow().mode}`);
    });

    if (expected === 'termpaper') {
      await c.step('a change applies at the next start: the window keeps Termpaper\'s frame', async () => {
        updateSetting('windowFrame', 'system');
        await sleep(SETTLE.nothingHappens);
        const now = await invoke<Metrics>('window_frame');
        c.ok(now.mode === 'termpaper', `window_frame says ${now.mode} after the setting changed`);
        c.ok(!systemFrame(), 'the page took the system\'s frame at once');
        c.ok(getComputedStyle(controls).display !== 'none', 'Termpaper\'s window buttons went');
      });
      return c.result();
    }

    await c.step('Termpaper\'s window buttons are hidden, and the strip has the frame\'s room', async () => {
      const now = await invoke<Metrics>('window_frame');
      c.note(`window_frame: ${JSON.stringify(now)}`);
      c.ok(getComputedStyle(controls).display === 'none', 'Termpaper\'s window buttons show');
      const bar = getComputedStyle(document.getElementById('titlebar')!);
      c.ok(px(bar.height) === Math.round(now.stripHeight), `the strip is ${bar.height} high, not ${now.stripHeight}px`);
      c.ok(px(bar.paddingLeft) === Math.round(now.left), `the strip's left room is ${bar.paddingLeft}, not ${now.left}px`);
      c.ok(px(bar.paddingRight) === Math.round(now.right), `the strip's right room is ${bar.paddingRight}, not ${now.right}px`);
      if (now.platform === 'windows') c.ok(now.right >= 3 * 40, `DWM's caption buttons are ${now.right}px wide`);
    });

    await c.step('the strip is the system\'s colour, and Window chrome color is greyed out', async () => {
      updateSetting('windowChromeColor', '#336699');
      const platformColour = windowActiveNow() ? platformChrome().active : platformChrome().inactive;
      c.ok(chromeColour(getSettings()) === platformColour, `the strip's colour is ${chromeColour(getSettings())}, not the system's ${platformColour}`);
      const picker = [...document.querySelectorAll<HTMLInputElement>('.settings-panel input[type="color"]')]
        .find((i) => i.parentElement?.textContent?.includes('Window chrome color'));
      c.ok(!!picker?.disabled, 'Window chrome color is not greyed out');
    });

    if (platform.frame.platform === 'windows') {
      await c.step('DWM\'s caption buttons, the top band and the strip as a caption, hit as the system hits them', async () => {
        const spacer = document.getElementById('titlebar-spacer')!;
        const tab = document.querySelector('.titlebar-tab.active')!;
        const hits = await invoke<Hits>('selftest_frame_hits', { points: [centre(spacer), centre(tab)] });
        c.note(`hits: ${JSON.stringify(hits)}`);
        const codes = (hits.buttons ?? []).map((b) => b.window);
        c.ok(JSON.stringify(codes) === JSON.stringify([HTMINBUTTON, HTMAXBUTTON, HTCLOSE]), `the caption buttons answer ${JSON.stringify(codes)}, not minimize, maximize, close`);
        c.ok((hits.buttons ?? []).every((b) => b.cut), 'the web view covers a caption button');
        if (!hits.maximized) c.ok(hits.band.height > 0 && hits.band.window === HTTOP, `the top band (${hits.band.height}px) answers ${hits.band.window}, not HTTOP`);
        c.ok(hits.at[0]?.code === HTCAPTION, `the strip's empty space answers ${JSON.stringify(hits.at[0])}, not HTCAPTION`);
        c.ok(hits.at[1]?.code === HTCLIENT, `a tab answers ${JSON.stringify(hits.at[1])}, not HTCLIENT`);
        const region = getComputedStyle(spacer).getPropertyValue('app-region') || getComputedStyle(spacer).getPropertyValue('-webkit-app-region');
        c.ok(region === 'drag', `the strip's empty space has app-region ${region || 'none'}`);
        c.ok(!document.querySelector('#titlebar [data-tauri-drag-region]'), 'Termpaper\'s drag region is still on the strip');
      });
    }

    await c.step('a second window has the system\'s frame too', async () => {
      await openWindow('frame-2', SIDE);
      const shown = await until(
        () => evalIn<boolean>('frame-2', 'document.documentElement.classList.contains("tp-frame-system") && getComputedStyle(document.getElementById("titlebar-controls")).display === "none"').catch(() => false),
        'the second window in the system\'s frame', 10000, 100,
      ).catch(() => false);
      c.ok(shown, 'the second window is not in the system\'s frame');
    });
  } finally {
    if (getSettings().windowFrame !== keep.frame) updateSetting('windowFrame', keep.frame);
    if (getSettings().windowChromeColor !== keep.chrome) updateSetting('windowChromeColor', keep.chrome);
  }
  return c.result();
}
