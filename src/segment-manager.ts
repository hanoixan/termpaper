import { Terminal, IMarker, IDisposable } from '@xterm/xterm';
import { cellMetrics } from './cell-metrics';

export type RemovalReason = 'closed' | 'erased' | 'trimmed' | 'buffer';
type BufferType = 'normal' | 'alternate';

interface TrackedIframe {
  element: HTMLIFrameElement;
  wrapper: HTMLElement;
  marker: IMarker;
  buffer: BufferType;
  disposables: IDisposable[];
  rows: number;
  maximized: boolean;
  reposition: () => void;
  toggleButton: HTMLButtonElement;
  killButton: HTMLButtonElement;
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

  insertIframe(id: string, iframe: HTMLIFrameElement, rows: number): void {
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

  private placeIframe(id: string, iframe: HTMLIFrameElement, rows: number, lineOffset: number): void {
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
    iframe.addEventListener('focus', () => this.onIframeFocused?.(id));
    wrapper.appendChild(iframe);

    const toggleButton = document.createElement('button');
    toggleButton.className = 'termpaper-maximize-toggle';
    toggleButton.innerHTML = CHEVRON_UP;
    Object.assign(toggleButton.style, BUTTON_BASE_STYLE, { right: '24px' });
    toggleButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMaximize(id);
      this.iframes.get(id)?.element.contentWindow?.focus();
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
      }
    };

    this.iframes.set(id, {
      element: iframe,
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

  freezeIframe(id: string): void {
    const entry = this.iframes.get(id);
    if (!entry) return;

    entry.wrapper.style.filter = 'grayscale(100%)';
    entry.wrapper.style.pointerEvents = 'none';
    entry.wrapper.style.opacity = '0.6';

    let handled = false;
    const onResult = (event: MessageEvent) => {
      if (handled) return;
      if (
        event.data?.type !== 'termpaper' ||
        event.data?.name !== '_capture_result' ||
        event.source !== entry.element.contentWindow
      ) return;
      handled = true;
      window.removeEventListener('message', onResult);
      clearTimeout(fallback);
      this.replaceWithSnapshot(entry, event.data.data);
    };

    window.addEventListener('message', onResult);
    entry.element.contentWindow?.postMessage({ name: '_capture' }, '*');

    const fallback = setTimeout(() => {
      if (handled) return;
      handled = true;
      window.removeEventListener('message', onResult);
      this.replaceWithSnapshot(entry, null);
    }, 100);
  }

  private replaceWithSnapshot(entry: TrackedIframe, dataUrl: string | null): void {
    if (dataUrl) {
      const img = document.createElement('img');
      img.src = dataUrl;
      img.style.display = 'block';
      img.style.maxWidth = '100%';
      img.style.maxHeight = '100%';
      img.style.margin = '0 auto';
      entry.wrapper.style.background = '#000';
      entry.wrapper.replaceChild(img, entry.element);
    } else {
      entry.element.srcdoc = '';
    }
  }

  /** Remove content the user or the terminal took away, and say why. */
  private dropped(id: string, reason: RemovalReason): void {
    if (!this.iframes.has(id)) return;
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

  focusIframe(id: string): boolean {
    const entry = this.iframes.get(id);
    if (!entry) return false;
    entry.element.contentWindow?.focus();
    return true;
  }

  setFocusedIframe(id: string | null): void {
    for (const [entryId, entry] of this.iframes) {
      entry.wrapper.classList.toggle('termpaper-iframe-focused', entryId === id);
    }
  }

  findIframeIdByWindow(source: Window): string | null {
    for (const [id, entry] of this.iframes) if (entry.element.contentWindow === source) return id;
    return null;
  }

  dispose(): void {
    this.pending.clear();
    for (const id of [...this.iframes.keys()]) this.removeIframe(id, false);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }
}
