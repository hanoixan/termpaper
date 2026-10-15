import { Terminal, IMarker, IDisposable } from '@xterm/xterm';

interface TrackedIframe {
  element: HTMLIFrameElement;
  wrapper: HTMLElement;
  marker: IMarker;
  scrollDisposable: IDisposable;
  renderDisposable: IDisposable;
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

export class SegmentManager {
  private iframes = new Map<string, TrackedIframe>();
  private root: HTMLElement;
  private activeContainer: HTMLElement;
  private terminal!: Terminal;
  onKill?: (id: string) => void;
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

    // Detect CSI J (Erase in Display) so iframes are cleared along with text.
    // Without this, \033[2J erases the cell contents but markers/viewportY
    // stay unchanged, leaving iframes floating over blank space.
    this.terminal.parser.registerCsiHandler({ final: 'J' }, (params) => {
      const mode = (params[0] ?? 0) as number;
      const viewportY = this.terminal.buffer.active.viewportY;
      const cursorLine = viewportY + this.terminal.buffer.active.cursorY;
      if (mode === 0) {
        this.removeIframesInRange(cursorLine, viewportY + this.terminal.rows - 1);
      } else if (mode === 1) {
        this.removeIframesInRange(viewportY, cursorLine);
      } else if (mode === 2) {
        this.removeIframesInRange(viewportY, viewportY + this.terminal.rows - 1);
      } else if (mode === 3) {
        this.removeIframesInRange(0, viewportY - 1);
      }
      return false; // let xterm.js process normally
    });

    window.addEventListener('message', (event) => {
      const { type, name } = event.data ?? {};
      if (type === 'termpaper' && name === '_focus_release') {
        this.terminal.focus();
      }
    });
  }

  getActiveContainer(): HTMLElement {
    return this.activeContainer;
  }

  insertIframe(id: string, iframe: HTMLIFrameElement, rows: number): void {
    // Cache the cursor line at OSC-processing time.  All preceding data
    // in the current (and earlier) chunks has already been parsed by
    // xterm.js, so this reflects the correct insertion point.
    const buf = this.terminal.buffer.active;
    let targetLine = buf.viewportY + buf.cursorY;
    if (buf.cursorX > 0) {
      targetLine += 1; // don't overlay the partial line
    }

    // Defer placement until queued writes (including the client's
    // newlines that reserve screen space) have been flushed.
    this.terminal.write('', () => {
      this._placeIframe(id, iframe, rows, targetLine);
    });
  }

  private _placeIframe(id: string, iframe: HTMLIFrameElement, rows: number, targetLine: number): void {
    const currentLine = this.terminal.buffer.active.viewportY + this.terminal.buffer.active.cursorY;
    const marker = this.terminal.registerMarker(targetLine - currentLine);
    if (!marker) return;
    const rowHeight = this.getRowHeight();
    const screen = this.root.querySelector('.xterm-screen');
    if (!screen) return;

    // Create a wrapper div manually positioned over the blank lines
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

    // Toggle maximize/restore button
    const toggleButton = document.createElement('button');
    toggleButton.className = 'termpaper-maximize-toggle';
    toggleButton.innerHTML = CHEVRON_UP;
    Object.assign(toggleButton.style, BUTTON_BASE_STYLE, { right: '24px' });
    toggleButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMaximize(id);
      const entry = this.iframes.get(id);
      entry?.element.contentWindow?.focus();
    });
    wrapper.appendChild(toggleButton);

    // Kill process button (X)
    const killButton = document.createElement('button');
    killButton.className = 'termpaper-kill-toggle';
    killButton.innerHTML = X_ICON;
    Object.assign(killButton.style, BUTTON_BASE_STYLE, { right: '2px' });
    killButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onKill?.(id);
      this.removeIframe(id, false);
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
      // Read per call: the row height changes with the pane's font size.
      const rowHeight = this.getRowHeight();
      const entry = this.iframes.get(id);
      if (entry?.maximized) {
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

      const viewportY = this.terminal.buffer.active.viewportY;
      const top = (marker.line - viewportY) * rowHeight;
      const viewportHeight = this.terminal.rows * rowHeight;
      if (top + rows * rowHeight <= 0 || top >= viewportHeight) {
        wrapper.style.display = 'none';
      } else {
        wrapper.style.display = 'block';
        wrapper.style.top = `${top}px`;
      }
    };

    reposition();

    const scrollDisposable = this.terminal.onScroll(() => reposition());
    const renderDisposable = this.terminal.onRender(() => reposition());

    this.iframes.set(id, {
      element: iframe,
      wrapper,
      marker,
      scrollDisposable,
      renderDisposable,
      rows,
      maximized: false,
      reposition,
      toggleButton,
      killButton,
    });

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

    // Apply freeze styles immediately (synchronous)
    entry.wrapper.style.filter = 'grayscale(100%)';
    entry.wrapper.style.pointerEvents = 'none';
    entry.wrapper.style.opacity = '0.6';

    // Try to capture a snapshot before killing the iframe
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

    // Fallback: if the iframe doesn't respond, kill it without a snapshot
    const fallback = setTimeout(() => {
      if (handled) return;
      handled = true;
      window.removeEventListener('message', onResult);
      this.replaceWithSnapshot(entry, null);
    }, 100);
  }

  private replaceWithSnapshot(
    entry: TrackedIframe,
    dataUrl: string | null,
  ): void {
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
      // No capture available — blank out srcdoc to stop JS execution
      entry.element.srcdoc = '';
    }
  }

  private removeIframesInRange(startLine: number, endLine: number): void {
    const toRemove: string[] = [];
    for (const [id, entry] of this.iframes) {
      // Remove if the iframe starts within the erased range
      if (entry.marker.line >= startLine && entry.marker.line <= endLine) {
        toRemove.push(id);
      }
    }
    for (const id of toRemove) {
      this.removeIframe(id, false);
    }
  }

  removeIframe(id: string, eraseTerminalLines = true): void {
    const entry = this.iframes.get(id);
    if (entry) {
      // Remove from the map first so the CSI J handler (triggered by ED
      // below) doesn't try to remove this iframe a second time.
      this.iframes.delete(id);

      if (eraseTerminalLines) {
        // Erase the reserved blank lines: move cursor to the marker line,
        // then clear from cursor to end of display.  This collapses the
        // visual gap and positions the cursor for the next shell prompt.
        const viewportY = this.terminal.buffer.active.viewportY;
        const markerRow = entry.marker.line - viewportY; // 0-based viewport row
        if (markerRow >= 0 && markerRow < this.terminal.rows) {
          const cup = markerRow + 1; // CUP is 1-indexed
          this.terminal.write(`\x1b[${cup};1H\x1b[J`);
        }
      }

      entry.scrollDisposable.dispose();
      entry.renderDisposable.dispose();
      entry.wrapper.remove();
    }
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

  /**
   * Read the actual cell height from xterm.js internals.
   * Uses `_core._renderService.dimensions` which is a private API available
   * since xterm.js v5.x (tested with v5.3–v5.5). Falls back to 17px.
   */
  getRowHeight(): number {
    const dimensions = (this.terminal as any)?._core?._renderService
      ?.dimensions;
    return dimensions?.css?.cell?.height ?? 17;
  }

  getVisibleIframesSorted(): Array<{ id: string; element: HTMLIFrameElement; line: number }> {
    const result: Array<{ id: string; element: HTMLIFrameElement; line: number }> = [];
    const viewportY = this.terminal.buffer.active.viewportY;
    const rowHeight = this.getRowHeight();
    const viewportHeight = this.terminal.rows * rowHeight;
    for (const [id, entry] of this.iframes) {
      const top = (entry.marker.line - viewportY) * rowHeight;
      if (top + entry.rows * rowHeight > 0 && top < viewportHeight) {
        result.push({ id, element: entry.element, line: entry.marker.line });
      }
    }
    result.sort((a, b) => a.line - b.line);
    return result;
  }

  focusIframe(id: string): boolean {
    const entry = this.iframes.get(id);
    if (entry) {
      entry.element.contentWindow?.focus();
      return true;
    }
    return false;
  }

  setFocusedIframe(id: string | null): void {
    for (const [entryId, entry] of this.iframes) {
      entry.wrapper.classList.toggle('termpaper-iframe-focused', entryId === id);
    }
  }

  findIframeIdByWindow(source: Window): string | null {
    for (const [id, entry] of this.iframes) {
      if (entry.element.contentWindow === source) return id;
    }
    return null;
  }

  dispose(): void {
    for (const [, entry] of this.iframes) {
      entry.scrollDisposable.dispose();
      entry.renderDisposable.dispose();
      entry.wrapper.remove();
    }
    this.iframes.clear();
  }
}
