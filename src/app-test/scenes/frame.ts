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
 * - The system's:
 *   - Termpaper's window buttons are hidden, and the strip has the room the frame gives it.
 *   - The strip is the system's colour whatever Window chrome color says, which Settings has greyed out.
 *   - On Windows, found without the pointer (`selftest_frame_hits`): DWM's caption buttons answer
 *     minimize, maximize and close (8, 9, 20) on the window itself, where the web view is cut away; the top
 *     band resizes (HTTOP, 12), over the close button too (HTTOPRIGHT, 14); the strip's empty space is a
 *     caption (2), its own `app-region: drag`, and a tab is the page's (1). The web view's own background
 *     is transparent (alpha 0), so DWM's frame shows through the strip. The tabs start at the window's top
 *     and show whole: the page draws the top band, where its own band (`#titlebar-resize-top`, as high as
 *     the frame's band, up to DWM's buttons) lies over the tabs' top to resize the window.
 *   - A second window, which the frontend opens (Tauri's JS API), is in the system's frame too: its page,
 *     and on Windows its transparency and the same hits.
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
  band: { height: number; window: number; corner: number };
  at: { class: string; code: number }[];
  maximized: boolean;
}

const HTCLIENT = 1;
const HTCAPTION = 2;
const HTMINBUTTON = 8;
const HTMAXBUTTON = 9;
const HTTOP = 12;
const HTCLOSE = 20;

const HTTOPRIGHT = 14;

const px = (v: string) => Math.round(parseFloat(v));

/** The WebView2 background's alpha of window `label` (this one: null), from the engine's settings. */
async function backgroundAlpha(label: string | null): Promise<number | null> {
  const s = await invoke<{ defaultBackgroundAlpha?: number | null }>('selftest_engine', { label });
  return s.defaultBackgroundAlpha ?? null;
}

/**
 * A window's hits as the system's frame has them: DWM's buttons minimize, maximize, close where the web
 * view is cut away; the top band resizing, its corner over the close button too; the strip's empty space
 * a caption; a tab the page's.
 */
function checkHits(c: Checks, who: string, hits: Hits): void {
  const codes = (hits.buttons ?? []).map((b) => b.window);
  c.ok(JSON.stringify(codes) === JSON.stringify([HTMINBUTTON, HTMAXBUTTON, HTCLOSE]), `${who}: the caption buttons answer ${JSON.stringify(codes)}, not minimize, maximize, close`);
  c.ok((hits.buttons ?? []).length === 3 && (hits.buttons ?? []).every((b) => b.cut), `${who}: the web view covers a caption button`);
  if (!hits.maximized) {
    c.ok(hits.band.height > 0 && hits.band.window === HTTOP, `${who}: the top band (${hits.band.height}px) answers ${hits.band.window}, not HTTOP`);
    c.ok(hits.band.corner === HTTOPRIGHT, `${who}: the band over the close button answers ${hits.band.corner}, not HTTOPRIGHT`);
  }
  c.ok(hits.at[0]?.code === HTCAPTION, `${who}: the strip's empty space answers ${JSON.stringify(hits.at[0])}, not HTCAPTION`);
  c.ok(hits.at[1]?.code === HTCLIENT, `${who}: a tab answers ${JSON.stringify(hits.at[1])}, not HTCLIENT`);
}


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
        const hits = await ctx.main.call<Hits>('frameHits');
        c.note(`hits: ${JSON.stringify(hits)}`);
        checkHits(c, 'the main window', hits);
        const region = getComputedStyle(spacer).getPropertyValue('app-region') || getComputedStyle(spacer).getPropertyValue('-webkit-app-region');
        c.ok(region === 'drag', `the strip's empty space has app-region ${region || 'none'}`);
        c.ok(!document.querySelector('#titlebar [data-tauri-drag-region]'), 'Termpaper\'s drag region is still on the strip');
        c.ok(await backgroundAlpha(null) === 0, 'the main window\'s web view is not transparent');
        // The tabs whole from the window's top, the page's resize band over their top.
        const f = frameNow();
        const tab = document.querySelector<HTMLElement>('.titlebar-tab')!.getBoundingClientRect();
        c.ok(Math.abs(tab.top) < 0.5, `the first tab's top is at ${tab.top}, not the window's top`);
        const band = document.getElementById('titlebar-resize-top')?.getBoundingClientRect();
        c.ok(!!band && Math.abs(band.top) < 0.5 && Math.abs(band.height - f.top) < 0.5 && Math.abs(window.innerWidth - f.right - band.right) < 0.5,
          `the page's top band is ${JSON.stringify(band)}, not ${f.top} px high up to ${window.innerWidth - f.right}`);
        const x = Math.round(tab.left + tab.width / 2);
        c.ok(document.elementFromPoint(x, 1)?.id === 'titlebar-resize-top', `over the tab's top is ${document.elementFromPoint(x, 1)?.className}, not the band`);
        c.ok(!!document.elementFromPoint(x, Math.round(f.top) + 2)?.closest('.titlebar-tab'), 'below the band is not the tab');
      });
    }

    await c.step('a second window has the system\'s frame too: its page, its hits and its transparency', async () => {
      const second = await openWindow('frame-2', SIDE);
      const shown = await until(
        () => evalIn<boolean>('frame-2', 'document.documentElement.classList.contains("tp-frame-system") && getComputedStyle(document.getElementById("titlebar-controls")).display === "none"').catch(() => false),
        'the second window in the system\'s frame', 10000, 100,
      ).catch(() => false);
      c.ok(shown, 'the second window is not in the system\'s frame');
      if (platform.frame.platform !== 'windows') return;
      // Opened by the frontend (Tauri's JS API): built transparent and subclassed, as the app's own.
      const alpha = await backgroundAlpha('frame-2');
      c.ok(alpha === 0, `the second window's web view background has alpha ${alpha}: the strip hides DWM's frame`);
      // Its region cut once its own room is asked (a resize settles it; its page asks at start).
      await until(async () => {
        const h = await second.call<Hits>('frameHits');
        return (h.buttons ?? []).every((b) => b.cut) && h.at[0]?.code === HTCAPTION ? h : null;
      }, 'the second window\'s strip as a caption', 10000, 200).catch(() => null);
      const hits = await second.call<Hits>('frameHits');
      c.note(`the second window's hits: ${JSON.stringify(hits)}`);
      checkHits(c, 'the second window', hits);
    });
    } finally {
    if (getSettings().windowFrame !== keep.frame) updateSetting('windowFrame', keep.frame);
    if (getSettings().windowChromeColor !== keep.chrome) updateSetting('windowChromeColor', keep.chrome);
  }
  return c.result();
}
