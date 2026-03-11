import { invoke } from '@tauri-apps/api/core';
import { Terminal } from '@xterm/xterm';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createTerminal } from './terminal';
import { OscParser, ParsedSegment } from './osc-parser';
import { decodePayload, decodePayloadSync, parseOscParams, parse1338BodyRaw } from './osc-protocol';
import { ChunkAssembler, MultipartAssembler1338 } from './chunk-assembler';
import { SegmentManager } from './segment-manager';
import { IframeManager } from './iframe-manager';
import { IframeHost } from './iframe-host';
import { TabDragController } from './tab-drag';

interface TabSession {
  id: string;
  shellName: string;
  useTcp: boolean;
  terminal: Terminal;
  container: HTMLElement;
  segmentManager: SegmentManager;
  iframeManager: IframeManager;
  iframeHost: IframeHost;
  parser: OscParser;
  assembler: ChunkAssembler;
  assembler1338: MultipartAssembler1338;
  tabElement: HTMLElement;
  processOutput: (data: Uint8Array) => void;
}

export class TabManager {
  private tabs = new Map<string, TabSession>();
  private activeTabId: string | null = null;
  private root: HTMLElement;
  private tabBar: HTMLElement;
  private dragController: TabDragController;
  private externalPlaceholder: HTMLElement | null = null;
  private externalDropIndex: number | null = null;

  constructor(root: HTMLElement, tabBar: HTMLElement) {
    this.root = root;
    this.tabBar = tabBar;

    const sourceLabel = getCurrentWindow().label;

    this.dragController = new TabDragController(tabBar, {
      onReorder: (from, to) => this.reorderTab(from, to),
      onTearOff: (sessionId, screenX, screenY) => this.tearOffTab(sessionId, screenX, screenY),
      canTearOff: () => true,
      onDragMove: (sessionId, screenX, screenY) => {
        const tab = this.tabs.get(sessionId);
        if (!tab) return;
        emit('tab-drag-hover', {
          sessionId,
          shellName: tab.shellName,
          useTcp: tab.useTcp,
          screenX,
          screenY,
          sourceLabel,
        });
      },
      onDragEnd: () => {
        emit('tab-drag-end', { sourceLabel });
      },
    });
  }

  async createTab(shellPath: string | null, shellName: string): Promise<void> {
    // Create session
    const sessionResult = await invoke<{ session_id: string; use_tcp: boolean } | string>(
      'create_session',
      { shell: shellPath },
    );

    let sessionId: string;
    let useTcp: boolean;
    if (typeof sessionResult === 'string') {
      sessionId = sessionResult;
      useTcp = true;
    } else {
      sessionId = sessionResult.session_id;
      useTcp = sessionResult.use_tcp;
    }

    this._setupTab(sessionId, shellName, useTcp);
  }

  adoptSession(sessionId: string, shellName: string, useTcp: boolean, insertBeforeIndex?: number): void {
    this._setupTab(sessionId, shellName, useTcp, insertBeforeIndex);
  }

  private _setupTab(sessionId: string, shellName: string, useTcp: boolean, insertBeforeIndex?: number): void {
    // Create container div (hidden initially)
    const container = document.createElement('div');
    container.style.display = 'none';
    container.style.width = '100%';
    container.style.height = '100%';
    this.root.appendChild(container);

    const segmentManager = new SegmentManager(container);
    const xtermContainer = segmentManager.getActiveContainer();
    const { terminal } = createTerminal(xtermContainer);
    segmentManager.init(terminal);

    const writeToPty = (sid: string, data: Uint8Array) => {
      invoke('write_to_pty', { sessionId: sid, data: Array.from(data) })
        .catch((err) => console.error('[TAB] writeToPty FAILED:', err));
    };

    const sendToInputChannel = async (sid: string, clientId: string, data: Uint8Array) => {
      await invoke('send_to_input_channel', { sessionId: sid, clientId, data: Array.from(data) });
    };

    let parser = new OscParser(useTcp ? '7770' : '1338');
    let iframeManager = new IframeManager(segmentManager, writeToPty, sendToInputChannel, useTcp);
    let iframeHost = new IframeHost(sendToInputChannel, iframeManager, writeToPty, useTcp);

    const assembler = new ChunkAssembler(
      (params, payload) => iframeManager.handleAction(sessionId, params, payload),
      (tid, msg) => console.warn(`Chunk error [${tid}]: ${msg}`),
    );

    const assembler1338 = new MultipartAssembler1338(
      (cmd, kvs, payload) => handle1338Command(cmd, kvs, payload),
      (key, msg) => console.warn(`1338 multipart error [${key}]: ${msg}`),
    );

    function handle1338(body: string): Promise<void> | undefined {
      const { cmd, kvs, rawPayload } = parse1338BodyRaw(body);
      invoke('mark_opted_in', { sessionId });

      if (kvs.p === true || rawPayload !== null) {
        const isMultipart = assembler1338.addPart(cmd, kvs, rawPayload || '');
        if (isMultipart) return undefined;
      }

      if (rawPayload !== null) {
        const compressed = kvs.z === true;
        if (compressed) {
          return decodePayload(rawPayload, true)
            .then((payload) => {
              const cleanKvs = { ...kvs };
              delete cleanKvs.z;
              handle1338Command(cmd, cleanKvs, payload);
            })
            .catch((err) => {
              console.warn('1338 decompression failed:', err);
            });
        }
        const bytes = Uint8Array.from(atob(rawPayload), (c) => c.charCodeAt(0));
        const decoded = new TextDecoder().decode(bytes);
        handle1338Command(cmd, kvs, decoded);
      } else {
        handle1338Command(cmd, kvs, null);
      }
      return undefined;
    }

    function handle1338Command(
      cmd: string,
      kvs: Record<string, string | true>,
      payload: string | null,
    ): void {
      switch (cmd) {
        case 's':
          iframeManager.handleStartChannel(sessionId, kvs);
          break;
        case 'c':
          if (payload !== null) {
            iframeManager.handleContent1338(sessionId, kvs, payload);
          }
          break;
        case 'x':
          iframeManager.handleTransmit(sessionId, kvs, payload);
          break;
        case 'e':
          iframeManager.handleEndChannel(sessionId, kvs);
          break;
        case 'mq':
          iframeManager.handleMetadataQuery(sessionId, kvs);
          break;
        default:
          console.warn(`[TAB] Unknown 1338 command: ${cmd}`);
      }
    }

    function handleOsc7770(oscRaw: string): Promise<void> | undefined {
      const body = oscRaw.startsWith('T') ? oscRaw.slice(1) : oscRaw;
      const semiIdx = body.indexOf(';');
      const paramStr = semiIdx !== -1 ? body.slice(0, semiIdx) : body;
      const rawBase64 = semiIdx !== -1 ? body.slice(semiIdx + 1) : '';
      const params = parseOscParams(paramStr);

      invoke('mark_opted_in', { sessionId });

      if (params.tid !== undefined) {
        assembler.addChunk(params, rawBase64);
      } else if (params.z === '1' && rawBase64) {
        return decodePayload(rawBase64, true)
          .then((payload) => {
            iframeManager.handleAction(sessionId, params, payload);
          })
          .catch((err) => {
            console.warn('Decompression failed for non-chunked message:', err);
          });
      } else {
        const payload = rawBase64 ? decodePayloadSync(rawBase64) : null;
        iframeManager.handleAction(sessionId, params, payload);
      }
      return undefined;
    }

    function processSegments(segments: ParsedSegment[], startIdx: number): void {
      for (let i = startIdx; i < segments.length; i++) {
        const seg = segments[i];
        if (seg.kind === 'data') {
          terminal.write(seg.data);
        } else {
          const asyncOp = useTcp ? handleOsc7770(seg.content) : handle1338(seg.content);
          if (asyncOp) {
            const remaining = i + 1;
            asyncOp.then(() => processSegments(segments, remaining));
            return;
          }
        }
      }
    }

    const processOutput = (data: Uint8Array) => {
      const segments = parser.parse(data);
      processSegments(segments, 0);
    };

    // Wire terminal input/resize
    terminal.onData((data) => {
      writeToPty(sessionId, new TextEncoder().encode(data));
    });

    terminal.onResize(({ cols, rows }) => {
      invoke('resize_pty', { sessionId, rows, cols });
    });

    // Build tab DOM element
    const tabEl = document.createElement('div');
    tabEl.className = 'titlebar-tab';
    tabEl.dataset.sessionId = sessionId;

    const tabLabel = document.createElement('span');
    tabLabel.textContent = shellName;
    tabLabel.style.flex = '1';
    tabLabel.style.overflow = 'hidden';
    tabLabel.style.textOverflow = 'ellipsis';
    tabEl.appendChild(tabLabel);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeTab(sessionId);
    });
    tabEl.appendChild(closeBtn);

    tabEl.addEventListener('click', () => {
      this.switchTab(sessionId);
    });

    if (insertBeforeIndex !== undefined) {
      const existingTabs = this.tabBar.querySelectorAll('.titlebar-tab');
      const refNode = existingTabs[insertBeforeIndex];
      if (refNode) {
        this.tabBar.insertBefore(tabEl, refNode);
      } else {
        this.tabBar.appendChild(tabEl);
      }
    } else {
      this.tabBar.appendChild(tabEl);
    }
    this.dragController.attachTab(tabEl);

    const tab: TabSession = {
      id: sessionId,
      shellName,
      useTcp,
      terminal,
      container,
      segmentManager,
      iframeManager,
      iframeHost,
      parser,
      assembler,
      assembler1338,
      tabElement: tabEl,
      processOutput,
    };

    this.tabs.set(sessionId, tab);
    this.switchTab(sessionId);

    // Send initial resize to sync dimensions
    invoke('resize_pty', {
      sessionId,
      rows: terminal.rows,
      cols: terminal.cols,
    });

    // Restore iframe state if available (from a cross-window tab transfer)
    try {
      const savedState = localStorage.getItem(`iframe-state-${sessionId}`);
      if (savedState) {
        localStorage.removeItem(`iframe-state-${sessionId}`);
        const states = JSON.parse(savedState);
        iframeManager.restoreState(sessionId, states);
      }
    } catch (e) {
      console.warn('[TAB] Failed to restore iframe state:', e);
    }
  }

  reorderTab(fromIndex: number, toIndex: number): void {
    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab'));
    const tabEl = tabs[fromIndex];
    if (!tabEl) return;

    const targetEl = tabs[toIndex];
    if (targetEl) {
      this.tabBar.insertBefore(tabEl, targetEl);
    } else {
      this.tabBar.appendChild(tabEl);
    }
  }

  showExternalDropPlaceholder(localX: number): void {
    if (!this.externalPlaceholder) {
      this.externalPlaceholder = document.createElement('div');
      this.externalPlaceholder.className = 'tab-drag-placeholder';
    }

    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    let insertBefore: HTMLElement | null = null;
    let insertIndex = tabs.length;

    for (let i = 0; i < tabs.length; i++) {
      const rect = tabs[i].getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (localX < midX) {
        insertBefore = tabs[i];
        insertIndex = i;
        break;
      }
    }

    if (insertBefore) {
      this.tabBar.insertBefore(this.externalPlaceholder, insertBefore);
    } else {
      const lastTab = tabs[tabs.length - 1];
      if (lastTab) {
        lastTab.after(this.externalPlaceholder);
      } else {
        this.tabBar.appendChild(this.externalPlaceholder);
      }
    }

    this.externalDropIndex = insertIndex;
  }

  hideExternalDropPlaceholder(): void {
    if (this.externalPlaceholder) {
      this.externalPlaceholder.remove();
      this.externalPlaceholder = null;
    }
    this.externalDropIndex = null;
  }

  getExternalDropIndex(): number | null {
    return this.externalDropIndex;
  }

  detachTab(sessionId: string): TabSession | undefined {
    const tab = this.tabs.get(sessionId);
    if (!tab) return undefined;

    // Export iframe state before disposing so target window can restore it
    const iframeState = tab.iframeManager.exportState();
    if (iframeState.length > 0) {
      try {
        localStorage.setItem(`iframe-state-${sessionId}`, JSON.stringify(iframeState));
      } catch (e) {
        console.warn('[TAB] Failed to save iframe state:', e);
      }
    }

    // Dispose frontend objects but do NOT close the PTY session
    tab.iframeHost.dispose();
    tab.iframeManager.dispose();
    tab.assembler.dispose();
    tab.assembler1338.dispose();
    tab.segmentManager.dispose();
    tab.terminal.dispose();

    // Remove DOM
    tab.container.remove();
    tab.tabElement.remove();

    this.tabs.delete(sessionId);

    // Switch to another tab or close window
    if (this.activeTabId === sessionId) {
      const remaining = Array.from(this.tabs.keys());
      if (remaining.length > 0) {
        this.switchTab(remaining[remaining.length - 1]);
      }
    }

    return tab;
  }

  async tearOffTab(sessionId: string, screenX: number, screenY: number): Promise<void> {
    const tab = this.tabs.get(sessionId);
    if (!tab) return;

    const shellName = tab.shellName;
    const useTcp = tab.useTcp;
    const wasLastTab = this.tabs.size === 1;

    this.detachTab(sessionId);

    // Emit global tab-drop event so other windows can claim this tab
    const sourceLabel = getCurrentWindow().label;
    await emit('tab-drop', { sessionId, shellName, useTcp, screenX, screenY, sourceLabel });

    // Wait for another window to accept, with a timeout fallback
    const accepted = await new Promise<boolean>((resolve) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          unlisten();
          resolve(false);
        }
      }, 300);

      let unlisten = () => {};
      listen<{ sessionId: string }>('tab-drop-accepted', (event) => {
        if (event.payload.sessionId === sessionId && !settled) {
          settled = true;
          clearTimeout(timeout);
          unlisten();
          resolve(true);
        }
      }).then((fn) => {
        unlisten = fn;
        // If already settled by timeout, clean up immediately
        if (settled) fn();
      });
    });

    if (!accepted) {
      // No window claimed it — create a new window (existing fallback)
      const label = `termpaper-${Date.now()}`;
      const adoptParams = `?adopt=${encodeURIComponent(sessionId)}&shell=${encodeURIComponent(shellName)}&useTcp=${useTcp}`;

      new WebviewWindow(label, {
        url: `index.html${adoptParams}`,
        title: 'Termpaper',
        width: 800,
        height: 600,
        x: screenX - 400,
        y: screenY - 18,
        decorations: false,
      });
    }

    // Close source window if this was the last tab
    if (wasLastTab) {
      getCurrentWindow().close();
    }
  }

  switchTab(sessionId: string): void {
    const tab = this.tabs.get(sessionId);
    if (!tab) return;

    // Hide all containers, deactivate all tabs
    for (const [, t] of this.tabs) {
      t.container.style.display = 'none';
      t.tabElement.classList.remove('active');
    }

    // Show target (must be 'flex' — SegmentManager uses flex column layout)
    tab.container.style.display = 'flex';
    tab.tabElement.classList.add('active');
    this.activeTabId = sessionId;

    requestAnimationFrame(() => tab.terminal.focus());
  }

  async closeTab(sessionId: string): Promise<void> {
    const tab = this.tabs.get(sessionId);
    if (!tab) return;

    // Kill the PTY
    await invoke('close_session', { sessionId }).catch(() => {});

    // Dispose all managers
    tab.iframeHost.dispose();
    tab.iframeManager.dispose();
    tab.assembler.dispose();
    tab.assembler1338.dispose();
    tab.segmentManager.dispose();
    tab.terminal.dispose();

    // Remove DOM
    tab.container.remove();
    tab.tabElement.remove();

    this.tabs.delete(sessionId);

    // Switch to another tab or close window
    if (this.activeTabId === sessionId) {
      const remaining = Array.from(this.tabs.keys());
      if (remaining.length > 0) {
        this.switchTab(remaining[remaining.length - 1]);
      } else {
        // No tabs left — close the window
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        getCurrentWindow().close();
      }
    }
  }

  routeOutput(sessionId: string, data: number[]): void {
    const tab = this.tabs.get(sessionId);
    if (tab) {
      tab.processOutput(new Uint8Array(data));
    }
  }

  routeExit(sessionId: string): void {
    const tab = this.tabs.get(sessionId);
    if (tab) {
      tab.terminal.write('\r\n[Process exited]\r\n');
    }
  }
}
