/**
 * The colour overrides as drawn (the dev harness's pane.colours): every kind of colour a program can
 * draw in, written into a pane as a program's output would arrive, then each one's pixel read back from
 * the pane's renderer and compared with the colour the overrides make of it.
 *
 * The samples are lines `tpc <name> <fg|bg> #rrggbb ` followed by the cell drawn in that colour (a full
 * block for a foreground, a space for a background): the colour is the program's (the theme's for the
 * sixteen ANSI colours), and the cell must show it through the window's colour overrides. A program can
 * print the same lines (harness/checks/assets/colour_redraw.py, which redraws them as Claude Code does);
 * the probe finds them wherever they are on the screen.
 *
 * Each pane is watched from its first probe on: when it last drew, and when its colours last changed.
 * One that has not drawn since its colours changed (a pane that did not repaint) fails, after a bounded
 * wait. Pixels are read only while a probe waits, from a drawing the page makes through its own frames.
 * Where the page gets no animation frames (WebKit on the Mac, its windows unfocused), nothing is drawn
 * by itself: there the probe draws once and says so (`forced`); anywhere else that fails.
 */
import type { Terminal } from '@xterm/xterm';
import type { ViewLeaf } from '../split-view';
import { applyColorOverrides, type Settings } from '../settings';
import { readCanvasPixels, rendererCanvas } from '../canvas/self-test/pixels';

/** The sixteen ANSI colours as Termpaper's theme has them (settings.ts ANSI_BASE): red and blue here. */
const ANSI_RED = '#cd0000';
const ANSI_BLUE = '#0000ee';

/** How far a channel may be from the colour wanted (the renderer's rounding). */
const TOLERANCE = 3;

/**
 * The sample lines, as a program writes them: each kind of colour as a foreground and a background. The
 * OSC ones set the palette (4), the default foreground (10) and background (11) first.
 */
function sampleText(): string {
  const line = (name: string, kind: 'fg' | 'bg', raw: string, set: string, cell: string) => `tpc ${name} ${kind} ${raw} ${set}${cell}\x1b[0m\r\n`;
  const block = '█';
  return [
    '\x1b]4;100;rgb:ff/40/c0\x07\x1b]4;101;rgb:30/c0/a0\x07\x1b]10;rgb:e0/b0/30\x07\x1b]11;rgb:20/30/40\x07\x1b]12;rgb:10/e0/e0\x07',
    line('ansi', 'fg', ANSI_RED, '\x1b[31m', block),
    line('ansi', 'bg', ANSI_BLUE, '\x1b[44m', ' '),
    line('p256', 'fg', '#ff8700', '\x1b[38;5;208m', block),
    line('p256', 'bg', '#005fff', '\x1b[48;5;27m', ' '),
    line('rgb', 'fg', '#c87828', '\x1b[38;2;200;120;40m', block),
    line('rgb', 'bg', '#28a05a', '\x1b[48;2;40;160;90m', ' '),
    line('osc4', 'fg', '#ff40c0', '\x1b[38;5;100m', block),
    line('osc4', 'bg', '#30c0a0', '\x1b[48;5;101m', ' '),
    line('osc10', 'fg', '#e0b030', '', block),
    line('osc11', 'bg', '#203040', '', ' '),
  ].join('');
}

const SAMPLE = /tpc (\w+) (fg|bg) #([0-9a-f]{6}) $/;

interface Found {
  name: string;
  kind: 'fg' | 'bg';
  raw: number;
  /** Viewport row and column of the coloured cell. */
  row: number;
  col: number;
}

/** The sample lines on the terminal's screen now. */
function findSamples(t: Terminal): Found[] {
  const buffer = t.buffer.active;
  const found: Found[] = [];
  for (let row = 0; row < t.rows; row++) {
    const line = buffer.getLine(buffer.viewportY + row);
    if (!line) continue;
    const text = line.translateToString(false);
    for (let col = 0; col < text.length; col++) {
      if (!text.startsWith('tpc ', col)) continue;
      const head = /^tpc \w+ (fg|bg) #[0-9a-f]{6} /.exec(text.slice(col));
      if (!head) continue;
      const m = SAMPLE.exec(head[0]);
      if (m) found.push({ name: m[1]!, kind: m[2] as 'fg' | 'bg', raw: parseInt(m[3]!, 16), row, col: col + head[0].length });
    }
  }
  return found;
}

/** `rgb` through the colour overrides (applyColorOverrides, which every build of the probe has). */
function overrideRgb(rgb: number, overrides: ReturnType<typeof overridesOf>): number {
  return parseInt(applyColorOverrides(hex(rgb), overrides).slice(1), 16);
}

const hex = (rgb: number) => `#${(rgb & 0xffffff).toString(16).padStart(6, '0')}`;

/** The colour overrides of `settings`, as overrideRgb takes them. */
function overridesOf(settings: Settings) {
  return { temperature: settings.overrideTemperature, saturation: settings.overrideSaturation, brightness: settings.overrideBrightnessLevel, contrast: settings.overrideContrast };
}

/** What a terminal's theme service has, which no API gives (vendored xterm; read only here). */
interface ThemeState {
  colors: { foreground: { rgba: number }; cursor: { rgba: number }; ansi: { rgba: number }[] };
  transformRgb?: (rgb: number) => number;
}

function themeOf(t: Terminal): ThemeState | undefined {
  return (t as unknown as { _core: { _themeService?: ThemeState } })._core._themeService;
}

/** What the renderer last drew of a terminal's samples: when, and each sample's cell and pixel. */
interface Drawn {
  at: number;
  cells: Found[];
  got: (number | null)[];
}

/** The render service's own render event (Terminal.onRender skips the renders that only redraw). */
function renderService(t: Terminal): { onRender(listener: () => void): { dispose(): void }; _renderRows?: (start: number, end: number) => void } | undefined {
  return (t as unknown as { _core: { _renderService?: ReturnType<typeof renderService> } })._core._renderService;
}

/** The samples on the screen and each one's pixel, read in the task that drew them (no preserveDrawingBuffer needed). */
function readNow(t: Terminal): Drawn {
  const size = t.cellSize();
  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = rendererCanvas(t);
  } catch {
    // The DOM renderer: nothing to read.
  }
  const cells = findSamples(t);
  const got = cells.map((c) => {
    if (!canvas || !size) return null;
    const x = Math.floor((c.col + 0.5) * size.device.width);
    const y = Math.floor((c.row + 0.5) * size.device.height);
    const [r = 0, g = 0, b = 0] = readCanvasPixels(canvas, x, y, 1, 1);
    return (r << 16) | (g << 8) | b;
  });
  return { at: performance.now(), cells, got };
}

/**
 * When each watched terminal last drew, and when its colours last changed (its theme service's event):
 * two times, set from the first probe of it on. A drawing older than the colours is a pane that did not
 * repaint. No pixel is read here: only a probe reads them, while it waits.
 */
interface Times { drawnAt: number; coloursAt: number }
const watched = new WeakMap<Terminal, Times>();

/** The theme service's colour change event (internal to the vendored xterm, as the render service's). */
function themeEvents(t: Terminal): { onChangeColors(listener: () => void): { dispose(): void } } | undefined {
  return (t as unknown as { _core: { _themeService?: { onChangeColors(listener: () => void): { dispose(): void } } } })._core._themeService;
}

/** Watch `t`'s renders and colour changes from now on (their times only). */
function watch(t: Terminal): Times {
  let times = watched.get(t);
  if (times) return times;
  const fresh: Times = { drawnAt: -1, coloursAt: performance.now() };
  times = fresh;
  watched.set(t, times);
  // Both emitters go with the terminal, and these listeners with them.
  renderService(t)?.onRender(() => { fresh.drawnAt = performance.now(); });
  themeEvents(t)?.onChangeColors(() => { fresh.coloursAt = performance.now(); });
  return times;
}

/**
 * The next drawing of `t`, read as it is drawn: the next render the page makes by itself (a program
 * drawing), or, after 300 ms, the one a refresh asks for, through the page's own frames. The listener
 * that reads it is there only while this waits. Null when no render comes within a second.
 */
function nextDrawing(t: Terminal): Promise<Drawn | null> {
  const service = renderService(t);
  if (!service) return Promise.resolve(null);
  return new Promise((resolve) => {
    const sub = service.onRender(() => {
      finish();
      resolve(readNow(t));
    });
    const ask = setTimeout(() => t.refresh(0, t.rows - 1), 300);
    const give = setTimeout(() => {
      finish();
      resolve(null);
    }, 1300);
    const finish = () => {
      sub.dispose();
      clearTimeout(ask);
      clearTimeout(give);
    };
  });
}

/** Whether this page gets animation frames: one within `ms`. */
function framesCome(ms = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** WebKit on the Mac gives an unfocused window no animation frames: the one place a probe may draw. */
const ON_MAC = /Mac/.test(navigator.userAgent);

const near = (a: number, b: number) => [16, 8, 0].every((s) => Math.abs((a >> s & 0xff) - (b >> s & 0xff)) <= TOLERANCE);

/** How long a pane has to repaint in the overrides' colours. */
const REPAINT_MS = 4000;

/**
 * One terminal's samples as its renderer draws them, against the overrides, and its theme. It must have
 * drawn since its colours last changed (a pane that did not repaint fails), within REPAINT_MS; its next
 * drawing is then read, until every sample is right or the time is up. Without animation frames (the Mac
 * only: anywhere else it fails) the probe draws once itself and says so (`forced`).
 */
async function probeTerminal(t: Terminal, settings: Settings) {
  const overrides = overridesOf(settings);
  const want = (raw: number) => overrideRgb(raw, overrides);
  const times = watch(t);
  const judge = (d: Drawn | null) => {
    const samples = (d?.cells ?? []).map((c, i) => {
      const drawn = d?.got[i] ?? null;
      return { name: `${c.name}.${c.kind}`, raw: hex(c.raw), want: hex(want(c.raw)), got: drawn === null ? null : hex(drawn), ok: drawn !== null && near(drawn, want(c.raw)) };
    });
    const off = samples.filter((s) => !s.ok).map((s) => `${s.name} ${s.got ?? 'unread'} not ${s.want}`);
    if (!d) off.push('nothing drawn');
    else if (samples.length === 0) off.push('no sample lines on the screen');
    return { samples, off };
  };
  const forced = !(await framesCome());
  let last: Drawn | null = null;
  let verdict = judge(null);
  let repainted = times.drawnAt >= times.coloursAt;
  if (forced) {
    // No frames: nothing repaints by itself here, so the probe draws once and reads that drawing.
    const service = renderService(t);
    if (typeof service?._renderRows === 'function') service._renderRows(0, t.rows - 1);
    last = readNow(t);
    verdict = judge(last);
    if (!ON_MAC) verdict.off.push('no animation frames: the probe drew the pane itself, which only the Mac may need');
  } else {
    const until = performance.now() + REPAINT_MS;
    for (;;) {
      repainted = times.drawnAt >= times.coloursAt;
      if (repainted) {
        last = await nextDrawing(t);
        verdict = judge(last);
        if (!verdict.off.length) break;
      }
      if (performance.now() >= until) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!repainted) verdict.off.push('not drawn since its colours last changed');
  }
  const theme = themeOf(t);
  const red = theme ? theme.colors.ansi[1]!.rgba >>> 8 : null;
  return {
    found: verdict.samples.length,
    forced,
    drawnMsAgo: last ? Math.round(performance.now() - last.at) : null,
    samples: verdict.samples,
    off: verdict.off,
    // The theme's red, against the settings' (stale when the update never reached the pane).
    themeRed: red === null ? null : hex(red),
    themeRedOk: red !== null && near(red, want(parseInt(ANSI_RED.slice(1), 16))),
  };
}

/**
 * pane.colours: with `write`, the sample lines written into the pane's terminal first; with `scrollBack`,
 * the pane scrolled back a screen so that its mini split shows them (written after a screen of lines);
 * then the samples on its screen (and its mini split's, when open) as last drawn. `found` counts them;
 * `off` lists each one drawn otherwise than the overrides make it, and says so when none was found or
 * nothing was drawn.
 */
export async function colourProbe(leaf: ViewLeaf, settings: Settings, write: boolean, scrollBack = false) {
  const t = leaf.terminal;
  watch(t);
  if (write) {
    const filler = scrollBack ? Array.from({ length: t.rows }, (_, i) => `filler ${i}\r\n`).join('') : '';
    await new Promise<void>((resolve) => t.write(`\r\n${filler}${sampleText()}`, resolve));
    t.scrollToBottom();
  }
  if (scrollBack) {
    t.scrollLines(-t.rows);
    leaf.miniSplit.update();
    const strip = leaf.miniSplit.terminal;
    if (strip) {
      watch(strip);
      // The strip's fill (the colours the program set, then the screen) parsed; it draws after.
      await new Promise<void>((resolve) => strip.write('', resolve));
    }
  }
  const pane = await probeTerminal(t, settings);
  const strip = leaf.miniSplit.terminal;
  return {
    renderer: leaf.renderer.mode,
    saturation: settings.overrideSaturation,
    ...pane,
    miniSplit: strip ? await probeTerminal(strip, settings) : null,
  };
}

/**
 * pane.colourState: every pane of every tab of the window, its theme's red against the settings (a pane
 * the update did not reach keeps the old one): the panes of hidden tabs, mini split strips included.
 * `count` is how many were looked at.
 */
export function colourState(leaves: { tab: number; pane: number; leaf: ViewLeaf }[], settings: Settings) {
  const want = overrideRgb(parseInt(ANSI_RED.slice(1), 16), overridesOf(settings));
  const panes = leaves.flatMap(({ tab, pane, leaf }) => {
    const terminals: [string, Terminal][] = [[`${tab}.${pane}`, leaf.terminal]];
    const strip = leaf.miniSplit.terminal;
    if (strip) terminals.push([`${tab}.${pane} strip`, strip]);
    return terminals.map(([name, t]) => {
      const theme = themeOf(t);
      const red = theme ? theme.colors.ansi[1]!.rgba >>> 8 : null;
      const rgb = theme?.transformRgb ? theme.transformRgb(0xc87828) : null;
      return {
        name,
        red: red === null ? null : hex(red),
        // A true colour through the pane's transform, where the vendored xterm has one.
        trueColour: rgb === null ? null : hex(rgb),
        ok: red !== null && near(red, want) && (rgb === null || near(rgb, overrideRgb(0xc87828, overridesOf(settings)))),
      };
    });
  });
  return { saturation: settings.overrideSaturation, want: hex(want), count: panes.length, stale: panes.filter((p) => !p.ok).map((p) => p.name), panes };
}
