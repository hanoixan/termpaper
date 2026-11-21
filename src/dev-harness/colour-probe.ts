/**
 * The colour overrides as drawn (the dev harness's pane.colours): every kind of colour a program can
 * draw in, written into a pane as a program's output would arrive, then each one's pixel read back from
 * the pane's renderer and compared with the colour the overrides make of it.
 *
 * The samples are lines `tpc <name> <fg|bg> #rrggbb ` followed by the cell drawn in that colour (a full
 * block for a foreground, a space for a background): the colour is the program's (the theme's for the
 * sixteen ANSI colours), and the cell must show it through the window's colour overrides. A program can
 * print the same lines (harness/checks/assets/colour-redraw.mjs, which redraws them as Claude Code does);
 * the probe finds them wherever they are on the screen.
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

/**
 * The samples on the screen and the pixel at the centre of each one's cell, both taken in the task that
 * draws them (no preserveDrawingBuffer needed, and a program redrawing them cannot move them between
 * the two). Unread (null) without a WebGL canvas.
 */
function readCells(t: Terminal): Promise<{ cells: Found[]; got: (number | null)[] }> {
  const size = t.cellSize();
  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = rendererCanvas(t);
  } catch {
    // The DOM renderer: nothing to read.
  }
  const read = () => {
    const cells = findSamples(t);
    const got = cells.map((c) => {
      if (!canvas || !size) return null;
      const x = Math.floor((c.col + 0.5) * size.device.width);
      const y = Math.floor((c.row + 0.5) * size.device.height);
      const [r = 0, g = 0, b = 0] = readCanvasPixels(canvas, x, y, 1, 1);
      return (r << 16) | (g << 8) | b;
    });
    return { cells, got };
  };
  if (!canvas || !size) return Promise.resolve(read());
  // Drawn now, in this task, and read straight after: not at the next animation frame, which an
  // unfocused or covered window may not get (WebKit on the Mac gave none in 2 s, and a drawing read later
  // is blank). Terminal.onRender would not say so either: it skips a render that only redraws.
  const service = (t as unknown as { _core: { _renderService?: { _renderRows?: (start: number, end: number) => void } } })._core._renderService;
  if (typeof service?._renderRows === 'function') {
    service._renderRows(0, t.rows - 1);
    return Promise.resolve(read());
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      sub.dispose();
      resolve(read());
    }, 2000);
    const sub = t.onRender(() => {
      clearTimeout(timer);
      sub.dispose();
      resolve(read());
    });
    t.refresh(0, t.rows - 1);
  });
}

const near = (a: number, b: number) => [16, 8, 0].every((s) => Math.abs((a >> s & 0xff) - (b >> s & 0xff)) <= TOLERANCE);

/** One terminal's samples, drawn and as wanted, and its theme against the settings. */
async function probeTerminal(t: Terminal, settings: Settings) {
  const overrides = overridesOf(settings);
  const want = (raw: number) => overrideRgb(raw, overrides);
  const { cells, got } = await readCells(t);
  const samples = cells.map((c, i) => {
    const drawn = got[i] ?? null;
    return { name: `${c.name}.${c.kind}`, raw: hex(c.raw), want: hex(want(c.raw)), got: drawn === null ? null : hex(drawn), ok: drawn !== null && near(drawn, want(c.raw)) };
  });
  const theme = themeOf(t);
  const red = theme ? theme.colors.ansi[1]!.rgba >>> 8 : null;
  return {
    samples,
    off: samples.filter((s) => !s.ok).map((s) => `${s.name} ${s.got ?? 'unread'} not ${s.want}`),
    // The theme's red as drawn, against the settings' (stale when the update never reached the pane).
    themeRed: red === null ? null : hex(red),
    themeRedOk: red !== null && near(red, want(parseInt(ANSI_RED.slice(1), 16))),
  };
}

/**
 * pane.colours: with `write`, the sample lines written into the pane's terminal first; then every
 * sample on its screen (and its mini split's, when open) read back. `off` lists each one drawn otherwise
 * than the overrides make it.
 */
export async function colourProbe(leaf: ViewLeaf, settings: Settings, write: boolean) {
  const t = leaf.terminal;
  if (write) {
    await new Promise<void>((resolve) => t.write(`\r\n${sampleText()}`, resolve));
    t.scrollToBottom();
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
  return { saturation: settings.overrideSaturation, want: hex(want), stale: panes.filter((p) => !p.ok).map((p) => p.name), panes };
}
