import { invoke } from '@tauri-apps/api/core';
import { Terminal } from '@xterm/xterm';
import { createTerminal } from './terminal';
import { OscParser, ParsedSegment } from './osc-parser';
import { decodePayload, decodePayloadSync, parseOscParams, parse1338BodyRaw } from './osc-protocol';
import { ChunkAssembler, MultipartAssembler1338 } from './chunk-assembler';
import { SegmentManager } from './segment-manager';
import { IframeManager } from './iframe-manager';
import { IframeHost } from './iframe-host';

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

export interface ViewLeaf {
  kind: 'leaf';
  sessionId: string;
  shellPath: string | null;
  useTcp: boolean;
  terminal: Terminal;
  segmentManager: SegmentManager;
  iframeManager: IframeManager;
  iframeHost: IframeHost;
  parser: OscParser;
  assembler: ChunkAssembler;
  assembler1338: MultipartAssembler1338;
  processOutput: (data: Uint8Array) => void;
  container: HTMLElement;
  parent: SplitNode | null;
}

export interface SplitNode {
  kind: 'split';
  direction: 'horizontal' | 'vertical';
  first: ViewNode;
  second: ViewNode;
  ratio: number;
  container: HTMLElement;
  divider: HTMLElement;
  parent: SplitNode | null;
}

export type ViewNode = ViewLeaf | SplitNode;

export interface SplitViewCallbacks {
  onLeafCreated: (leaf: ViewLeaf) => void;
  onLeafRemoved: (leaf: ViewLeaf) => void;
}

// ---------------------------------------------------------------------------
// Context menu (single shared instance)
// ---------------------------------------------------------------------------

let contextMenu: HTMLElement | null = null;

function getContextMenu(): HTMLElement {
  if (contextMenu) return contextMenu;
  contextMenu = document.createElement('div');
  contextMenu.className = 'split-context-menu';
  document.body.appendChild(contextMenu);
  return contextMenu;
}

function hideContextMenu(): void {
  if (contextMenu) contextMenu.style.display = 'none';
}

document.addEventListener('click', hideContextMenu);
document.addEventListener('contextmenu', () => hideContextMenu());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideContextMenu();
});

// ---------------------------------------------------------------------------
// SplitViewTree
// ---------------------------------------------------------------------------

export class SplitViewTree {
  private rootContainer: HTMLElement;
  private callbacks: SplitViewCallbacks;
  private _root: ViewNode | null = null;
  private _focusedLeaf: ViewLeaf | null = null;

  get root(): ViewNode | null {
    return this._root;
  }

  get focusedLeaf(): ViewLeaf | null {
    return this._focusedLeaf;
  }

  constructor(rootContainer: HTMLElement, callbacks: SplitViewCallbacks) {
    this.rootContainer = rootContainer;
    this.callbacks = callbacks;
  }

  createLeaf(sessionId: string, useTcp: boolean, parentContainer: HTMLElement, shellPath: string | null = null): ViewLeaf {
    const container = document.createElement('div');
    container.className = 'split-view-leaf';
    parentContainer.appendChild(container);

    const segmentManager = new SegmentManager(container);
    const xtermContainer = segmentManager.getActiveContainer();
    const { terminal } = createTerminal(xtermContainer);
    segmentManager.init(terminal);

    const writeToPty = (sid: string, data: Uint8Array) => {
      invoke('write_to_pty', { sessionId: sid, data: Array.from(data) })
        .catch((err) => console.error('[SPLIT] writeToPty FAILED:', err));
    };

    const sendToInputChannel = async (sid: string, clientId: string, data: Uint8Array) => {
      await invoke('send_to_input_channel', { sessionId: sid, clientId, data: Array.from(data) });
    };

    const parser = new OscParser(useTcp ? '7770' : '1338');
    const iframeManager = new IframeManager(segmentManager, writeToPty, sendToInputChannel, useTcp);
    const iframeHost = new IframeHost(sendToInputChannel, iframeManager, writeToPty, useTcp);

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
          console.warn(`[SPLIT] Unknown 1338 command: ${cmd}`);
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

    const leaf: ViewLeaf = {
      kind: 'leaf',
      sessionId,
      shellPath,
      useTcp,
      terminal,
      segmentManager,
      iframeManager,
      iframeHost,
      parser,
      assembler,
      assembler1338,
      processOutput,
      container,
      parent: null,
    };

    // Track focus — xterm.js textarea receives focus events
    const textarea = terminal.textarea;
    if (textarea) {
      textarea.addEventListener('focus', () => {
        this._focusedLeaf = leaf;
      });
    }

    // Context menu
    container.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.showContextMenu(e.clientX, e.clientY, leaf);
    });

    if (this._root === null) {
      this._root = leaf;
    }

    this._focusedLeaf = leaf;
    this.callbacks.onLeafCreated(leaf);

    // Send initial resize
    invoke('resize_pty', {
      sessionId,
      rows: terminal.rows,
      cols: terminal.cols,
    });

    return leaf;
  }

  async split(leaf: ViewLeaf, direction: 'horizontal' | 'vertical'): Promise<ViewLeaf> {
    // Create a new PTY session
    const sessionResult = await invoke<{ session_id: string; use_tcp: boolean } | string>(
      'create_session',
      { shell: leaf.shellPath },
    );

    let newSessionId: string;
    let newUseTcp: boolean;
    if (typeof sessionResult === 'string') {
      newSessionId = sessionResult;
      newUseTcp = true;
    } else {
      newSessionId = sessionResult.session_id;
      newUseTcp = sessionResult.use_tcp;
    }

    // Create split container
    const splitContainer = document.createElement('div');
    splitContainer.className = `split-container ${direction}`;

    // Create divider
    const divider = document.createElement('div');
    divider.className = `split-divider ${direction === 'horizontal' ? 'horizontal' : 'vertical'}`;

    // Replace leaf's container in the DOM with the split container
    const parentEl = leaf.container.parentElement!;
    parentEl.replaceChild(splitContainer, leaf.container);

    // Reparent existing leaf as first child
    splitContainer.appendChild(leaf.container);
    splitContainer.appendChild(divider);

    // Create new leaf as second child
    const newLeaf = this.createLeaf(newSessionId, newUseTcp, splitContainer, leaf.shellPath);

    // Build split node
    const splitNode: SplitNode = {
      kind: 'split',
      direction,
      first: leaf,
      second: newLeaf,
      ratio: 0.5,
      container: splitContainer,
      divider,
      parent: leaf.parent,
    };

    leaf.parent = splitNode;
    newLeaf.parent = splitNode;

    // Replace in tree
    if (this._root === leaf) {
      this._root = splitNode;
    } else {
      this.replaceChild(splitNode.parent!, leaf, splitNode);
    }

    // Apply initial layout
    this.applyRatio(splitNode);

    // Wire divider drag
    this.wireDivider(splitNode);

    return newLeaf;
  }

  removeLeaf(leaf: ViewLeaf): void {
    this.disposeLeaf(leaf);

    const parent = leaf.parent;
    if (!parent) {
      // Was the only leaf
      this._root = null;
      return;
    }

    // Find surviving sibling
    const sibling = parent.first === leaf ? parent.second : parent.first;
    sibling.parent = parent.parent;

    // Replace split container with sibling's container in DOM
    const siblingContainer = sibling.kind === 'leaf' ? sibling.container : sibling.container;
    // Reset flex style that was set by applyRatio so the sibling fills its new parent
    siblingContainer.style.flex = '';
    parent.container.replaceWith(siblingContainer);

    // Replace in tree
    if (this._root === parent) {
      this._root = sibling;
    } else if (parent.parent) {
      this.replaceChild(parent.parent, parent, sibling);
    }

    // Focus surviving leaf
    const firstLeaf = this.findFirstLeaf(sibling);
    if (firstLeaf) {
      this._focusedLeaf = firstLeaf;
      requestAnimationFrame(() => firstLeaf.terminal.focus());
    }
  }

  dispose(): void {
    if (this._root) {
      this.disposeNode(this._root);
      this._root = null;
    }
    this._focusedLeaf = null;
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  private showContextMenu(x: number, y: number, leaf: ViewLeaf): void {
    const menu = getContextMenu();
    menu.innerHTML = '';

    const addItem = (label: string, action: () => void) => {
      const item = document.createElement('div');
      item.className = 'split-menu-item';
      item.textContent = label;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        hideContextMenu();
        action();
      });
      menu.appendChild(item);
    };

    const addDivider = () => {
      const hr = document.createElement('div');
      hr.className = 'split-menu-divider';
      menu.appendChild(hr);
    };

    // Clipboard actions
    addItem('Copy', () => {
      const sel = leaf.terminal.getSelection();
      if (sel) {
        navigator.clipboard.writeText(sel).catch(() => {});
        leaf.terminal.clearSelection();
      }
    });

    addItem('Paste', () => {
      navigator.clipboard.readText().then((text) => {
        if (text) leaf.terminal.paste(text);
      }).catch(() => {});
    });

    addItem('Select All', () => {
      leaf.terminal.selectAll();
    });

    addDivider();

    // Split actions
    addItem('New H Split', () => this.split(leaf, 'horizontal'));
    addItem('New V Split', () => this.split(leaf, 'vertical'));

    // Remove view (only if not the sole leaf)
    if (this._root !== leaf || leaf.parent !== null) {
      addItem('Remove View', () => this.removeLeaf(leaf));
    }

    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.style.display = 'block';

    // Clamp to viewport
    requestAnimationFrame(() => {
      const rect = menu.getBoundingClientRect();
      if (rect.right > window.innerWidth) {
        menu.style.left = `${window.innerWidth - rect.width - 4}px`;
      }
      if (rect.bottom > window.innerHeight) {
        menu.style.top = `${window.innerHeight - rect.height - 4}px`;
      }
    });
  }

  private wireDivider(node: SplitNode): void {
    let startPos = 0;
    let startRatio = 0;
    let containerSize = 0;
    let rafPending = false;

    const onMouseMove = (e: MouseEvent) => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        const delta = node.direction === 'vertical'
          ? e.clientX - startPos
          : e.clientY - startPos;
        const newRatio = Math.max(0, Math.min(1, startRatio + delta / containerSize));
        node.ratio = newRatio;
        this.applyRatio(node);
      });
    };

    const onMouseUp = (e: MouseEvent) => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';

      // Collapse if ratio is extreme
      if (node.ratio < 0.05) {
        const leafToRemove = this.findFirstLeaf(node.first);
        if (leafToRemove) this.removeLeaf(leafToRemove);
      } else if (node.ratio > 0.95) {
        const leafToRemove = this.findFirstLeaf(node.second);
        if (leafToRemove) this.removeLeaf(leafToRemove);
      }
    };

    node.divider.addEventListener('mousedown', (e) => {
      e.preventDefault();
      startPos = node.direction === 'vertical' ? e.clientX : e.clientY;
      startRatio = node.ratio;
      const rect = node.container.getBoundingClientRect();
      containerSize = node.direction === 'vertical' ? rect.width : rect.height;
      document.body.style.cursor = node.direction === 'vertical' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  private applyRatio(node: SplitNode): void {
    const firstEl = node.first.kind === 'leaf' ? node.first.container : node.first.container;
    const secondEl = node.second.kind === 'leaf' ? node.second.container : node.second.container;
    const pct = node.ratio * 100;
    // Subtract 4px for divider
    firstEl.style.flex = `0 0 calc(${pct}% - 2px)`;
    secondEl.style.flex = `0 0 calc(${100 - pct}% - 2px)`;
  }

  private replaceChild(parent: SplitNode, oldChild: ViewNode, newChild: ViewNode): void {
    if (parent.first === oldChild) {
      parent.first = newChild;
    } else {
      parent.second = newChild;
    }
  }

  private findFirstLeaf(node: ViewNode): ViewLeaf | null {
    if (node.kind === 'leaf') return node;
    return this.findFirstLeaf(node.first);
  }

  private disposeLeaf(leaf: ViewLeaf): void {
    invoke('close_session', { sessionId: leaf.sessionId }).catch(() => {});
    leaf.iframeHost.dispose();
    leaf.iframeManager.dispose();
    leaf.assembler.dispose();
    leaf.assembler1338.dispose();
    leaf.segmentManager.dispose();
    leaf.terminal.dispose();
    leaf.container.remove();
    this.callbacks.onLeafRemoved(leaf);
  }

  private disposeNode(node: ViewNode): void {
    if (node.kind === 'leaf') {
      this.disposeLeaf(node);
    } else {
      this.disposeNode(node.first);
      this.disposeNode(node.second);
    }
  }
}
