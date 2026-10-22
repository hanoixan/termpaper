import { Terminal, IMarker, IDisposable } from '@xterm/xterm';
import { cellMetrics } from './cell-metrics';
import type { Size } from './freeze/still';
import { expectFrameFocus, guardFrame } from './frame-focus';

export type RemovalReason = 'closed' | 'erased' | 'trimmed' | 'buffer';
type BufferType = 'normal' | 'alternate';

interface TrackedIframe {
  /** The live frame; null once the content is a still, or was placed as one. */
  element: HTMLIFrameElement | null;
  /** The still (an <img>) or empty box shown instead of the frame. */
  picture: HTMLElement | null;
  /** The wrapper's width when last shown, in CSS pixels: a still is made at it while hidden. */
  width: number;
  wrapper: HTMLElement;
  marker: IMarker;
  buffer: BufferType;
  disposables: IDisposable[];
  rows: number;
  maximized: boolean;
  reposition: () => void;
  toggleButton: HTMLButtonElement;
  killButton: HTMLButtonElement;
  /** Over a live frame while it does not have the keyboard: the page sees no pointer until a press here. */
  shield: HTMLElement | null;
}

const CHEVRON_UP = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#cdd6f4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>';
const CHEVRON_DOWN = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#cdd6f4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
const X_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#cdd6f4" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

const BUTTON_BASE_STYLE: Partial<CSSStyleDeclaration> = {
  position: 'absolute',
  top: '2px',
  width: '20px',
  height: '20px',
  zIndex: '1',
  background: 'rgba(30,30,46,0.7)',
  border: '1px solid rgba(205,214,244,0.2)',
  borderRadius: '4px',
  cursor: 'pointer',
  opacity: '0',
  transition: 'opacity 0.15s',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '0',
};

/** Overlays line feed content frames on the rows their programs reserved. */
export class SegmentManager {
  private iframes = new Map<string, TrackedIframe>();
  /** Inserted, waiting for their place in the stream. */
  private pending = new Set<string>();
  private root: HTMLElement;
  private activeContainer: HTMLElement;
  private terminal!: Terminal;
  private disposables: IDisposable[] = [];
  /** Content removed by the user or the terminal, not by removeIframe. */
  onRemoved?: (id: string, reason: RemovalReason) => void;
  onIframeFocused?: (id: string) => void;

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.style.display = 'flex';
    this.root.style.flexDirection = 'column';
    this.root.style.overflowY = 'hidden';

    this.activeContainer = document.createElement('div');
    this.activeContainer.className = 'term-segment active';
    this.activeContainer.style.flex = '1';
    this.activeContainer.style.minHeight = '0';
    this.root.appendChild(this.activeContainer);
  }

  init(terminal: Terminal): void {
    this.terminal = terminal;

    // CSI J (Erase in Display) clears content along with text. The erased
    // range is in buffer lines: the screen starts at baseY. Mode 3 clears the
    // screen too, for the inbox ConPTY (conhost), which panes fall back to if
    // the bundled one is missing: its only screen clear (cmd's cls) is ESC[3J
    // ESC[H and then EL on every row, and EL alone must not remove content,
    // since conhost repaints with EL on resize. The bundled ConPTY sends cls
    // as ESC[H ESC[2J ESC[3J and does not repaint on resize.
    this.disposables.push(this.terminal.parser.registerCsiHandler({ final: 'J' }, (params) => {
      const mode = (params[0] ?? 0) as number;
      const top = this.terminal.buffer.active.baseY;
      const cursorLine = top + this.terminal.buffer.active.cursorY;
      const bottom = top + this.terminal.rows - 1;
      if (mode === 0) this.removeIframesInRange(cursorLine, bottom);
      else if (mode === 1) this.removeIframesInRange(top, cursorLine);
      else if (mode === 2) this.removeIframesInRange(top, bottom);
      else if (mode === 3) this.removeIframesInRange(0, bottom);
      return false; // let xterm.js process it as usual
    }));

    this.disposables.push(this.terminal.buffer.onBufferChange((buffer) => this.bufferChanged(buffer.type)));

    const onMessage = (event: MessageEvent) => {
      const { type, name } = event.data ?? {};
      if (type !== 'termpaper' || name !== '_focus_release') return;
      // Only this pane's own content: every pane hears every frame's messages (review focus 3).
      if (!event.source || this.findIframeIdByWindow(event.source as Window) === null) return;
      this.terminal.focus();
    };
    window.addEventListener('message', onMessage);
    this.disposables.push({ dispose: () => window.removeEventListener('message', onMessage) });
  }

  getActiveContainer(): HTMLElement {
    return this.activeContainer;
  }

  insertIframe(id: string, iframe: HTMLElement, rows: number): void {
    // xterm parses writes later, in order. This callback runs at the message's
    // place in the stream: after the text before it, before the program's line
    // feeds. The cursor's line then is the anchor (RFC 8: c is sent at column 1),
    // and the marker follows it as lines scroll and are trimmed.
    this.pending.add(id);
    this.terminal.write('', () => {
      if (!this.pending.has(id)) return;
      // The inbox ConPTY (conhost, the fallback when the bundled one is
      // missing) can pass the OSC through before the CR LF that ends the
      // command line, so the cursor may still be on that line: the content
      // then starts on the next line. On the last row that line does not
      // exist yet, so wait for the line feed that makes it. The bundled
      // ConPTY keeps them in order, so c arrives in column 1.
      const active = this.terminal.buffer.active;
      if (active.cursorX === 0 || active.cursorY < this.terminal.rows - 1) {
        this.pending.delete(id);
        this.placeIframe(id, iframe, rows, active.cursorX === 0 ? 0 : 1);
        return;
      }
      const lineFeed = this.terminal.onLineFeed(() => {
        lineFeed.dispose();
        if (this.pending.delete(id)) this.placeIframe(id, iframe, rows, 0);
      });
    });
  }

  private placeIframe(id: string, iframe: HTMLElement, rows: number, lineOffset: number): void {
    const buffer = this.terminal.buffer.active.type as BufferType;
    const marker = this.terminal.registerMarker(lineOffset);
    if (!marker) return;
    const screen = this.root.querySelector('.xterm-screen');
    if (!screen) {
      marker.dispose();
      return;
    }
    const rowHeight = this.getRowHeight();

    const wrapper = document.createElement('div');
    wrapper.style.position = 'absolute';
    wrapper.style.left = '0';
    wrapper.style.width = '100%';
    wrapper.style.height = `${rows * rowHeight}px`;
    wrapper.style.zIndex = '10';
    wrapper.style.overflow = 'hidden';

    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = 'none';
    iframe.style.display = 'block';
    // A still carried from another window is placed as it is (restoreState).
    const frame = iframe instanceof HTMLIFrameElement ? iframe : null;
    // Heard only for focus the user gave it (a press, Alt+Up): a page focusing itself is turned back (RFC 11.3).
    if (frame) guardFrame(frame, () => this.terminal.focus());
    frame?.addEventListener('focus', () => this.onIframeFocused?.(id));
    wrapper.appendChild(iframe);
    const shield = frame ? this.makeShield(id, frame) : null;
    if (shield) wrapper.appendChild(shield);

    const toggleButton = document.createElement('button');
    toggleButton.className = 'termpaper-maximize-toggle';
    toggleButton.innerHTML = CHEVRON_UP;
    Object.assign(toggleButton.style, BUTTON_BASE_STYLE, { right: '24px' });
    toggleButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMaximize(id);
      this.giveKeyboard(id); // the user's click on the toggle
    });
    wrapper.appendChild(toggleButton);

    const killButton = document.createElement('button');
    killButton.className = 'termpaper-kill-toggle';
    killButton.innerHTML = X_ICON;
    Object.assign(killButton.style, BUTTON_BASE_STYLE, { right: '2px' });
    killButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dropped(id, 'closed');
    });
    wrapper.appendChild(killButton);

    wrapper.addEventListener('mouseenter', () => {
      toggleButton.style.opacity = '1';
      killButton.style.opacity = '1';
    });
    wrapper.addEventListener('mouseleave', () => {
      toggleButton.style.opacity = '0';
      killButton.style.opacity = '0';
    });

    screen.appendChild(wrapper);

    const reposition = () => {
      const entry = this.iframes.get(id);
      if (!entry) return;
      if (this.terminal.buffer.active.type !== entry.buffer) {
        wrapper.style.display = 'none';
        return;
      }
      // Read per call: the row height changes with the pane's font size.
      const rowHeight = this.getRowHeight();
      if (entry.maximized) {
        wrapper.style.display = 'block';
        wrapper.style.top = '0';
        wrapper.style.left = '0';
        wrapper.style.width = '100%';
        wrapper.style.height = `${this.terminal.rows * rowHeight}px`;
        wrapper.style.zIndex = '20';
        return;
      }
      wrapper.style.zIndex = '10';
      wrapper.style.height = `${rows * rowHeight}px`;
      const top = (marker.line - this.terminal.buffer.active.viewportY) * rowHeight;
      if (top + rows * rowHeight <= 0 || top >= this.terminal.rows * rowHeight) {
        wrapper.style.display = 'none';
      } else {
        wrapper.style.display = 'block';
        wrapper.style.top = `${top}px`;
        if (wrapper.offsetWidth > 0) entry.width = wrapper.offsetWidth;
      }
    };

    this.iframes.set(id, {
      element: frame,
      picture: frame ? null : iframe,
      width: (screen as HTMLElement).clientWidth,
      wrapper,
      marker,
      buffer,
      disposables: [
        this.terminal.onScroll(() => reposition()),
        this.terminal.onRender(() => reposition()),
        // The marker is disposed when its line leaves the scrollback.
        marker.onDispose(() => this.dropped(id, 'trimmed')),
      ],
      rows,
      maximized: false,
      reposition,
      toggleButton,
      killButton,
      shield,
    });
    reposition();
    this.terminal.scrollToBottom();
  }

  private toggleMaximize(id: string): void {
    const entry = this.iframes.get(id);
    if (!entry) return;
    entry.maximized = !entry.maximized;
    entry.toggleButton.innerHTML = entry.maximized ? CHEVRON_DOWN : CHEVRON_UP;
    entry.reposition();
  }

  focusTerminal(): void {
    this.terminal.focus();
  }

  /** Remove content the user or the terminal took away, and say why. */
  private dropped(id: string, reason: RemovalReason): void {
    const entry = this.iframes.get(id);
    if (!entry) return;
    this.releaseFocus(entry);
    this.removeIframe(id, false);
    this.onRemoved?.(id, reason);
  }

  private bufferChanged(type: BufferType): void {
    for (const [id, entry] of [...this.iframes]) {
      if (entry.buffer === 'alternate' && type === 'normal') this.dropped(id, 'buffer');
      else entry.reposition();
    }
  }

  private removeIframesInRange(startLine: number, endLine: number): void {
    for (const [id, entry] of [...this.iframes]) {
      if (entry.buffer === this.terminal.buffer.active.type && entry.marker.line >= startLine && entry.marker.line <= endLine) {
        this.dropped(id, 'erased');
      }
    }
  }

  removeIframe(id: string, eraseTerminalLines = true): void {
    if (this.pending.delete(id)) return;
    const entry = this.iframes.get(id);
    if (!entry) return;
    // Delete first, so the CSI J below and the marker's onDispose do not remove it again.
    this.iframes.delete(id);
    if (eraseTerminalLines) {
      const markerRow = entry.marker.line - this.terminal.buffer.active.baseY;
      if (markerRow >= 0 && markerRow < this.terminal.rows) {
        this.terminal.write(`\x1b[${markerRow + 1};1H\x1b[J`);
      }
    }
    for (const d of entry.disposables) d.dispose();
    entry.marker.dispose();
    entry.wrapper.remove();
  }

  getWindowSize(): { widthPx: number; heightPx: number } {
    const screen = this.root.querySelector('.xterm-screen');
    const widthPx = screen ? screen.clientWidth : 0;
    const viewport = this.root.querySelector('.xterm-viewport');
    // The viewport spans the .xterm element's padding box; report only the text area.
    const xterm = this.root.querySelector<HTMLElement>('.xterm');
    const padding = xterm ? (parseFloat(xterm.style.paddingTop) || 0) + (parseFloat(xterm.style.paddingBottom) || 0) : 0;
    const heightPx = viewport ? Math.max(0, viewport.clientHeight - padding) : 0;
    return { widthPx, heightPx };
  }

  getRowHeight(): number {
    return (this.terminal && cellMetrics(this.terminal)?.height) || 17;
  }

  getVisibleIframesSorted(): Array<{ id: string; element: HTMLIFrameElement; line: number }> {
    const result: Array<{ id: string; element: HTMLIFrameElement; line: number }> = [];
    const viewportY = this.terminal.buffer.active.viewportY;
    const rowHeight = this.getRowHeight();
    const viewportHeight = this.terminal.rows * rowHeight;
    for (const [id, entry] of this.iframes) {
      if (entry.buffer !== this.terminal.buffer.active.type) continue;
      if (!entry.element) continue;
      const top = (entry.marker.line - viewportY) * rowHeight;
      if (top + entry.rows * rowHeight > 0 && top < viewportHeight) {
        result.push({ id, element: entry.element, line: entry.marker.line });
      }
    }
    result.sort((a, b) => a.line - b.line);
    return result;
  }

  /** Whether content, live or a still, covers this absolute normal-buffer line; collapsing keeps it (spec 3.2). */
  covers(line: number): boolean {
    for (const entry of this.iframes.values()) {
      if (entry.buffer === 'normal' && line >= entry.marker.line && line < entry.marker.line + entry.rows) return true;
    }
    return false;
  }

  /**
   * The absolute lines content covers in the buffer shown, first and last (RFC 3.8: where a live page is);
   * null before it is placed, once it is gone, and while the other buffer is shown. Maximized, it covers the screen.
   */
  linesOf(id: string): [number, number] | null {
    const entry = this.iframes.get(id);
    if (!entry || entry.marker.isDisposed || entry.buffer !== this.terminal.buffer.active.type) return null;
    if (entry.maximized) {
      const top = this.terminal.buffer.active.viewportY;
      return [top, top + this.terminal.rows - 1];
    }
    return [entry.marker.line, entry.marker.line + entry.rows - 1];
  }

  /**
   * Rows from content's last row to the bottom of the buffer it is on (RFC 3.8), even while the other
   * buffer is shown; null before it is placed or once it is gone.
   */
  rowsBack(id: string): number | null {
    const entry = this.iframes.get(id);
    if (!entry || entry.marker.isDisposed) return null;
    const buffer = entry.buffer === 'normal' ? this.terminal.buffer.normal : this.terminal.buffer.alternate;
    return Math.max(0, buffer.length - (entry.marker.line + entry.rows));
  }

  /** Inserted, still waiting for its place in the stream. */
  isPending(id: string): boolean {
    return this.pending.has(id);
  }

  /**
   * The content's size in CSS pixels, kept while it is hidden; null before it
   * is placed. Content never shown (placed in a hidden tab) has no measured
   * width: the terminal's columns give it.
   */
  sizeOf(id: string): Size | null {
    const entry = this.iframes.get(id);
    if (!entry) return null;
    const width = entry.width || this.terminal.cols * (cellMetrics(this.terminal)?.width ?? 0);
    return { width, height: entry.rows * this.getRowHeight() };
  }

  /**
   * Ended l=f content becomes `picture` at its rows (spec 2.2); its frame is
   * removed from the document, which destroys it. False when the content is
   * gone, not placed yet, or already a still.
   */
  freezeTo(id: string, picture: HTMLElement): boolean {
    const entry = this.iframes.get(id);
    if (!entry || !entry.element) return false;
    Object.assign(picture.style, { width: '100%', height: '100%', display: 'block' });
    this.releaseFocus(entry);
    entry.wrapper.replaceChild(picture, entry.element);
    entry.shield?.remove(); // a still takes no input: presses on it select text as before
    entry.shield = null;
    entry.element = null;
    entry.picture = picture;
    return true;
  }

  /** A still's data: URL ('' for an empty box), or null while the content is live: to carry it to another window. */
  stillOf(id: string): string | null {
    const picture = this.iframes.get(id)?.picture;
    if (!picture) return null;
    return picture instanceof HTMLImageElement ? picture.src : '';
  }

  /**
   * Ended l=r content (spec 2.2): it goes now. At its place in the stream its
   * rows are erased, and `done` gets the normal-buffer lines it covered, to
   * mark for collapse; [] when it was never placed, was on the alternate
   * screen, or its lines have left the scrollback.
   */
  vacate(id: string, done: (lines: number[]) => void): void {
    if (this.pending.delete(id)) {
      done([]);
      return;
    }
    const entry = this.iframes.get(id);
    if (!entry) {
      done([]);
      return;
    }
    this.iframes.delete(id);
    this.releaseFocus(entry);
    for (const d of entry.disposables) d.dispose();
    entry.wrapper.remove();
    const { marker, rows, buffer } = entry;
    this.terminal.write('', () => {
      const lines = buffer === 'normal' && !marker.isDisposed && marker.line >= 0
        ? Array.from({ length: rows }, (_, i) => marker.line + i)
        : [];
      marker.dispose();
      if (lines.length) this.terminal.eraseLines(lines[0], rows);
      done(lines);
    });
  }

  /**
   * Content about to leave the document while it has the keyboard gives it
   * back to the terminal, as a canvas does when its page ends (RFC 9):
   * otherwise focus falls to the body and the shell hears nothing.
   */
  private releaseFocus(entry: TrackedIframe): void {
    const active = document.activeElement;
    if (active && entry.wrapper.contains(active)) this.terminal.focus();
  }

  focusIframe(id: string): boolean {
    return this.giveKeyboard(id);
  }

  /** Termpaper gives live content the keyboard (a press on it, Alt+Up, the maximize toggle): the only grant (RFC 11.3). */
  private giveKeyboard(id: string): boolean {
    const entry = this.iframes.get(id);
    const element = entry?.element;
    if (!entry || !element) return false;
    expectFrameFocus(element);
    if (entry.shield) entry.shield.style.display = 'none';
    element.focus();
    element.contentWindow?.focus();
    return true;
  }

  /**
   * A transparent cover over a live frame. While the frame does not have the
   * keyboard, the page sees no pointer at all (so it cannot time a focus of
   * its own to a resting pointer), the wheel scrolls the terminal under it,
   * and a press here, in the terminal's own document, is what gives the page
   * the keyboard and then the click itself (`_click`, appendix B.3).
   */
  private makeShield(id: string, frame: HTMLIFrameElement): HTMLElement {
    const shield = document.createElement('div');
    shield.dataset.termpaperShield = '';
    Object.assign(shield.style, { position: 'absolute', inset: '0', background: 'transparent', zIndex: '0' });
    const press = (e: MouseEvent) => {
      if (e.button !== 0) return; // a right click opens the pane's menu as before
      // Neither xterm (a selection) nor the pane sees it: it is the content's.
      e.stopPropagation();
      e.preventDefault();
      if (e.type !== 'pointerdown') return;
      const rect = frame.getBoundingClientRect();
      if (!this.giveKeyboard(id)) return;
      frame.contentWindow?.postMessage({ name: '_click', data: { x: e.clientX - rect.left, y: e.clientY - rect.top } }, '*');
    };
    shield.addEventListener('pointerdown', press);
    shield.addEventListener('mousedown', press);
    // A file dropped on the content still reaches its page (appendix B.3, drop), without the keyboard.
    shield.addEventListener('dragover', (e) => e.preventDefault());
    shield.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const files = e.dataTransfer?.files;
      if (files && files.length) frame.contentWindow?.postMessage({ name: '_drop', data: [...files] }, '*');
    });
    // The keyboard went elsewhere: cover the page again. Not when the window
    // only lost the focus (the frame is still the active element).
    frame.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== frame && this.iframes.get(id)?.element === frame) shield.style.display = '';
      }, 0);
    });
    return shield;
  }

  /**
   * While the page's sound icon is armed over it (spec 4.4), the icon's area,
   * in the frame's own pixels, lets a click through to the page, whose unlock
   * DIV is there; nothing else does. The click unlocks sound, never focus.
   */
  setShieldHole(id: string, hole: { left: number; top: number; width: number; height: number } | null): void {
    const shield = this.iframes.get(id)?.shield;
    if (!shield) return;
    if (!hole) {
      shield.style.clipPath = '';
      return;
    }
    const l = `${hole.left}px`, t = `${hole.top}px`, r = `${hole.left + hole.width}px`, b = `${hole.top + hole.height}px`;
    shield.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l} ${t}, ${r} ${t}, ${r} ${b}, ${l} ${b}, ${l} ${t})`;
  }

  setFocusedIframe(id: string | null): void {
    for (const [entryId, entry] of this.iframes) {
      entry.wrapper.classList.toggle('termpaper-iframe-focused', entryId === id);
    }
  }

  findIframeIdByWindow(source: Window): string | null {
    for (const [id, entry] of this.iframes) if (entry.element?.contentWindow === source) return id;
    return null;
  }

  dispose(): void {
    this.pending.clear();
    for (const id of [...this.iframes.keys()]) this.removeIframe(id, false);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }
}
