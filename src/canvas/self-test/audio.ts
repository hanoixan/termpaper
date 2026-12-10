import { invoke } from '../../invoke';
import { foreground, Input } from '../../harness/input';
import { listen } from '@tauri-apps/api/event';
import { AudioPages, followMute } from '../../audio/pages';
import type { Rect } from '../../audio/speaker';
import { getWindowAudio, type AudioState, type WindowAudio } from '../../audio/window-audio';
import { cellMetrics } from '../../cell-metrics';
import type { CanvasRecord } from '../host';
import type { SceneResult } from '../../harness/runner';
import { KEY, makeTestPane, TestPane } from './pane';
import { log } from '../../log';

/** A looping 440 Hz tone as a WAV data: URL, made in the page (no file). */
const TONE = `function tone() {
  const rate = 8000, n = rate, buf = new ArrayBuffer(44 + n * 2), d = new DataView(buf);
  const s = (o, t) => { for (let i = 0; i < t.length; i++) d.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt ');
  d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true);
  s(36, 'data'); d.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) d.setInt16(44 + i * 2, Math.sin(i / rate * 2 * Math.PI * 440) * 3000, true);
  let bin = '';
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return 'data:audio/wav;base64,' + btoa(bin);
}
function playTone() {
  const audio = new Audio(tone());
  audio.loop = true;
  audio.play();
}`;

/** An animating canvas that tries to play the tone, unmuted, with no interaction. */
const CANVAS_PAGE = `<script>${TONE}
termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  const draw = (t) => {
    g.fillStyle = 'rgb(40,' + (100 + Math.floor(t / 10) % 100) + ',60)';
    g.fillRect(0, 0, c.width, c.height);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  playTone();
});</script>`;

/** Line feed content that tries to play the tone, unmuted, with no interaction. */
const LINE_FEED_PAGE = `<div style="height:100%;background:#203040"></div><script>${TONE}
playTone();</script>`;

/** Line feed content that starts a 440 Hz oscillator in an AudioContext, with no interaction (it stays suspended). */
const AUDIO_CONTEXT_PAGE = `<div style="height:100%;background:#302040"></div><script>
const ctx = new AudioContext();
const osc = ctx.createOscillator();
const gain = ctx.createGain();
gain.gain.value = 0.1;
osc.frequency.value = 440;
osc.connect(gain).connect(ctx.destination);
osc.start();</script>`;

type Kind = 'canvas page' | 'line feed content' | 'AudioContext content';

interface SoundPage {
  kind: Kind;
  pane: TestPane;
  /** The page's window, as its messages name it. */
  source: Window;
  frame: HTMLIFrameElement;
  /** The part of the page's area inside the pane's viewport, worked out here from the layout. */
  visible: Rect;
  /** A canvas page's record (its frames), for line feed content null. */
  record: CanvasRecord | null;
}

const screenOf = (pane: TestPane) => pane.terminal.element!.querySelector<HTMLElement>('.xterm-screen')!;

/**
 * Each kind of page, with the tone refused, and its area scrolled partly out
 * of view so that its icon must go by the visible part: a canvas bound to 3
 * rows × 10 columns at the top, scrolled up 1 row (2 rows show); line feed
 * content of 6 rows at the top, scrolled up 2 rows (4 show).
 * @internal Exported for its tests.
 */
export async function openSoundPage(kind: Kind, audio: AudioPages): Promise<SoundPage> {
  const pane = await makeTestPane(60, 12, kind === 'canvas page' ? { audio } : { audio, lineFeed: true });
  try {
    return await (kind === 'canvas page' ? canvasSoundPage(pane)
      : lineFeedSoundPage(pane, kind, kind === 'AudioContext content' ? AUDIO_CONTEXT_PAGE : LINE_FEED_PAGE));
  } catch (err) {
    pane.dispose(); // the scene never gets the pane to dispose
    throw err;
  }
}

async function canvasSoundPage(pane: TestPane): Promise<SoundPage> {
  await pane.send(`cv;k=${KEY};v=1;w=32;h=32`, CANVAS_PAGE);
  await pane.send(`td;k=${KEY};t=1;v=1;r=3;c=10`);
  await pane.send(`dr;k=${KEY};t=1`);
  await pane.feed('\x1b[12;1H\n');
  await pane.settle(1000);
  const record = pane.canvas.handler.host.liveRecords()[0];
  const frame = record?.page?.element as HTMLIFrameElement | undefined;
  if (!record || !frame?.contentWindow) throw new Error('no live canvas');
  const css = cellMetrics(pane.terminal)!;
  const screen = screenOf(pane).getBoundingClientRect();
  const visible = { left: screen.left, top: screen.top, right: screen.left + 10 * css.width, bottom: screen.top + 2 * css.height };
  return { kind: 'canvas page', pane, source: frame.contentWindow, frame, visible, record };
}

async function lineFeedSoundPage(pane: TestPane, kind: Kind, html: string): Promise<SoundPage> {
  await pane.send(`c;k=${KEY};i=0;cb=5`, html);
  await pane.feed('\x1b[12;1H\n\n');
  await pane.settle(1000);
  const frame = screenOf(pane).querySelector('iframe');
  if (!frame?.contentWindow) throw new Error('no line feed content');
  const f = frame.getBoundingClientRect();
  const screen = screenOf(pane).getBoundingClientRect();
  // Partly scrolled out at the top, as set up: otherwise the check below proves nothing about the visible part.
  if (!(f.top < screen.top && f.bottom > screen.top)) throw new Error(`content not partly scrolled out: ${f.top}-${f.bottom}, screen from ${screen.top}`);
  const visible = {
    left: Math.max(f.left, screen.left), top: Math.max(f.top, screen.top),
    right: Math.min(f.right, screen.right), bottom: Math.min(f.bottom, screen.bottom),
  };
  return { kind, pane, source: frame.contentWindow, frame, visible, record: null };
}

const until = async (test: () => boolean, ms: number): Promise<boolean> => {
  const end = performance.now() + ms;
  while (!test() && performance.now() < end) await new Promise((r) => setTimeout(r, 50));
  return test();
};

const KINDS: Kind[] = ['canvas page', 'line feed content', 'AudioContext content'];

let started: Promise<WindowAudio> | null = null;

/**
 * The window's audio, started once per run as window/chrome.ts starts it (the self-test
 * returns before that). A start that failed is not kept: the next scene tries again.
 */
function startedWindowAudio(): Promise<WindowAudio> {
  started ??= getWindowAudio().start(true).then(() => getWindowAudio(), (err) => {
    started = null;
    throw err;
  });
  return started;
}

/**
 * Mute the window again after a scene's page. A failure is logged and noted in
 * the details, never thrown: it must not take the place of the scene's own error.
 */
async function muteAgain(scene: SceneAudio, details: string[]): Promise<boolean> {
  try {
    await scene.audio.setMuted(true);
    return true;
  } catch (err) {
    log.warn('self-test', 'muting the window again failed:', err);
    details.push(`muting the window again failed: ${String(err)}`);
    return false;
  }
}

interface SceneAudio {
  audio: WindowAudio;
  pages: AudioPages;
  dispose(): void;
}

/**
 * The app's wiring (getAudioPages): pages that follow the window's mute,
 * hiding every icon while it is muted. The window starts muted.
 * @internal Exported for its tests.
 */
export async function sceneAudio(): Promise<SceneAudio> {
  const audio = await startedWindowAudio();
  await audio.setMuted(true);
  if (!audio.state.muted) throw new Error('the window did not mute');
  const pages = new AudioPages();
  const follow = followMute(pages, audio);
  return { audio, pages, dispose: () => { follow.dispose(); pages.dispose(); } };
}

/**
 * The run is silent (the user's choice): the webview is muted behind the
 * window's audio, which still counts the window unmuted, so icons stay; and
 * IsDocumentPlayingAudio still says when it plays.
 */
async function muteWebviewOnly(): Promise<void> {
  const state = await invoke<AudioState>('set_window_muted', { muted: true });
  if (!state.muted) throw new Error('the window did not mute');
}

const shownIcon = (pages: AudioPages, source: Window) => pages.iconOf(source)?.style.display === 'block';

/** A muted window shows no icon for a refused page; unmuting it shows one (spec 4.4). */
async function unmuteShowsIcon(scene: SceneAudio, source: Window): Promise<{ ok: boolean; detail: string }> {
  const refused = await until(() => !!scene.pages.iconOf(source), 2000);
  const hiddenWhileMuted = !shownIcon(scene.pages, source);
  await scene.audio.setMuted(false);
  const shown = await until(() => shownIcon(scene.pages, source), 1000);
  return { ok: refused && hiddenWhileMuted && shown, detail: `refused ${refused}, icon while muted ${!hiddenWhileMuted}, icon once unmuted ${shown}` };
}

/** Until the window's document stops playing audio (a page of an earlier scene may only just have gone). */
async function silence(ms = 5000): Promise<boolean> {
  const end = performance.now() + ms;
  for (;;) {
    const state = await invoke<AudioState>('window_audio_state');
    if (!state.playingAudio) return true;
    if (performance.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1;
const rect = (r: Rect) => `${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}`;

/**
 * Spec 4.4: an unmuted play() with no interaction is refused, and the page's
 * icon appears at the right edge of the visible part of its area, at that
 * part's vertical midpoint; for a canvas page and for line feed content.
 */
export async function audioBlocked(): Promise<SceneResult> {
  // A trusted click on Termpaper itself first (DevTools input, as the user's
  // own click): its document then has the user's activation, which must
  // unlock no page (spec 4.4). Without it, a frame is refused sound with the
  // shipped policy or WebView2's default (frames play only under a permissive
  // policy, e.g. no-user-gesture-required).
  await new Input().click({ x: innerWidth - 40, y: innerHeight - 40 });
  const activated = await until(() => navigator.userActivation?.hasBeenActive === true, 1000);
  const details: string[] = [`Termpaper activated by a trusted click ${activated}`];
  let passed = activated;
  for (const kind of KINDS) {
    const scene = await sceneAudio();
    let page: SoundPage | null = null;
    try {
      page = await openSoundPage(kind, scene.pages);
      const unmute = await unmuteShowsIcon(scene, page.source);
      await muteWebviewOnly();
      const icon = scene.pages.iconOf(page.source);
      const shown = !!icon && icon.style.display === 'block';
      const r = icon?.getBoundingClientRect();
      const v = page.visible;
      const placed = shown && !!r && near(r.right, v.right - 2) && near((r.top + r.bottom) / 2, (v.top + v.bottom) / 2)
        && near(r.width, 24) && near(r.height, 24);
      const silent = !(await invoke<AudioState>('window_audio_state')).playingAudio;
      passed &&= unmute.ok && placed && silent;
      details.push(`${kind}: ${unmute.detail}; icon ${shown && r ? rect(r) : 'not shown'}, visible part ${rect(v)}; window playing ${!silent}`);
    } finally {
      page?.pane.dispose();
      scene.dispose();
      if (!(await muteAgain(scene, details))) passed = false;
    }
  }
  return { name: 'audioBlocked', passed, detail: details.join('; ') };
}

/**
 * Spec 4.4: a trusted click at the icon lands in the armed DIV inside the
 * page; the page plays, the window reports audio, the icon hides, and the
 * page's frame was not reloaded (a canvas page's frame was restyled, and its
 * frames keep coming; the click did not give it the keyboard).
 */
export async function audioUnlock(): Promise<SceneResult> {
  const started = performance.now();
  const states: AudioState[] = [];
  const unlisten = await listen<AudioState>('window-audio', (e) => states.push(e.payload));
  const details: string[] = [];
  let passed = true;
  try {
    for (const kind of KINDS) {
      const scene = await sceneAudio();
      const audio = scene.pages;
      let page: SoundPage | null = null;
      try {
        const quiet = await silence();
        page = await openSoundPage(kind, audio);
        const { frame, source } = page;
        let loads = 0;
        frame.addEventListener('load', () => loads++);
        const unmute = await unmuteShowsIcon(scene, source);
        await muteWebviewOnly();
        const icon = audio.iconOf(source);
        if (!unmute.ok || !icon) {
          passed = false;
          details.push(`${kind}: ${unmute.detail}; no icon to click`);
          continue;
        }
        const r = icon.getBoundingClientRect();
        const focused = document.activeElement;
        const heard = states.length;
        await new Input().click({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
        const ours = (await foreground()).ours;
        const isHidden = () => !audio.iconOf(source);
        const isPlaying = () => states.slice(heard).some((s) => s.playingAudio);
        // Both waited for together, so a failing run reports before the scene's timeout.
        await until(() => isHidden() && isPlaying(), 3000);
        const hidden = isHidden();
        const playing = isPlaying();
        const keyboard = document.activeElement === focused;
        let flowing = true;
        let rate = '';
        if (page.record) {
          // The page animates at the display's rate: several new frames, not one, show it was not throttled.
          const record = page.record;
          const before = record.frame;
          const since = performance.now();
          const got = await until(() => record.frame >= before + 3, 2000);
          flowing = got && record.page?.element === frame;
          rate = ` (${record.frame - before} in ${Math.round(performance.now() - since)} ms)`;
        }
        // A canvas page's click must leave the keyboard where it was; line feed content takes it when it loads (its own rule).
        const ok = unmute.ok && quiet && hidden && playing && loads === 0 && flowing && (page.record ? keyboard : true);
        passed &&= ok;
        details.push(`${kind}: ${unmute.detail}; silent before ${quiet}; Termpaper in the foreground ${ours}; icon hidden ${hidden}; window playing ${playing}; reloads ${loads}`
          + (page.record ? `; frames flowing ${flowing}${rate}; keyboard kept ${keyboard}` : ''));
      } finally {
        page?.pane.dispose();
        scene.dispose();
        if (!(await muteAgain(scene, details))) passed = false;
      }
    }
  } catch (err) {
    passed = false;
    details.push(String(err));
  } finally {
    unlisten();
  }
  details.push(`in ${Math.round(performance.now() - started)} ms`);
  return { name: 'audioUnlock', passed, detail: details.join('; ') };
}
