/**
 * The dev harness's look at the window's background webpage (background-page.ts), for the background-page
 * check (harness/checks/background-page.json): its frame and how it sits (`background.state`), what its
 * page told the window (harness/checks/assets/background_page.html posts its state to its top), the
 * requests the check's server printed in its pane, and points over the panes where the page must be what
 * is drawn (`background.points`, which dev_harness.rs reads in the window's snapshot: background.render),
 * and for the screen-space check, where the background sits on the desktop (`background.screen`).
 */
import type { ViewLeaf } from '../split-view';
import { BACKGROUND_FRAME_ID } from '../background-page';
import { terminalsRedrawnOverBackground } from '../settings';
import { bufferText, until } from '../harness/wait';
import { desktopInWindow, heardGeometry, onScreenSpaceFrame, screenGeometry, screenSpaceFollowState, screenSpaceOff, setScreenSpaceFollowing, type ScreenGeometry } from '../screen-space';
import { BACKGROUND_BOX_ID, windowBackground } from '../background-page';

/** What the check's page says of itself. */
interface PageReport {
  tag: string;
  fetch: 'pending' | 'ok' | 'blocked';
  pointer: number;
  keys: number;
  focus: number;
  navTried: boolean;
  visibility: string;
  /** prefers-color-scheme: dark, as the page sees it (Settings' Theme). */
  dark: boolean | null;
}

/** The colour the check's page paints all over. */
const PAGE_COLOUR = '#cc0033';

/** The latest report of each tag, as the page sent it. */
const reports = new Map<string, PageReport & { at: number }>();

/**
 * Two animation frames, so what was laid out is what is drawn; bounded, since a hidden page (a window
 * covered on the Mac) runs none.
 */
const twoFrames = () => new Promise<void>((done) => {
  const timer = setTimeout(done, 300);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    clearTimeout(timer);
    done();
  }));
});

const frame = (): HTMLIFrameElement | null => document.getElementById(BACKGROUND_FRAME_ID) as HTMLIFrameElement | null;

/** Whether `source` is the background frame's page, or a page in it (a network page in Termpaper's wrapper). */
function fromBackground(source: MessageEventSource | null): boolean {
  const own = frame()?.contentWindow;
  if (!own || !source) return false;
  if (source === own) return true;
  for (let i = 0; i < own.frames.length; i++) if (own.frames[i] === source) return true;
  return false;
}

/** Hears the check's page, from the start: its reports come whenever it loads. */
export function listenToBackground(): void {
  window.addEventListener('message', (e) => {
    const stats = e.data as (PageStats & { termpaperBackground?: unknown; id?: unknown }) | null;
    if (stats?.termpaperBackground === 'stats' && typeof stats.id === 'number' && fromBackground(e.source)) {
      statsAsked.get(stats.id)?.({ ...stats, at: Date.now() });
      statsAsked.delete(stats.id);
      return;
    }
    const data = (e.data as { termpaperBackgroundTest?: PageReport } | null)?.termpaperBackgroundTest;
    if (!data || typeof data.tag !== 'string' || !fromBackground(e.source)) return;
    reports.set(data.tag, { ...data, at: Date.now() });
  });
}

/** The leaves of the active tab. */
type Leaves = () => ViewLeaf[];

/** The request paths the check's server printed in pane `pane`'s buffer (Python's http.server logs each). */
function serverSaw(leaves: ViewLeaf[], pane: number | undefined): string[] {
  const leaf = pane === undefined ? undefined : leaves[pane];
  if (!leaf) return [];
  return [...bufferText(leaf.terminal).matchAll(/"GET (\S+) HTTP/g)].map((m) => m[1]!);
}

/** The trap's lines as what reached it: requests and packets, and connections that sent nothing. */
function trapSummary(lines: string[]) {
  const trapped = lines.filter((l) => !l.startsWith('TRAP tcp connection'));
  const requests = lines.filter((l) => l.startsWith('TRAP tcp request')).length;
  const connections = lines.filter((l) => l.startsWith('TRAP tcp connection')).length;
  return { trapped, bareConnections: Math.max(0, connections - requests) };
}

/** What the check's trap (assets/trap_server.py) heard, as it printed it in pane `pane`: its TRAP lines. */
function trapHeard(leaves: ViewLeaf[], pane: number | undefined): string[] {
  const leaf = pane === undefined ? undefined : leaves[pane];
  if (!leaf) return [];
  return bufferText(leaf.terminal).split('\n').filter((l) => l.startsWith('TRAP ')).map((l) => l.trim());
}

/** A CSS colour's alpha: 1 for an opaque one, 0 for transparent. */
function alphaOf(colour: string): number {
  if (colour === 'transparent') return 0;
  const m = /rgba?\(([^)]*)\)/.exec(colour);
  const parts = m?.[1]?.split(/[,\s/]+/).filter(Boolean) ?? [];
  return parts.length >= 4 ? Number(parts[3]) : 1;
}

/**
 * How pane `leaf` lets the background through: its colour's alpha (clear over the window's page), whether it
 * draws the window's image itself, its terminal viewport's alpha and its renderer's transparency; and whether
 * that is all as the window's background asks (`seeThrough`: with a page or an image behind the panes, every
 * one of them; with none, the pane opaque).
 */
function paneSeeThrough(leaf: ViewLeaf) {
  const page = document.documentElement.classList.contains('tp-background-page');
  const image = document.documentElement.classList.contains('tp-background-image');
  const viewport = leaf.container.querySelector<HTMLElement>('.xterm-viewport');
  const colour = alphaOf(getComputedStyle(leaf.container).backgroundColor);
  const drawsImage = getComputedStyle(leaf.container).backgroundImage.includes('url(');
  const viewportAlpha = viewport ? alphaOf(getComputedStyle(viewport).backgroundColor) : 1;
  const renderer = leaf.renderer.transparentBackground;
  const own = leaf.container.hasAttribute('data-own-background');
  const seeThrough = own || (page ? colour === 0 && viewportAlpha === 0 && renderer
    : image ? drawsImage && viewportAlpha === 0 && renderer
      : colour === 1);
  return { page, image, colour, drawsImage, viewport: viewportAlpha, renderer, seeThrough };
}

/**
 * Whether the window's page is drawn behind every pane: at points in each pane, the frame is among what is
 * there and below the pane, as the engine stacks them. (The frame and its box take no pointer and the frame
 * is inert, so elementsFromPoint passes them by: they are let take it for the reading, in one go, and put
 * back before anything is drawn.)
 */
function behindPanes(leaves: ViewLeaf[], f: HTMLIFrameElement | null): boolean | null {
  const box = f?.parentElement;
  if (!f || !box || !leaves.length) return null;
  const kept = { frame: f.style.pointerEvents, box: box.style.pointerEvents, inert: f.inert };
  f.inert = false;
  f.style.pointerEvents = 'auto';
  box.style.pointerEvents = 'auto';
  try {
    return leaves.every((leaf) => {
      const r = leaf.container.getBoundingClientRect();
      return [[0.5, 0.5], [0.85, 0.8], [0.1, 0.2]].every(([fx, fy]) => {
        const at = document.elementsFromPoint(r.left + r.width * fx!, r.top + r.height * fy!);
        const pane = at.findIndex((el) => leaf.container.contains(el) || el === leaf.container);
        const page = at.indexOf(f);
        return pane >= 0 && page > pane;
      });
    });
  } finally {
    f.style.pointerEvents = kept.frame;
    box.style.pointerEvents = kept.box;
    f.inert = kept.inert;
  }
}

const rounded = (r: DOMRect) => ({ left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) });

/**
 * The background frame and how it sits: whether there is one, its sandbox and input (inert, never
 * focusable, no pointer, under the panes), whether the panes let it through, whether it covers the panes'
 * area, whether anything at the panes' points is the frame (hit testing never reaches it), whether it has
 * the keyboard; with `tag`, the page's report of that tag once its fetch is done (waited for, up to
 * `timeoutMs`), and with `nav` once it has tried to leave for the server too (and a moment more); with `serverPane`, the server's requests, whether any of a page with network access off
 * reached it (`offReached`), and with `saw`, whether that path is among them (`sawIt`). `tryFocus` first
 * tries to give the frame the keyboard as a script would. `want`: the fields (`page.fetch` for the page's)
 * and the values they must have; `matches` says whether they all do, `mismatched` which do not.
 */
export async function backgroundState(leaves: Leaves, params: Record<string, unknown>) {
  const tag = typeof params.tag === 'string' ? params.tag : null;
  const ms = typeof params.timeoutMs === 'number' ? params.timeoutMs : 15_000;
  if (tag) {
    // Done: its fetch answered, and with `nav` its try to leave made.
    const nav = params.nav === true;
    const done = () => {
      const r = reports.get(tag);
      // And shown: the page's runtime has said it ran (its own report may come first).
      const shown = !frame() || document.documentElement.classList.contains('tp-background-page');
      return r && r.fetch !== 'pending' && (!nav || r.navTried) && shown ? r : null;
    };
    await until(done, `the background page's report for ${tag}`, ms);
    // Time for the navigation, refused or not, to have reached the server.
    if (nav) await new Promise((r) => setTimeout(r, 2000));
  }
  if (params.scrollBottom === true) {
    for (const leaf of leaves()) leaf.terminal.scrollToBottom();
    // The mini split closes with its pane at the bottom again.
    await until(() => !leaves().some((l) => l.miniSplit.isOpen) || null, 'the mini splits to close', 3000).catch(() => {});
  }
  const f = frame();
  if (params.tryFocus === true && f) {
    f.focus();
    f.contentWindow?.focus();
    await new Promise((r) => setTimeout(r, 300));
  }
  const area = document.getElementById('termpaper-root')?.getBoundingClientRect();
  const hits: boolean[] = [];
  for (const leaf of leaves()) {
    const r = leaf.container.getBoundingClientRect();
    for (const [fx, fy] of [[0.5, 0.5], [0.85, 0.8], [0.1, 0.2]] as const) {
      hits.push(document.elementsFromPoint(r.left + r.width * fx, r.top + r.height * fy).includes(f as Element));
    }
  }
  const saw = serverSaw(leaves(), typeof params.serverPane === 'number' ? params.serverPane : undefined);
  const style = f ? getComputedStyle(f) : null;
  // The box that clips the frame and stacks it under the window's content (since 2026-11-22 the z-index
  // is the box's, the frame inside it).
  const box = f?.parentElement ?? null;
  const boxStyle = box ? getComputedStyle(box) : null;
  const report = tag ? reports.get(tag) ?? null : null;
  const result: Record<string, unknown> = {
    frame: !!f,
    src: f?.src ?? null,
    sandbox: f?.getAttribute('sandbox') ?? null,
    inert: f?.inert ?? null,
    tabIndex: f?.tabIndex ?? null,
    pointerEvents: style?.pointerEvents ?? null,
    zIndex: style?.zIndex ?? null,
    boxZIndex: boxStyle?.zIndex ?? null,
    boxPosition: boxStyle?.position ?? null,
    behindPanes: behindPanes(leaves(), f),
    display: style?.display ?? null,
    covers: !!(f && area && JSON.stringify(rounded(f.getBoundingClientRect())) === JSON.stringify(rounded(area))),
    shown: document.documentElement.classList.contains('tp-background-page'),
    // The window's page is shown (WebKit hides a covered window's, and draws nothing there).
    visible: document.visibilityState === 'visible',
    image: document.documentElement.classList.contains('tp-background-image'),
    hitsFrame: hits.some(Boolean),
    // Each pane's renderer (webgl, dom ...), for a drawing that does not show the page.
    renderers: leaves().map((l) => l.renderer.mode),
    // Each pane as see-through to the background as it should be (`seeThrough`): its own colour, its terminal's
    // viewport, and its renderer drawing over the background or not; and what is behind it, the window's page
    // or its image.
    panes: leaves().map(paneSeeThrough),
    seeThrough: leaves().every((l) => paneSeeThrough(l).seeThrough),
    // And drawn again since the background last changed (settings.ts backgroundLooksChanged): a frame drawn
    // before stays on WebKitGTK's screen as it was, opaque, whatever the page's own snapshot shows.
    redrawn: terminalsRedrawnOverBackground(),
    focused: !!f && document.activeElement === f,
    page: report && { ...report, ageMs: Date.now() - report.at },
    serverSaw: saw,
    offReached: saw.some((p) => /^\/(ping|nav)-\S*off$/.test(p)),
    // What the trap heard (vectors.html): requests and packets (`trapped`), and connections opened that sent
    // nothing (`bareConnections`: WebView2 opens one as a navigation starts, refused or not).
    ...trapSummary(trapHeard(leaves(), typeof params.serverPane === 'number' ? params.serverPane : undefined)),
    sawIt: typeof params.saw === 'string' ? saw.includes(params.saw) : null,
  };
  const want = params.want && typeof params.want === 'object' ? params.want as Record<string, unknown> : {};
  const mismatched = Object.entries(want).filter(([k, v]) => {
    const got = k.startsWith('page.') ? (report as Record<string, unknown> | null)?.[k.slice(5)] : result[k];
    return JSON.stringify(got) !== JSON.stringify(v);
  }).map(([k, v]) => `${k}: ${JSON.stringify(k.startsWith('page.') ? (report as Record<string, unknown> | null)?.[k.slice(5)] : result[k])}, not ${JSON.stringify(v)}`);
  return { matches: mismatched.length === 0, mismatched, ...result };
}

/**
 * Points over the panes where they draw nothing of their own (each pane's lower right, away from its text),
 * and with `miniSplit` one over pane 0's mini split (opened by scrolling the pane back: it needs history),
 * with the colour the page paints there and the page's size, for background.render. With `pane`, that pane
 * alone, over its own page (Pane Settings' Background: pane-backdrop.ts) rather than the window's.
 */
export async function backgroundPoints(all: Leaves, params: Record<string, unknown>) {
  const own = typeof params.pane === 'number' ? all()[params.pane] : undefined;
  if (typeof params.pane === 'number' && !own) throw new Error(`no pane ${params.pane}`);
  const leaves: Leaves = own ? () => [own] : all;
  if (own) {
    await until(() => own.container.classList.contains('tp-pane-page') || null, "the pane's own page to show", 10_000);
  } else {
    if (!frame()) throw new Error('no background page');
    await until(() => document.documentElement.classList.contains('tp-background-page') || null, 'the background page to show', 10_000);
  }
  // Every terminal drawn again first, then a moment: WebKitGTK's snapshot of the window (perfbox's) at times
  // still had a terminal's drawing from before the page showed, which the screen did not.
  for (const leaf of leaves()) {
    leaf.terminal.refresh(0, leaf.terminal.rows - 1);
    const strip = leaf.miniSplit.terminal;
    strip?.refresh(0, strip.rows - 1);
  }
  await twoFrames();
  await new Promise((r) => setTimeout(r, 250));
  const points: { what: string; x: number; y: number }[] = [];
  leaves().forEach((leaf, i) => {
    const r = leaf.container.getBoundingClientRect();
    points.push({ what: `pane ${i}`, x: r.left + r.width * 0.9, y: r.top + r.height * 0.85 });
  });
  let clipped: string | null = null;
  let strip: string | null = null;
  if (params.miniSplit === true) {
    const leaf = leaves()[0];
    if (!leaf) throw new Error('no pane');
    leaf.terminal.scrollLines(-Math.max(5, leaf.terminal.rows));
    const box = await until(() => leaf.container.querySelector<HTMLElement>('.mini-split'), 'the mini split to open', 5000);
    await twoFrames();
    const b = box.getBoundingClientRect();
    points.push({ what: 'mini split', x: b.left + b.width * 0.95, y: b.top + b.height / 2 });
    clipped = leaf.terminal.element?.classList.contains('tp-under-mini-split') ? getComputedStyle(leaf.terminal.element).clipPath : null;
    strip = leaf.miniSplit.rendererMode ?? 'dom';
  }
  await twoFrames();
  // What paints at each point, top first, as the page lays it out: a drawing that does not show the page is
  // either one of these (a colour of the page's own) or a terminal's canvas.
  const painters = points.map((p) => document.elementsFromPoint(p.x, p.y).map((el) => {
    const s = getComputedStyle(el);
    const name = `${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/)[0] ?? ''}`;
    return el instanceof HTMLCanvasElement ? `${name} canvas` : s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent' ? `${name} ${s.backgroundColor}` : null;
  }).filter(Boolean).slice(0, 6));
  return { painters, width: window.innerWidth, height: window.innerHeight, colour: PAGE_COLOUR, points, clipped, strip, renderers: leaves().map((l) => l.renderer.mode) };
}

/**
 * The last `background.screen` reading of each picture (the window's, or pane N's own image: `pane N`): where
 * it was, to say how far it moved.
 */
const lastScreens = new Map<string, { left: number; top: number; key: string }>();

/** The two px values of a pane layer's image part (its second, after the colour's: pane-backdrop.ts `styleLayer`). */
function imagePart(value: string): [number, number] | null {
  const part = value.split(',')[1]?.trim().split(/\s+/).map((v) => parseFloat(v));
  return part && part.length === 2 && part.every((v) => Number.isFinite(v)) ? [part[0]!, part[1]!] : null;
}

/**
 * The background in screen space (screen-space.ts), for the screen-space check: whether it is in screen
 * space or the window's (`mode`), why not where it cannot be had (`off`), the window's place on the
 * desktop in its CSS px (`window`), where the picture's top left is from the page's (`picture`: the
 * image's layer, else the webpage's frame), whether that is where the desktop's box says (`consistent`,
 * within a pixel, with the frame's clip to the panes), and how far the picture moved since the last
 * reading (`movedBy`, CSS px). These say the placement was applied as computed; whether it is where the
 * window really is, and whether two windows meet, dev_harness.rs checks against the system's own reading
 * of the window's place and against the windows' snapshots (`background.truth`, `background.match`),
 * from the unrounded `geometry`, `pictureExact`, `view` and `area` here. With `changed`, it first waits (up to `timeoutMs`) for a geometry other
 * than the last reading's: the window's move heard. With `pane` (an index in the tab), that pane's own image
 * (Pane Settings' Background: pane-backdrop.ts) instead of the window's background, waited for (up to
 * `timeoutMs`) until it is drawn; its `movedBy` is from that pane's last reading.
 */
export async function backgroundScreen(leaves: Leaves, params: Record<string, unknown>) {
  const ms = typeof params.timeoutMs === 'number' ? params.timeoutMs : 5000;
  // With `refresh`, every terminal drawn again first, for a snapshot: WebKitGTK's (perfbox's) had a
  // terminal's drawing from before its background changed, opaque, which its screen did not (seen).
  if (params.refresh === true) {
    for (const leaf of leaves()) {
      leaf.terminal.refresh(0, leaf.terminal.rows - 1);
      const strip = leaf.miniSplit.terminal;
      strip?.refresh(0, strip.rows - 1);
    }
    await twoFrames();
    await new Promise((r) => setTimeout(r, 250));
  }
  const keyOf = (g: ScreenGeometry | null) => (g ? JSON.stringify(g) : '');
  const paneIndex = typeof params.pane === 'number' ? params.pane : null;
  const which = paneIndex === null ? 'window' : `pane ${paneIndex}`;
  const lastScreen = lastScreens.get(which) ?? null;
  let paneLayer: HTMLElement | null = null;
  if (paneIndex !== null) {
    const leaf = leaves()[paneIndex];
    if (!leaf) throw new Error(`no pane ${paneIndex}`);
    paneLayer = leaf.container;
    const layer = paneLayer;
    await until(() => (imagePart(layer.style.backgroundPosition) ? true : null), "the pane's own image", ms);
  }
  if (params.changed === true && lastScreen) {
    const before = lastScreen.key;
    await until(() => (keyOf(screenGeometry()) !== before ? true : null), 'the window\'s new place', ms).catch(() => {});
  }
  // The layers and the frame follow the geometry as it is heard; a frame to be sure it has been drawn.
  await twoFrames();
  const g = screenGeometry();
  const f = frame();
  const root = getComputedStyle(document.documentElement);
  const size = root.getPropertyValue('--tp-screen-bg-size').trim();
  const position = root.getPropertyValue('--tp-screen-bg-position').trim();
  const px = (s: string) => s.split(/\s+/).map((v) => parseFloat(v));
  const box = g ? desktopInWindow(g) : null;
  let picture: { left: number; top: number; width: number; height: number } | null = null;
  let consistent: boolean | null = null;
  const near = (a: number, b: number) => Math.abs(a - b) <= 1;
  if (paneLayer) {
    // The pane's own image, fixed to the window: its size and place are the layer's second (the first is
    // the colour over it).
    const at = imagePart(paneLayer.style.backgroundPosition);
    const wh = imagePart(paneLayer.style.backgroundSize);
    if (at && wh) {
      picture = { left: at[0], top: at[1], width: wh[0], height: wh[1] };
      // In screen space it covers the desktop's box, centred on it, as the window's image does.
      if (box) {
        consistent = picture.width + 1 >= box.width && picture.height + 1 >= box.height
          && near(picture.left + picture.width / 2, box.left + box.width / 2) && near(picture.top + picture.height / 2, box.top + box.height / 2);
      }
    }
  } else if (f && f.style.display !== 'none') {
    // As laid out and scaled (its box clips what shows, not its place).
    const r = f.getBoundingClientRect();
    picture = { left: r.left, top: r.top, width: r.width, height: r.height };
    if (box) {
      // And its box is the panes' area, clipping it.
      const area = document.getElementById('termpaper-root')?.getBoundingClientRect();
      const holder = document.getElementById(BACKGROUND_BOX_ID);
      const b = holder?.getBoundingClientRect();
      const clips = !!holder && ['clip', 'hidden'].includes(getComputedStyle(holder).overflow) && f.parentElement === holder;
      const over = !!(area && b) && near(b.left, area.left) && near(b.top, area.top) && near(b.width, area.width) && near(b.height, area.height);
      consistent = near(picture.left, box.left) && near(picture.top, box.top) && near(picture.width, box.width)
        && near(picture.height, box.height) && clips && over;
    }
  } else if (size && position) {
    const [w, h] = px(size);
    const [left, top] = px(position);
    picture = { left: left!, top: top!, width: w!, height: h! };
    // It covers the desktop's box, centred on it.
    if (box) {
      consistent = picture.width + 1 >= box.width && picture.height + 1 >= box.height
        && near(picture.left + picture.width / 2, box.left + box.width / 2) && near(picture.top + picture.height / 2, box.top + box.height / 2);
    }
  }
  const round = (v: number) => Math.round(v);
  const key = keyOf(g);
  const movedBy = picture && lastScreen ? { dx: round(picture.left - lastScreen.left), dy: round(picture.top - lastScreen.top) } : null;
  if (picture) lastScreens.set(which, { left: picture.left, top: picture.top, key });
  const layer = document.querySelector<HTMLElement>('.split-view-leaf');
  const area = document.getElementById('termpaper-root')?.getBoundingClientRect();
  return {
    // Unrounded, for the outside checks (dev_harness.rs background.truth and background.match).
    geometry: g,
    pictureExact: picture,
    view: { width: window.innerWidth, height: window.innerHeight },
    area: area ? { left: area.left, top: area.top, width: area.width, height: area.height } : null,
    mode: g ? 'screen' : 'window',
    off: screenSpaceOff(),
    window: g ? { x: round(g.x / (g.unitsPerCss || 1)), y: round(g.y / (g.unitsPerCss || 1)) } : null,
    desktop: box && { left: round(box.left), top: round(box.top), width: round(box.width), height: round(box.height) },
    unitsPerCss: g?.unitsPerCss ?? null,
    pageUnitsPerCss: g?.pageUnitsPerCss ?? null,
    picture: picture && { left: round(picture.left), top: round(picture.top), width: round(picture.width), height: round(picture.height) },
    frame: !!f,
    // The frame drawn (not `display: none`, as while the window is minimised or hidden) and the document
    // as the engine has it: a frame there but not drawn has no picture.
    frameDrawn: !!f && f.style.display !== 'none',
    hiddenWhy: f ? (f.dataset.hiddenWhy ?? '') : null,
    visibility: document.visibilityState,
    layerSize: layer?.style.backgroundSize ?? null,
    consistent,
    movedBy,
  };
}


/** One frame the page drew while traced: when (ms since 1970), and the place its picture followed. */
interface TracedFrame {
  t: number;
  x: number;
  y: number;
  unitsPerCss: number;
  heardAt: number;
  /** The place last heard's x, against which the place the frame drew led. */
  heardX: number;
}

let tracing: { frames: TracedFrame[]; ticks: number[]; raf: number; stop: () => void } | null = null;

const median = (v: number[]) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)]! * 10) / 10;
};

/**
 * How far the screen space picture trails a moving window (dev_harness.rs `background.drag`): `start`
 * records each frame the picture is placed in (when, and the place it was placed for), with the shared
 * place read in each frame or not (`follow`); `stop` reads them against the window's real places (`timeline`:
 * when it was put where, in the desktop's units, from the Rust side). Each frame shows about a frame
 * after it is drawn, so it is held against where the window was then: `lagPx`, the picture's distance
 * behind the window in CSS px (median, of the frames while it moved; negative: ahead), and `latencyMs`,
 * how long after the window was seen at a place the page drew with it.
 */
export function backgroundTrace(params: Record<string, unknown>) {
  if (params.action === 'start') {
    if (tracing) {
      cancelAnimationFrame(tracing.raf);
      tracing.stop();
    }
    setScreenSpaceFollowing(params.follow !== false);
    const frames: TracedFrame[] = [];
    const ticks: number[] = [];
    // Each frame the picture is placed in, as it is placed (screen-space.ts `frame`, after the place is
    // read in it); and every frame the page draws, for the frame interval.
    const stop = onScreenSpaceFrame(() => {
      const g = screenGeometry();
      const heard = heardGeometry();
      if (g && heard) {
        // One clock with the Rust side's timeline: the system's wall clock.
        frames.push({ t: Date.now(), x: g.x, y: g.y, unitsPerCss: g.unitsPerCss || 1, heardAt: heard.at ?? 0, heardX: heard.x });
      }
    });
    const tick = () => {
      ticks.push(Date.now());
      if (tracing) tracing.raf = requestAnimationFrame(tick);
    };
    tracing = { frames, ticks, raf: requestAnimationFrame(tick), stop };
    return { tracing: true, follow: params.follow !== false };
  }
  const frames = tracing?.frames ?? [];
  const ticks = tracing?.ticks ?? [];
  if (tracing) {
    cancelAnimationFrame(tracing.raf);
    tracing.stop();
  }
  tracing = null;
  setScreenSpaceFollowing(true);
  const timeline = (Array.isArray(params.timeline) ? params.timeline : []) as { t: number; x: number; y: number }[];
  if (!timeline.length || frames.length < 2) return { frames: frames.length, moving: 0, lagPx: null, latencyMs: null };
  const intervals = ticks.slice(1).map((t, i) => t - ticks[i]!).filter((d) => d > 0 && d < 100);
  const frameMs = median(intervals) ?? 16.7;
  const at = (t: number) => {
    let place = null as { x: number; y: number } | null;
    for (const step of timeline) if (step.t <= t) place = step;
    return place;
  };
  const start = timeline[0]!.t;
  const end = timeline[timeline.length - 1]!.t;
  const lags: number[] = [];
  const latencies: number[] = [];
  const leads: number[] = [];
  for (const f of frames) {
    if (f.t < start || f.t > end) continue;
    // Shown a frame after it is drawn: against where the window is then.
    const real = at(f.t + frameMs);
    if (!real) continue;
    const dx = (real.x - f.x) / f.unitsPerCss;
    const dy = (real.y - f.y) / f.unitsPerCss;
    // Along the move's direction (signed: negative is ahead of the window).
    const dir = Math.sign((timeline[timeline.length - 1]!.x - timeline[0]!.x) || 1);
    lags.push(dir * dx + 0 * dy);
    if (f.heardAt) latencies.push(f.t - f.heardAt);
    leads.push(dir * (f.x - f.heardX) / f.unitsPerCss);
  }
  // `readLeadPx`: how far the place the frame drew (the shared place read in it, screen-space.ts
  // `sharedPlace`) was past the place last heard (median; 0 where nothing is shared, or with `follow` off).
  return { frames: frames.length, frameMs, moving: lags.length, lagPx: median(lags), latencyMs: median(latencies), readLeadPx: median(leads), readLeadMaxPx: leads.length ? Math.max(...leads) : null, ...screenSpaceFollowState() };
}

/** What the page's runtime says of it (background_page.rs `runtime`): its frames, contexts, sound frames heard. */
interface PageStats {
  frames: number;
  contexts: string[];
  heard: number;
  held: boolean;
  info: Record<string, unknown> | null;
  at: number;
}

const statsAsked = new Map<number, (s: PageStats) => void>();
let statsCount = 0;

/** The page's stats, asked of its runtime; null when it does not answer within a second and a half. */
function askStats(): Promise<PageStats | null> {
  const win = frame()?.contentWindow;
  if (!win) return Promise.resolve(null);
  const id = ++statsCount;
  return new Promise((done) => {
    const timer = setTimeout(() => {
      statsAsked.delete(id);
      done(null);
    }, 1500);
    statsAsked.set(id, (s) => {
      clearTimeout(timer);
      done(s);
    });
    win.postMessage({ termpaperBackground: 'stats', id }, '*');
  });
}

/**
 * A resize drag, as the page sees one: its frame narrowed 6 CSS px at a time, 20 times 40 ms apart, and
 * left 120 px narrower; the page's target remade how often during the drag (`remadeDuringDrag`) and in
 * the second after it ended (`remadeAfterDrag`). Then the frame is let be (its own size again).
 */
async function dragFrame(): Promise<Record<string, unknown>> {
  const f = frame();
  const remakes = async () => Number((await askStats())?.info?.remakes ?? NaN);
  if (!f) return { remadeDuringDrag: null, remadeAfterDrag: null };
  const was = f.style.width;
  const start = f.offsetWidth;
  const before = await remakes();
  let during = 0;
  for (let i = 1; i <= 20; i++) {
    f.style.width = `${start - i * 6}px`;
    await new Promise((r) => setTimeout(r, 40));
    if (i === 10) during = (await remakes()) - before;
  }
  during = Math.max(during, (await remakes()) - before);
  await new Promise((r) => setTimeout(r, 1000));
  const after = (await remakes()) - before - during;
  f.style.width = was;
  await new Promise((r) => setTimeout(r, 600));
  return { remadeDuringDrag: during, remadeAfterDrag: after };
}

/** `value`'s field at a dotted path (`info.extra.sun.alt`). */
const field = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), value);

/**
 * The GPU backgrounds' check (harness/checks/gpu-backgrounds.json): the page's frames over `sampleMs`
 * (2000) as its runtime counted them, against the cap its kit says (`fps`, `underCap`, `holdsCap`), the contexts its
 * canvases made (`webgl2`), the frames its kit drew (`drawn`, `moving`), the sound frames it was handed
 * (`heard`), and what its `termpaperInfo` says (`info`); with `changes`, fields read at the sample's start and
 * end, and whether any of them moved (`changedAny`); with `remember`, the answer kept under a name, and with
 * `sameAs` (`{ name, fields, near }`), fields against a kept answer's (`sameAsKept`, `sameAsWorst`). With `page`, first waits (up to `timeoutMs`) for
 * that page to answer, shown. With `hidden`, the window is first taken for minimised or shown again, as
 * main.ts does at a resize (background-page.ts `setMinimized`). `want`: the fields (dotted paths) and the
 * values they must have, as background.state's.
 */
/** Answers kept by name (`remember`), for a later one to be compared with (`sameAs`). */
const remembered = new Map<string, Record<string, unknown>>();

/**
 * The page's stats over a sample (`statsOnce`); with `until: true`, sampled again and again until they
 * match `want` or `timeoutMs` has passed (for what the page takes a while to have, a plant's planned life),
 * the last sample returned either way.
 */
export async function backgroundStats(params: Record<string, unknown>) {
  if (params.until !== true) return statsOnce(params);
  const ms = typeof params.timeoutMs === 'number' ? params.timeoutMs : 20_000;
  // (the last try ended in time to answer within timeoutMs: a try's waits for the page, up to 1.5 s a
  // question, and its sample, kept back from it)
  const sample = typeof params.sampleMs === 'number' ? params.sampleMs : 2000;
  const end = performance.now() + Math.max(ms / 2, ms - sample - 5000);
  for (;;) {
    const left = Math.max(1000, end - performance.now());
    // (a page busy for a moment, past its first answer, asked again while there is time)
    const got = await statsOnce({ ...params, timeoutMs: left }).catch((e: unknown) => {
      if (performance.now() >= end) throw e;
      return null;
    });
    if (got && (got.matches || performance.now() >= end)) return got;
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function statsOnce(params: Record<string, unknown>) {
  const ms = typeof params.timeoutMs === 'number' ? params.timeoutMs : 20_000;
  const sample = typeof params.sampleMs === 'number' ? params.sampleMs : 2000;
  const page = typeof params.page === 'string' ? params.page : null;
  if (typeof params.hidden === 'boolean') windowBackground()?.setMinimized(params.hidden);
  const shown = () => document.documentElement.classList.contains('tp-background-page');
  const first = await until(async () => {
    const s = await askStats();
    return s && (!page || s.info?.page === page) && (params.hidden === true || shown()) ? s : null;
  }, `the background page${page ? ` ${page}` : ''} to answer`, ms, 250);
  const dragged = params.drag === true ? await dragFrame() : null;
  await new Promise((r) => setTimeout(r, sample));
  const second = await askStats();
  if (!second) throw new Error('the background page stopped answering');
  const seconds = Math.max(0.001, (second.at - first.at) / 1000);
  const frames = second.frames - first.frames;
  const drawn = Number(second.info?.drawn ?? 0) - Number(first.info?.drawn ?? 0);
  const fps = Math.round((frames / seconds) * 10) / 10;
  const cap = Number(second.info?.fps ?? 0);
  const heard = second.heard - first.heard;
  const result: Record<string, unknown> = {
    page: second.info?.page ?? null,
    contexts: second.contexts,
    webgl2: second.contexts.includes('webgl2'),
    fps,
    cap,
    underCap: cap > 0 && fps <= cap + Math.max(1, cap * 0.1),
    // Holding its cap: drawing at least 80% of the frames it may.
    holdsCap: cap > 0 && fps >= cap * 0.8,
    frames,
    drawn,
    moving: drawn > 0,
    heard,
    heardSome: heard > 0,
    held: second.held,
    info: second.info,
  };
  // The render target against the frame's own size (the page's CSS px) by the device's pixels and the
  // quality (1: one to one): the whole scene's, which the canvas holds all of outside screen space.
  const f = frame();
  const css = f ? { width: f.offsetWidth, height: f.offsetHeight } : null;
  const info = second.info ?? {};
  const fullSize = Array.isArray(info.full) ? info.full as number[] : null;
  const ratio = (window.devicePixelRatio || 1) * Math.max(0.05, Number(info.quality ?? 0));
  const fixedGrid = Math.abs(Number(info.ratio ?? 0) - ratio) > 0.01 && Number(info.ratio ?? 0) > 0;
  result.frameCss = css;
  result.dpr = window.devicePixelRatio || 1;
  const [fw, fh] = fullSize ?? [];
  result.targetMatches = css && fw !== undefined && fh !== undefined && !fixedGrid
    ? Math.abs(fw - Math.round(css.width * ratio)) <= 1 && Math.abs(fh - Math.round(css.height * ratio)) <= 1
      && (info.part ? true : info.width === fw && info.height === fh)
    : null;
  result.fixedGrid = fixedGrid;
  if (dragged) Object.assign(result, dragged);
  // `remember`: the answer kept under a name; `sameAs`: fields of this answer against those of a kept one
  // (`{ name, fields, near }`: each a list of numbers within `near` of the kept one's, or equal).
  if (typeof params.remember === 'string') remembered.set(params.remember, result);
  if (params.sameAs && typeof params.sameAs === 'object') {
    const ask = params.sameAs as { name?: unknown; fields?: unknown; near?: unknown };
    const kept = typeof ask.name === 'string' ? remembered.get(ask.name) : undefined;
    const near = typeof ask.near === 'number' ? ask.near : 0;
    const fields = Array.isArray(ask.fields) ? ask.fields.filter((f): f is string => typeof f === 'string') : [];
    let worst = 0;
    const same = !!kept && fields.length > 0 && fields.every((f) => {
      const a = field(kept, f), b = field(result, f);
      if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length || !a.length) return false;
        return a.every((v, i) => { const d = Math.abs(Number(v) - Number(b[i])); worst = Math.max(worst, d); return Number.isFinite(d) && d <= near; });
      }
      return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
    });
    result.sameAsKept = same;
    result.sameAsWorst = Math.round(worst * 100) / 100;
  }
  // `changes`: fields (dotted paths) read at the sample's start and end, and whether any of them moved.
  if (Array.isArray(params.changes)) {
    const changes: Record<string, [unknown, unknown]> = {};
    for (const path of params.changes.filter((p): p is string => typeof p === 'string')) changes[path] = [field({ info: first.info }, path), field({ info: second.info }, path)];
    result.changes = changes;
    result.changedAny = Object.values(changes).some(([a, b]) => typeof a === 'number' && typeof b === 'number' && Math.abs(b - a) > 1e-6);
  }
  const want = params.want && typeof params.want === 'object' ? params.want as Record<string, unknown> : {};
  const mismatched = Object.entries(want).filter(([k, v]) => JSON.stringify(field(result, k)) !== JSON.stringify(v))
    .map(([k, v]) => `${k}: ${JSON.stringify(field(result, k))}, not ${JSON.stringify(v)}`);
  return { matches: mismatched.length === 0, mismatched, ...result };
}
