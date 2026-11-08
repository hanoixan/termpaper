/**
 * windowFrame: Settings' Window frame (src/frame.ts, src-tauri/src/frame.rs), in the run's frame.
 *
 * The run's frame is the one its profile's settings had at the start (scripts/self-test.ps1 -WindowFrame
 * writes it there): Termpaper's for every other scene, the system's for this scene's own run.
 * - Both: window_platform and the page have the frame the settings had at start. A window opened at a size
 *   is saved at it (window-options.ts `windowSize`, its inner size), and opened again at that it keeps it,
 *   twice over (a session restore, "new window" at a window's size); and sized as a restore sizes the main
 *   window (`setWindowSize`), it is saved at that size.
 * - Termpaper's: a change of the setting does nothing to the running window (it applies at the next
 *   start): its own window buttons stay, and window_frame still says Termpaper's.
 * - The system's (its standard title bar above the strip, on every platform):
 *   - Termpaper's window buttons are hidden; the strip is Termpaper's own height, with nothing laid out
 *     round the frame.
 *   - A second window, which the frontend opens (Tauri's JS API), is in the system's frame too.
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
}

const px = (v: string) => Math.round(parseFloat(v));

export async function windowFrame(ctx: Ctx): Promise<SceneResult> {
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

    await c.step('a window opened at a size keeps it across a save and a reopen, twice', async () => {
      const asked = { width: SIDE.width, height: SIDE.height };
      const first = await openWindow('frame-size-1', SIDE);
      const saved = await first.call<{ width: number; height: number }>('savedSize');
      const near = (a: { width: number; height: number }, b: { width: number; height: number }) =>
        Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
      c.ok(near(saved, asked), `a window asked for ${JSON.stringify(asked)} is saved at ${JSON.stringify(saved)}`);
      // Reopened at what was saved (a restore; "new window" at this window's size), and again.
      let last = saved;
      for (const label of ['frame-size-2', 'frame-size-3']) {
        const again = await openWindow(label, { ...SIDE, ...last });
        const now = await again.call<{ width: number; height: number }>('savedSize');
        c.ok(near(now, last), `${label}, opened at ${JSON.stringify(last)}, is saved at ${JSON.stringify(now)}: it grew`);
        last = now;
      }
      // Sized as a restore sizes the main window (applyBounds: setWindowSize), twice: it is saved at that.
      for (const size of [{ width: 760, height: 540 }, { width: 720, height: 480 }]) {
        await first.call('resizeTo', size.width, size.height);
        const now = await until(async () => {
          const saved = await first.call<{ width: number; height: number }>('savedSize');
          return near(saved, size) ? saved : null;
        }, `the window resized to ${JSON.stringify(size)}`, 3000, 50).catch(async () => first.call<{ width: number; height: number }>('savedSize'));
        c.ok(near(now, size), `a window sized to ${JSON.stringify(size)} (as a restore sizes it) is saved at ${JSON.stringify(now)}`);
      }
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

    await c.step('Termpaper\'s window buttons are hidden, and the strip is its own height below the title bar', async () => {
      const now = await invoke<Metrics>('window_frame');
      c.note(`window_frame: ${JSON.stringify(now)}`);
      c.ok(getComputedStyle(controls).display === 'none', 'Termpaper\'s window buttons show');
      const bar = getComputedStyle(document.getElementById('titlebar')!);
      c.ok(px(bar.height) === 36, `the strip is ${bar.height} high, not 36px`);
      c.ok(px(bar.paddingLeft) === 0 && px(bar.paddingRight) === 0, `the strip has room laid out for the frame: ${bar.paddingLeft}, ${bar.paddingRight}`);
    });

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
