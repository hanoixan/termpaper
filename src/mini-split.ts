import { Terminal } from '@xterm/xterm';
import type { SerializeAddon } from '@xterm/addon-serialize';
import { applyViewportBackgrounds, getSettings } from './settings';
import { timed, traceTerminal } from './frame-trace';

/** TERMPAPER_NO_MINI_SPLIT=1 (window_platform): no mini split, whatever the setting, to tell its part in a stall. */
let off = false;

export function setMiniSplitOff(on: boolean): void {
  off = on;
}

/** Whether TERMPAPER_NO_MINI_SPLIT turned the mini split off. */
export function miniSplitOff(): boolean {
  return off;
}

/**
 * Whether a pane scrolled to `viewportY` (of `baseY`, the bottom) shows the
 * mini split. Only the normal buffer scrolls back, so the alternate screen of
 * full-screen programs never does.
 * @internal Exported for its tests.
 */
export function wantsMiniSplit(bufferType: 'normal' | 'alternate', viewportY: number, baseY: number, rows: number): boolean {
  return rows > 0 && bufferType === 'normal' && viewportY < baseY;
}

/**
 * First screen row to show so `shown` rows end at the cursor's row (where the
 * command line is), kept within a screen of `rows` rows.
 * @internal Exported for its tests.
 */
export function miniSplitTopRow(cursorY: number, shown: number, rows: number): number {
  return Math.max(0, Math.min(cursorY + 1 - shown, rows - shown));
}

/** What the mini split needs of its renderer (pane-renderer.ts's PaneRenderer). */
interface MiniSplitRenderer {
  setTransparentBackground(on: boolean): void;
  /** webgl, dom and the rest (PaneRenderer's mode), for the frame-timing log. */
  readonly mode: string;
}

interface MiniSplitHooks {
  /** Keys typed into the mini split, to send to the pane's shell. */
  input: (data: string) => void;
  /** A key in the mini split: return true when it was handled and must not reach the shell. */
  onKey: (event: KeyboardEvent) => boolean;
  /** The mini split took the keyboard focus. */
  onFocus: () => void;
  /**
   * Give the mini split's terminal, just opened, the renderer the pane's own has (the WebGL addon,
   * terminal.ts's attachRenderer), so its rows are drawn as the pane's: xterm's DOM renderer, its
   * default, spaces and shapes the text otherwise (it keeps the font's fractional advance, which the
   * WebGL renderer rounds down). Disposed with the terminal.
   */
  renderer?: (term: Terminal) => MiniSplitRenderer;
}

/**
 * While a pane is scrolled back, a strip over the bottom of it shows the
 * bottom of the terminal, live, so the command line stays in view and can be
 * typed into. It is a second terminal of the same size, seeded with the
 * pane's screen and then fed the same output, and drawn by the renderer the
 * pane's is, so the rows it takes over look as they did; it never resizes
 * the shell.
 */
export class MiniSplit {
  private term: Terminal | null = null;
  private box: HTMLElement | null = null;
  private inner: HTMLElement | null = null;
  private shownRows = 0;
  private renderer: MiniSplitRenderer | null = null;
  private disposables: { dispose(): void }[] = [];

  constructor(
    private main: Terminal,
    private host: HTMLElement,
    private serializer: SerializeAddon,
    private hooks: MiniSplitHooks,
  ) {
    this.disposables.push(
      main.onScroll(() => this.update()),
      main.onResize(() => { if (this.term) { this.close(); this.update(); } }),
    );
    const viewport = host.querySelector('.xterm-viewport');
    const onViewportScroll = () => requestAnimationFrame(() => this.update());
    viewport?.addEventListener('scroll', onViewportScroll);
    this.disposables.push({ dispose: () => viewport?.removeEventListener('scroll', onViewportScroll) });
  }

  get isOpen(): boolean {
    return this.term !== null;
  }

  /** The strip's renderer's mode while it is open, null without one (xterm's DOM renderer). */
  get rendererMode(): string | null {
    return this.renderer?.mode ?? null;
  }

  /** The strip's terminal while it is open (frame-trace.ts times its renders). */
  get terminal(): Terminal | null {
    return this.term;
  }

  /** Open or close it to match the pane's scroll position and the setting; an open one takes the pane's font and colours. */
  update(): void {
    timed('miniSplit', () => this.follow());
  }

  /** `update`'s work. */
  private follow(): void {
    if (this.term) {
      // xterm ignores an option set to the value it has.
      const own = this.term.options;
      const main = this.main.options;
      own.fontFamily = main.fontFamily;
      own.fontSize = main.fontSize;
      own.theme = main.theme;
    }
    const setting = off ? 0 : getSettings().miniSplitRows;
    const rows = setting <= 0 ? 0 : Math.min(Math.max(2, setting), this.main.rows - 1);
    const buf = this.main.buffer.active;
    const wanted = wantsMiniSplit(buf.type, buf.viewportY, buf.baseY, rows);
    if (this.term && (!wanted || rows !== this.shownRows)) this.close();
    if (wanted && !this.term) this.open(rows);
  }

  /** Output the pane's terminal was given. */
  write(data: Uint8Array): void {
    this.term?.write(data, () => this.place());
  }

  focus(): void {
    this.term?.focus();
  }

  /** The pane's text is drawn over the background image (or no longer is): the mini split's too. */
  setTransparentBackground(on: boolean): void {
    this.renderer?.setTransparentBackground(on);
  }

  hasFocus(): boolean {
    return !!this.term?.textarea && document.activeElement === this.term.textarea;
  }

  close(): void {
    if (this.term) timed('miniClose', () => this.shut());
  }

  /** `close`'s work. */
  private shut(): void {
    if (!this.term) return;
    const hadFocus = this.hasFocus();
    this.term.dispose();
    this.box?.remove();
    this.term = null;
    this.renderer = null;
    this.box = null;
    this.inner = null;
    if (hadFocus) this.main.focus();
  }

  dispose(): void {
    this.close();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  private open(rows: number): void {
    timed('miniOpen', () => this.make(rows));
  }

  /** `open`'s work. */
  private make(rows: number): void {
    const screen = this.host.querySelector<HTMLElement>('.xterm-screen');
    if (!screen) return;
    this.shownRows = rows;

    const box = document.createElement('div');
    box.className = 'mini-split';
    box.style.backgroundColor = getSettings().backgroundColor;
    const inner = document.createElement('div');
    inner.className = 'mini-split-inner';
    box.appendChild(inner);
    this.host.appendChild(box);
    // Wheeling over the strip scrolls the pane behind it.
    box.addEventListener('wheel', (e) => timed('miniWheel', () => {
      if (e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      this.main.scrollLines(Math.sign(e.deltaY) * 3);
    }), { passive: false });

    const term = new Terminal({
      fontFamily: this.main.options.fontFamily,
      fontSize: this.main.options.fontSize,
      theme: this.main.options.theme,
      allowTransparency: true,
      cols: this.main.cols,
      rows: this.main.rows,
      scrollback: 0,
    });
    term.open(inner);
    // The pane's background image, as the pane lays it (fixed to the window, so the strip shows the
    // same part of it), under text drawn as the pane's is.
    applyViewportBackgrounds(inner);
    this.renderer = this.hooks.renderer?.(term) ?? null;
    traceTerminal(term);
    term.attachCustomKeyEventHandler((e) => !this.hooks.onKey(e));
    term.onData((data) => this.hooks.input(data));
    term.textarea?.addEventListener('focus', () => this.hooks.onFocus());
    this.term = term;
    this.box = box;
    this.inner = inner;

    this.place();
    timed('miniFill', () => term.write(this.serializer.serialize({ scrollback: 0 }), () => this.place()));
  }

  /** Lay the strip over the pane's bottom rows and show the rows that end at the cursor. */
  private place(): void {
    timed('miniPlace', () => this.lay());
  }

  /** `place`'s work. */
  private lay(): void {
    const screen = this.host.querySelector<HTMLElement>('.xterm-screen');
    if (!this.term || !this.box || !this.inner || !screen) return;
    const cell = screen.clientHeight / this.main.rows;
    const hostRect = this.host.getBoundingClientRect();
    const rect = screen.getBoundingClientRect();
    const height = this.shownRows * cell;
    this.box.style.left = `${rect.left - hostRect.left}px`;
    this.box.style.width = `${rect.width}px`;
    this.box.style.top = `${rect.bottom - hostRect.top - height}px`;
    this.box.style.height = `${height}px`;
    const top = miniSplitTopRow(this.term.buffer.active.cursorY, this.shownRows, this.term.rows);
    this.inner.style.top = `${-top * cell}px`;
  }
}
