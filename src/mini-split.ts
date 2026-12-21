import { Terminal } from '@xterm/xterm';
import type { SerializeAddon } from '@xterm/addon-serialize';
import { applyPaneBackgrounds, getSettings, paneColor, terminalColorTransform, updateSetting } from './settings';
import { holdDragCursor } from './drag-cursor';
import { log } from './log';
import { timed, traceTerminal } from './frame-trace';
import { copySelection } from './clipboard';
import { cellMetrics } from './cell-metrics';
import { isTerminalReply } from './terminal-replies';

/** The pane's terminal while its strip is open: over the background webpage, cut off where the strip begins. */
const UNDER_STRIP = 'tp-under-mini-split';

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
 * Whether a pane whose normal buffer is scrolled to `viewportY` (of `baseY`, the bottom) shows the
 * mini split. Only the normal buffer scrolls back. A full-screen program (the alternate screen) started
 * while it is scrolled back leaves it so: the strip stays, showing the bottom of the program's screen.
 * @internal Exported for its tests.
 */
export function wantsMiniSplit(viewportY: number, baseY: number, rows: number): boolean {
  return rows > 0 && viewportY < baseY;
}

/**
 * The mini split's rows for the setting (`miniSplitRows`, 0 off) in a pane of `rows` rows: at least 2, at
 * most the pane's rows less 2; 0 off.
 * @internal Exported for its tests.
 */
export function miniSplitRowsFor(setting: number, rows: number): number {
  if (setting <= 0) return 0;
  return Math.max(0, Math.min(Math.max(2, setting), rows - 2));
}

/**
 * The rows a drag of the strip's top edge to `y` makes, the strip ending at `bottom`, rows `cell` px high,
 * in a pane of `rows` rows: whole rows from its bottom, at most the pane's rows less 2. Released short of
 * 2 rows, the mini split is off (`releasedRows`).
 * @internal Exported for its tests.
 */
export function draggedRows(bottom: number, y: number, cell: number, rows: number): number {
  if (!(cell > 0)) return 0;
  return Math.max(0, Math.min(Math.round((bottom - y) / cell), rows - 2));
}

/**
 * The setting a drag released at `dragged` rows leaves: 0 (off) short of 2 rows.
 * @internal Exported for its tests.
 */
export function releasedRows(dragged: number): number {
  return dragged < 2 ? 0 : dragged;
}

/**
 * First screen row to show so `shown` rows end at the cursor's row (where the
 * command line is), kept within a screen of `rows` rows.
 * @internal Exported for its tests.
 */
export function miniSplitTopRow(cursorY: number, shown: number, rows: number): number {
  return Math.max(0, Math.min(cursorY + 1 - shown, rows - shown));
}

/**
 * The rows a wheel event over the strip scrolls the pane, as xterm's own wheel over the pane would: its
 * pixels (a line's or a page's by deltaMode) times `sensitivity`, over a row of `row` px, the part of a row
 * left over carried to the next event (`carry`, in pixels), so a trackpad's many small events add up.
 * Shift is a horizontal wheel: no rows.
 * @internal Exported for its tests.
 */
export function wheelRows(e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'shiftKey'>, row: number, rows: number, sensitivity: number, carry: number): { rows: number; carry: number } {
  if (e.deltaY === 0 || e.shiftKey || row <= 0) return { rows: 0, carry };
  const pixels = e.deltaMode === 1 ? row : e.deltaMode === 2 ? row * rows : 1;
  const total = carry + e.deltaY * pixels * sensitivity;
  if (!Number.isFinite(total)) return { rows: 0, carry: 0 };
  const whole = Math.trunc(total / row);
  return { rows: whole, carry: total - whole * row };
}

/** A key the mini split takes for the pane behind it: Shift+PageUp and Shift+PageDown page that view. */
export function miniSplitPageKey(e: Pick<KeyboardEvent, 'type' | 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>): -1 | 1 | null {
  if (e.type !== 'keydown' || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.key === 'PageUp') return -1;
  if (e.key === 'PageDown') return 1;
  return null;
}

/** What the mini split needs of its renderer (pane-renderer.ts's PaneRenderer). */
interface MiniSplitRenderer {
  setTransparentBackground(on: boolean): void;
  /** Its tab is hidden: give the context back; shown: take one again (PaneRenderer's). */
  release?(): void;
  restore?(): void;
  /** webgl, dom and the rest (PaneRenderer's mode), for the frame-timing log. */
  readonly mode: string;
}

/** The grip's reach above the strip's top: the line's 2 px and 4 more. Its height: that and 4 px below. */
const GRIP_ABOVE = 6;

interface MiniSplitHooks {
  /** Input for the pane's process; `key`: the key xterm typed it for, if a key did (RFC 7.4: offered to the key page). */
  input: (data: string, key?: KeyboardEvent | null) => void;
  /** A key in the mini split: return true when it was handled and must not reach the shell. */
  onKey: (event: KeyboardEvent) => boolean;
  /**
   * A key `onKey` left, for the pane's process, encoded as its program asked (keys/pane-keys.ts) and given to
   * `via`, the strip's own input (its onData hands it on, to `input`): true when it was (xterm then leaves it).
   */
  encodeKey?: (event: KeyboardEvent, via: (data: string, user: boolean) => void) => boolean;
  /** The strip lost the keyboard: keys pressed in it are let go (keys/pane-keys.ts releaseAll). */
  keysLeft?: () => void;
  /** The mini split took the keyboard focus. */
  onFocus: () => void;
  /** The text selected in the pane behind it (a rectangle's, else xterm's), for a copy made in the strip; null for none. */
  selection?: () => string | null;
  /**
   * Give the mini split's terminal, just opened, the renderer the pane's own has (the WebGL addon,
   * terminal.ts's attachRenderer), so its rows are drawn as the pane's: xterm's DOM renderer, its
   * default, spaces and shapes the text otherwise (it keeps the font's fractional advance, which the
   * WebGL renderer rounds down). Disposed with the terminal.
   */
  renderer?: (term: Terminal) => MiniSplitRenderer;
  /** The strip's links, opened as the pane's are (links.ts attachLinks), before it is opened. */
  links?: (term: Terminal) => void;
}

/**
 * While a pane is scrolled back, a strip over the bottom of it shows the
 * bottom of the terminal, live, so the command line stays in view and can be
 * typed into. It is a second terminal of the same size, seeded with the
 * pane's screen and then fed the same output, and drawn by the renderer the
 * pane's is, so the rows it takes over look as they did; it never resizes
 * the shell.
 *
 * While it is open the pane's keyboard is the strip's: the pane's focus moves
 * to it (and back when it closes), a focus given to the pane's own terminal
 * (a click there, a move from another pane) goes on to it, and the pane's
 * terminal does not scroll to the bottom for input (its paste included), so
 * typing never moves the scrolled view. A selection made in that view is
 * still copied from the strip. The strip closes only when the view is back at
 * the bottom.
 *
 * Its top edge drags it taller or shorter, a row at a time, up to the pane's
 * rows less 2; released shorter than 2 rows, it is off. The rows dragged to are
 * the Mini split rows setting (one for every pane, as Settings has it; logged).
 * Off, a scrolled-back pane still shows it, 1 row high, while the mouse is over
 * its last row, so it can be dragged open again.
 */
export class MiniSplit {
  private term: Terminal | null = null;
  private box: HTMLElement | null = null;
  /**
   * The strip's top edge, which drags it: over the line drawn above the strip and 4 px either side of it,
   * outside the strip (whose overflow is hidden) and over the pane's own layers, so a press on the line
   * is its own (hand check 7: the grip was inside the strip, below the line, which a press went through).
   */
  private grip: HTMLElement | null = null;
  private inner: HTMLElement | null = null;
  private shownRows = 0;
  private renderer: MiniSplitRenderer | null = null;
  /** The pane's rendering is held: a full-screen program runs from the strip. */
  private held = false;
  /** Over the held view: takes the mouse, which would act on the program's hidden screen. */
  private cover: HTMLElement | null = null;
  /** Opening it again after a resize closed it, whatever the pane's buffer. */
  private reopening = false;
  private disposables: { dispose(): void }[] = [];
  /** The pixels of the strip's wheel short of a row, not yet scrolled (pixel wheels). */
  private wheelCarry = 0;
  /** The rows of a drag of the strip's top edge under way, else null. */
  private dragRows: number | null = null;
  /** The mouse is over the pane's last row (where the strip shows, 1 row high, while it is off). */
  private hovering = false;
  /** Disposed with its pane: a frame asked for before then opens nothing. */
  private disposed = false;

  constructor(
    private main: Terminal,
    private host: HTMLElement,
    private serializer: SerializeAddon,
    private hooks: MiniSplitHooks,
  ) {
    this.disposables.push(
      main.onScroll(() => this.update()),
      // A full-screen program started or ended while the strip is open (the view above is held).
      main.buffer.onBufferChange(() => this.update()),
      main.onResize(() => {
        if (!this.term) return;
        this.close();
        this.reopening = true;
        this.update();
        this.reopening = false;
      }),
    );
    // The pane's terminal never has the keyboard while the strip is open.
    const onMainFocus = () => { if (this.term) this.term.focus(); };
    main.textarea?.addEventListener('focus', onMainFocus);
    this.disposables.push({ dispose: () => main.textarea?.removeEventListener('focus', onMainFocus) });
    // Off, the strip shows 1 row high while the mouse is over the pane's last row.
    const onHostMove = (e: MouseEvent) => this.hover(this.overLastRow(e.clientX, e.clientY));
    const onHostLeave = () => this.hover(false);
    host.addEventListener('mousemove', onHostMove, { passive: true });
    host.addEventListener('mouseleave', onHostLeave);
    this.disposables.push({ dispose: () => { host.removeEventListener('mousemove', onHostMove); host.removeEventListener('mouseleave', onHostLeave); } });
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

  /** Whether the pane's rendering is held for a full-screen program run from the strip. */
  get holding(): boolean {
    return this.held;
  }

  /** The pane's tab is hidden: the strip gives its WebGL context back. */
  release(): void {
    this.renderer?.release?.();
  }

  /** The pane's tab is shown again. */
  restore(): void {
    this.renderer?.restore?.();
  }

  /** Copies the strip's own selection (made in its rows), then clears it; whether there was one. */
  copySelection(): boolean {
    return !!this.term?.hasSelection() && copySelection(null, this.term);
  }

  /** Whether the mouse is over the pane's last row, as the strip has it (for the harness's check). */
  get hovered(): boolean {
    return this.hovering;
  }

  /** The strip's rows while it is open, else 0. */
  get rowsShown(): number {
    return this.term ? this.shownRows : 0;
  }

  /** Whether the point is over the pane's last row (its screen's). */
  private overLastRow(x: number, y: number): boolean {
    const screen = this.host.querySelector<HTMLElement>('.xterm-screen');
    if (!screen || this.main.rows <= 0) return false;
    const r = screen.getBoundingClientRect();
    const cell = r.height / this.main.rows;
    return x >= r.left && x < r.right && y >= r.bottom - cell && y < r.bottom;
  }

  /** The mouse came over the pane's last row or left it: with the strip off, it shows or goes. */
  private hover(over: boolean): void {
    if (over === this.hovering) return;
    this.hovering = over;
    if (this.dragRows === null && !off && getSettings().miniSplitRows <= 0) this.update();
  }

  /** The strip's terminal while it is open (frame-trace.ts times its renders). */
  get terminal(): Terminal | null {
    return this.term;
  }

  /** Open or close it to match the pane's scroll position and the setting; an open one takes the pane's font and colors. */
  update(): void {
    timed('miniSplit', () => this.follow());
  }

  /** `update`'s work. */
  private follow(): void {
    if (this.disposed) return;
    if (this.term) {
      // xterm ignores an option set to the value it has.
      const own = this.term.options;
      const main = this.main.options;
      own.fontFamily = main.fontFamily;
      own.fontSize = main.fontSize;
      own.theme = main.theme;
      this.term.setColorTransform(terminalColorTransform());
      // The pane's color as shown (Color override applied), or clear over the background webpage.
      if (this.box) this.box.style.backgroundColor = paneColor(this.box);
    }
    const setting = off ? 0 : getSettings().miniSplitRows;
    let rows = miniSplitRowsFor(setting, this.main.rows);
    // A drag under way has its own rows (1 at the least, so it stays to be dragged); off, the strip
    // shows 1 row high under the mouse.
    if (this.dragRows !== null) rows = Math.max(1, this.dragRows);
    else if (rows === 0 && this.hovering && !off) rows = 1;
    const normal = this.main.buffer.normal;
    const wanted = wantsMiniSplit(normal.viewportY, normal.baseY, rows);
    if (this.term && !wanted) this.close();
    // Taller or shorter: the same strip, laid again (it is a terminal of the pane's size).
    if (this.term && rows !== this.shownRows) {
      this.shownRows = rows;
      this.place();
    }
    // It opens from the normal buffer only (a program already on the alternate screen keeps the pane),
    // and stays open across a switch to the alternate screen, and across a resize there.
    const fromNormal = this.main.buffer.active.type === 'normal' || this.reopening;
    if (wanted && !this.term && fromNormal) this.open(rows);
    // While a full-screen program runs from the strip, the pane above keeps showing the scrolled-back
    // view (its last frame): the pane's terminal is on the program's screen, which the strip shows.
    this.setHeld(!!this.term && this.main.buffer.active.type === 'alternate');
  }

  /** Hold the pane's view or let it go, with the cover that keeps the mouse off the program's screen. */
  private setHeld(on: boolean): void {
    if (on === this.held) return;
    this.held = on;
    this.main.holdRendering(on);
    if (on) {
      const cover = document.createElement('div');
      cover.className = 'mini-split-held';
      const swallow = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
      };
      for (const type of ['mousedown', 'mouseup', 'mousemove', 'click', 'dblclick', 'auxclick', 'contextmenu'] as const) {
        cover.addEventListener(type, swallow);
      }
      cover.addEventListener('wheel', swallow, { passive: false });
      this.host.appendChild(cover);
      this.cover = cover;
      this.place();
    } else {
      this.cover?.remove();
      this.cover = null;
    }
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
    this.main.options.scrollOnUserInput = true;
    this.setHeld(false);
    // Keys held in the strip are let go through it while it can still send (a removed element may get no blur).
    this.hooks.keysLeft?.();
    this.term.dispose();
    this.main.element?.classList.remove(UNDER_STRIP);
    this.box?.remove();
    this.grip?.remove();
    this.grip = null;
    this.term = null;
    this.renderer = null;
    this.box = null;
    this.inner = null;
    if (hadFocus) this.main.focus();
  }

  dispose(): void {
    this.close();
    this.disposed = true;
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
    this.wheelCarry = 0;

    const box = document.createElement('div');
    box.className = 'mini-split';
    box.style.backgroundColor = paneColor(this.host);
    const inner = document.createElement('div');
    inner.className = 'mini-split-inner';
    box.appendChild(inner);
    // Its top edge, which drags it taller or shorter.
    const grip = document.createElement('div');
    grip.className = 'mini-split-grip';
    grip.addEventListener('mousedown', (e) => this.drag(e));
    this.host.appendChild(grip);
    this.grip = grip;
    this.host.appendChild(box);
    // Wheeling over the strip scrolls the pane behind it, as far as the same wheel over the pane would.
    box.addEventListener('wheel', (e) => timed('miniWheel', () => {
      if (e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      const row = cellMetrics(this.main)?.height;
      if (!row) return;
      const o = this.main.options;
      const sensitivity = (o.scrollSensitivity ?? 1) * (e.altKey && (o.fastScrollModifier ?? 'alt') === 'alt' ? o.fastScrollSensitivity ?? 5 : 1);
      const step = wheelRows(e, row, this.main.rows, sensitivity, this.wheelCarry);
      this.wheelCarry = step.carry;
      if (step.rows) this.main.scrollLines(step.rows);
    }), { passive: false });
    // A copy in the strip (the system's copy key, the engine's copy command) takes the scrolled view's
    // selection, before the strip's own terminal copies its own (none).
    box.addEventListener('copy', (e) => {
      const text = this.hooks.selection?.();
      if (!text || !e.clipboardData) return;
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);

    const term = new Terminal({
      fontFamily: this.main.options.fontFamily,
      fontSize: this.main.options.fontSize,
      theme: this.main.options.theme,
      allowTransparency: true,
      // As the pane's (terminal.ts): a right click selects nothing, and Option+drag selects on the Mac.
      rightClickSelectsWord: false,
      // The pane's cursor (Settings' Focused Cursor and Unfocused Cursor): the strip has the keyboard.
      cursorStyle: this.main.options.cursorStyle,
      cursorBlink: this.main.options.cursorBlink,
      cursorBlinkInterval: this.main.options.cursorBlinkInterval,
      cursorInactiveStyle: this.main.options.cursorInactiveStyle,
      macOptionClickForcesSelection: true,
      cols: this.main.cols,
      rows: this.main.rows,
      scrollback: 0,
    });
    term.setColorTransform(terminalColorTransform());
    this.hooks.links?.(term);
    term.open(inner);
    // The pane's background image, as the pane lays it (fixed to the window, so the strip shows the
    // same part of it), under text drawn as the pane's is: on the whole strip, which hides the pane's
    // text behind it.
    applyPaneBackgrounds(box);
    this.renderer = this.hooks.renderer?.(term) ?? null;
    traceTerminal(term);
    // Keys the pane encodes go in through term.input: the strip's own, as a key xterm types is.
    let encoding = false;
    const encoded = (d: string, user?: boolean) => { encoding = true; try { term.input(d, user); } finally { encoding = false; } };
    term.attachCustomKeyEventHandler((e) => !(this.hooks.onKey(e) || (this.hooks.encodeKey?.(e, encoded) ?? false)));
    // A wheel over the strip is the box's, which scrolls the pane: xterm leaves it alone on the normal
    // buffer, where a terminal without scrollback (this one) turns the wheel into arrow keys for the
    // shell. A full-screen program run from the strip gets it as xterm gives it (keys, or mouse reports),
    // and so does a program on the normal buffer that reads the mouse (its wheel reports).
    term.attachCustomWheelEventHandler(() => term.buffer.active.type === 'alternate' || term.modes.mouseTrackingMode !== 'none');
    // A key xterm types (its onKey comes just before its onData) goes with its event, as the pane's own do.
    let keyTyped: { key: string; event: KeyboardEvent } | null = null;
    term.onKey(({ key, domEvent }) => { keyTyped = { key, event: domEvent }; });
    term.onData((data) => {
      const typed = keyTyped;
      keyTyped = null;
      // The strip is given the pane's output too, so it answers the program's queries as the pane does
      // (a cursor position report, say): the program has the pane's answer, and a second would reach it as
      // typed text. Only what was typed in the strip goes on.
      if (!typed && !encoding && isTerminalReply(data)) return;
      this.hooks.input(data, typed && typed.key === data ? typed.event : null);
    });
    term.textarea?.addEventListener('focus', () => this.hooks.onFocus());
    term.textarea?.addEventListener('blur', () => this.hooks.keysLeft?.());
    this.term = term;
    this.box = box;
    this.inner = inner;

    // The keyboard comes with the pane's focus, and input no longer scrolls the pane's view.
    const hadFocus = !!this.main.textarea && document.activeElement === this.main.textarea;
    this.main.options.scrollOnUserInput = false;
    if (hadFocus) term.focus();
    this.place();
    // The colors the program set in the pane (OSC 4, 10, 11, 12) go first: the serializer writes none,
    // and the strip would draw the theme's. Set as the program set them, the overrides go on top.
    const fill = programColorSequence(this.main.programColors()) + this.serializer.serialize({ scrollback: 0 });
    timed('miniFill', () => term.write(fill, () => {
      this.place();
      // The pane's terminal told a program reading focus (ESC[?1004h) it lost it as the strip took the
      // keyboard; the strip's own report could not, its modes coming with this fill. It has it now.
      if (this.hasFocus() && term.modes.sendFocusMode) this.hooks.input('\x1b[I');
    }));
  }

  /**
   * A press on the strip's top edge: the strip follows the mouse a row at a time until the release, which
   * keeps its rows as the setting (off short of 2 rows). Esc puts it back as it was.
   */
  private drag(down: MouseEvent): void {
    if (down.button !== 0 || this.dragRows !== null) return;
    down.preventDefault();
    down.stopPropagation();
    const screen = this.host.querySelector<HTMLElement>('.xterm-screen');
    if (!screen) return;
    const releaseCursor = holdDragCursor('row-resize');
    const ends = new AbortController();
    const listen = { capture: true, signal: ends.signal };
    const at = (y: number) => {
      const r = screen.getBoundingClientRect();
      return draggedRows(r.bottom, y, r.height / this.main.rows, this.main.rows);
    };
    const end = (keep: boolean) => {
      const dragged = this.dragRows;
      ends.abort();
      releaseCursor();
      this.dragRows = null;
      if (keep && dragged !== null) {
        const rows = releasedRows(dragged);
        if (rows !== getSettings().miniSplitRows) {
          log.info('mini split', rows ? `${rows} rows, as dragged (Mini split rows, every pane)` : 'off, dragged shorter than 2 rows (Mini split rows)');
          updateSetting('miniSplitRows', rows);
        }
      }
      this.update();
    };
    this.dragRows = at(down.clientY);
    document.addEventListener('mousemove', (e) => {
      if ((e.buttons & 1) === 0) return end(true);
      e.preventDefault();
      const rows = at(e.clientY);
      if (rows === this.dragRows) return;
      this.dragRows = rows;
      this.update();
    }, listen);
    document.addEventListener('mouseup', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      end(true);
    }, listen);
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end(false);
    }, listen);
    window.addEventListener('blur', () => end(false), listen);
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
    // Over the background webpage the strip is clear: the pane's text under it is cut off at its top
    // (panes.css), so the strip shows the page as the rest of the pane does.
    const pane = this.main.element;
    if (pane) {
      pane.classList.add(UNDER_STRIP);
      pane.style.setProperty('--tp-mini-split-clip', `${Math.max(0, pane.getBoundingClientRect().bottom - (rect.bottom - height))}px`);
    }
    // The grip over the line (2 px above the strip), 4 px either side of it.
    if (this.grip) {
      this.grip.style.left = this.box.style.left;
      this.grip.style.width = this.box.style.width;
      this.grip.style.top = `${rect.bottom - hostRect.top - height - GRIP_ABOVE}px`;
    }
    // A full-screen program's screen: its bottom rows; else the rows that end at the command line.
    const own = this.term.buffer.active;
    const top = own.type === 'alternate' ? this.term.rows - this.shownRows : miniSplitTopRow(own.cursorY, this.shownRows, this.term.rows);
    this.inner.style.top = `${-top * cell}px`;
  }
}

/**
 * The OSC sequences that set `colors` (a terminal's programColors()): OSC 4 for a palette entry, 10, 11
 * and 12 for the default foreground, background and cursor.
 * @internal Exported for its tests.
 */
export function programColorSequence(colors: { slot: number | 'foreground' | 'background' | 'cursor'; rgb: number }[]): string {
  const hex = (rgb: number) => [16, 8, 0].map((s) => (rgb >> s & 0xff).toString(16).padStart(2, '0')).join('/');
  const osc = { foreground: '10', background: '11', cursor: '12' } as const;
  return colors.map(({ slot, rgb }) => `\x1b]${typeof slot === 'number' ? `4;${slot}` : osc[slot]};rgb:${hex(rgb)}\x1b\\`).join('');
}
