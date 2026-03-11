import { TERMPAPER_RUNTIME } from './termpaper-runtime';
import { SegmentManager } from './segment-manager';
import { encodeInputMessage, encode1338Input } from './osc-protocol';

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none';">`;

export class IframeManager {
  private nextIframeId = 0;
  private allIframes = new Map<string, { element: HTMLIFrameElement; sessionId: string; clientId: string; channelId?: number; lifetime: 'con' | 'inf'; rows: number }>();
  private activeBySession = new Map<string, string>(); // sessionId → iframeId

  // 1338 channel state
  private channels = new Map<number, { sessionId: string; iframeId?: string; lifetime: 'con' | 'inf' }>(); // channelId → info
  private useTcp: boolean;

  constructor(
    private segmentManager: SegmentManager,
    private writeToPty: (sessionId: string, data: Uint8Array) => void,
    private sendToInputChannel: (sessionId: string, clientId: string, data: Uint8Array) => Promise<void> = async () => {},
    useTcp = true,
  ) {
    this.useTcp = useTcp;
    const encoder = new TextEncoder();
    const ctrlC = encoder.encode('\x03');

    segmentManager.onKill = (id) => {
      const entry = this.allIframes.get(id);
      if (entry) {
        this.writeToPty(entry.sessionId, ctrlC);
        this.allIframes.delete(id);
        this.activeBySession.delete(entry.sessionId);
        this.segmentManager.focusTerminal();
      }
    };
  }

  // -------------------------------------------------------------------------
  // Legacy 7770 action handler
  // -------------------------------------------------------------------------

  handleAction(
    sessionId: string,
    params: Record<string, string>,
    payload: string | null,
  ): void {
    switch (params.a) {
      case 'set':
        if (payload !== null) this.setContent(sessionId, params, payload);
        break;
      case 'close':
        this.closeIframe(sessionId);
        break;
      case 'size':
        this.sendSizeResponse(sessionId, params.h);
        break;
      case 'event':
        this.forwardEvent(sessionId, params.n, payload);
        break;
    }
  }

  // -------------------------------------------------------------------------
  // 1338 command handlers
  // -------------------------------------------------------------------------

  handleStartChannel(sessionId: string, kvs: Record<string, string | true>): void {
    const channelId = parseInt(kvs.i as string, 10);
    if (isNaN(channelId)) return;

    this.channels.set(channelId, { sessionId, lifetime: 'inf' });

    // Respond with r;i=<id>;y
    const msg = encode1338Input('r', { i: String(channelId), y: true });
    this.writeToPty(sessionId, msg);
  }

  handleContent1338(
    sessionId: string,
    kvs: Record<string, string | true>,
    payload: string,
  ): void {
    const rows = parseInt(kvs.h as string, 10) || 10;
    const channelId = typeof kvs.i === 'string' ? parseInt(kvs.i, 10) : undefined;
    const lifetime: 'con' | 'inf' = (kvs.lt === 'con') ? 'con' : 'inf';

    const srcdoc = `<!DOCTYPE html><html><head>${CSP}<script>${TERMPAPER_RUNTIME}</script></head><body>${payload}</body></html>`;

    // Remove any old iframe for this session (handles rebuild-after-inf-suspend)
    for (const [oldId, old] of this.allIframes) {
      if (old.sessionId === sessionId) {
        this.segmentManager.removeIframe(oldId, false);
        this.allIframes.delete(oldId);
      }
    }

    const activeId = this.activeBySession.get(sessionId);
    if (activeId !== undefined) {
      this.segmentManager.freezeIframe(activeId);
    }

    const iframeId = String(this.nextIframeId++);

    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.srcdoc = srcdoc;

    this.segmentManager.insertIframe(iframeId, iframe, rows);
    this.allIframes.set(iframeId, { element: iframe, sessionId, clientId: '', channelId, lifetime, rows });
    this.activeBySession.set(sessionId, iframeId);

    // Bind channel to iframe
    if (channelId !== undefined && this.channels.has(channelId)) {
      const ch = this.channels.get(channelId)!;
      ch.iframeId = iframeId;
      ch.lifetime = lifetime;
    }

    iframe.addEventListener(
      'load',
      () => {
        if (channelId !== undefined) {
          // Send loaded event via channel
          const eventPayload = JSON.stringify({ name: 'loaded', data: {} });
          const msg = encode1338Input('x', { i: String(channelId) }, eventPayload);
          this.writeToPty(sessionId, msg);
        }
        iframe.contentWindow?.focus();
      },
      { once: true },
    );
  }

  handleTransmit(
    sessionId: string,
    kvs: Record<string, string | true>,
    payload: string | null,
  ): void {
    if (!payload) return;
    const channelId = typeof kvs.i === 'string' ? parseInt(kvs.i, 10) : undefined;
    if (channelId === undefined) return;

    // Find the iframe bound to this channel
    const channel = this.channels.get(channelId);
    if (!channel || !channel.iframeId) return;

    const entry = this.allIframes.get(channel.iframeId);
    if (!entry) return;

    let parsed: { name: string; data: unknown };
    try {
      parsed = JSON.parse(payload);
    } catch {
      console.warn('[IframeManager] malformed transmit payload');
      return;
    }

    entry.element.contentWindow?.postMessage(
      { name: parsed.name, data: parsed.data },
      '*',
    );
  }

  handleEndChannel(
    sessionId: string,
    kvs: Record<string, string | true>,
  ): void {
    const channelId = typeof kvs.i === 'string' ? parseInt(kvs.i, 10) : undefined;
    if (channelId === undefined) return;

    const channel = this.channels.get(channelId);
    if (!channel) return;

    const iframeId = channel.iframeId;
    const lifetime = channel.lifetime;

    this.channels.delete(channelId);

    if (lifetime === 'con') {
      // Connection lifetime: remove iframe (newlines stay)
      if (iframeId) {
        this.segmentManager.removeIframe(iframeId, false);
        this.allIframes.delete(iframeId);
      }
      this.activeBySession.delete(sessionId);
      this.segmentManager.focusTerminal();
    } else {
      // Infinite lifetime: iframe stays live visually
      this.activeBySession.delete(sessionId);
    }
  }

  handleMetadataQuery(
    sessionId: string,
    kvs: Record<string, string | true>,
  ): void {
    const handle = kvs.h as string;
    if (!handle) return;

    const size = this.segmentManager.getWindowSize();
    const responseKvs: Record<string, string | true> = { h: handle };

    // Check which metadata was requested (valueless flags)
    if (kvs.wh === true) {
      responseKvs.wh = String(size.heightPx || 0);
    }
    if (kvs.ww === true) {
      responseKvs.ww = String(size.widthPx || 0);
    }

    const msg = encode1338Input('mr', responseKvs);
    this.writeToPty(sessionId, msg);
  }

  // -------------------------------------------------------------------------
  // 1338 mode: find session and channel by window
  // -------------------------------------------------------------------------

  findSessionByWindow(source: Window): { sessionId: string; clientId: string; channelId?: number } | undefined {
    for (const [sessionId, iframeId] of this.activeBySession) {
      const entry = this.allIframes.get(iframeId);
      if (entry && entry.element.contentWindow === source) {
        return { sessionId, clientId: entry.clientId, channelId: entry.channelId };
      }
    }
    return undefined;
  }

  // -------------------------------------------------------------------------
  // Legacy 7770 helpers (unchanged)
  // -------------------------------------------------------------------------

  private setContent(
    sessionId: string,
    params: Record<string, string>,
    html: string,
  ): void {
    const srcdoc = `<!DOCTYPE html><html><head>${CSP}<script>${TERMPAPER_RUNTIME}</script></head><body>${html}</body></html>`;

    const activeId = this.activeBySession.get(sessionId);
    if (activeId !== undefined) {
      this.segmentManager.freezeIframe(activeId);
    }

    const iframeId = String(this.nextIframeId++);

    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.srcdoc = srcdoc;

    const rows = parseInt(params.r, 10) || 10;
    const clientId = params.cid || '';
    this.segmentManager.insertIframe(iframeId, iframe, rows);
    this.allIframes.set(iframeId, { element: iframe, sessionId, clientId, lifetime: 'inf', rows });
    this.activeBySession.set(sessionId, iframeId);

    iframe.addEventListener(
      'load',
      () => {
        this.sendResponse(sessionId, params.h, 'ok', { event: 'loaded' }, clientId);
        iframe.contentWindow?.focus();
      },
      { once: true },
    );
  }

  private closeIframe(sessionId: string): void {
    const activeId = this.activeBySession.get(sessionId);
    if (activeId !== undefined) {
      this.segmentManager.removeIframe(activeId, false);
      this.activeBySession.delete(sessionId);
      this.segmentManager.focusTerminal();
    }
  }

  private forwardEvent(
    sessionId: string,
    name: string | undefined,
    payload: string | null,
  ): void {
    const activeId = this.activeBySession.get(sessionId);
    if (activeId === undefined || !name) return;
    const entry = this.allIframes.get(activeId);
    if (entry) {
      let data = null;
      if (payload) {
        try { data = JSON.parse(payload); }
        catch (err) {
          console.warn('[IframeManager] malformed event payload:', err);
          return;
        }
      }
      entry.element.contentWindow?.postMessage({ name, data }, '*');
    }
  }

  private sendSizeResponse(sessionId: string, handle: string | undefined): void {
    const size = this.segmentManager.getWindowSize();
    const activeId = this.activeBySession.get(sessionId);
    const clientId = activeId ? this.allIframes.get(activeId)?.clientId : undefined;
    this.sendResponse(sessionId, handle, 'ok', size, clientId);
  }

  private sendResponse(
    sessionId: string,
    handle: string | undefined,
    status: string,
    data?: object,
    clientId?: string,
  ): void {
    if (!handle) return;
    const payload = data ? JSON.stringify(data) : undefined;
    const msg = encodeInputMessage({ a: 'resp', h: handle, s: status }, payload);
    this.sendToInputChannel(sessionId, clientId || '', msg).catch((err) => console.warn('[IframeManager] sendToInputChannel failed:', err));
  }

  exportState(): Array<{ srcdoc: string; rows: number; channelId?: number; lifetime: 'con' | 'inf'; clientId: string }> {
    const state = [];
    for (const [, entry] of this.allIframes) {
      if (entry.element.srcdoc) {
        state.push({
          srcdoc: entry.element.srcdoc,
          rows: entry.rows,
          channelId: entry.channelId,
          lifetime: entry.lifetime,
          clientId: entry.clientId,
        });
      }
    }
    return state;
  }

  restoreState(sessionId: string, states: Array<{ srcdoc: string; rows: number; channelId?: number; lifetime: 'con' | 'inf'; clientId: string }>): void {
    for (const s of states) {
      const iframeId = String(this.nextIframeId++);

      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.srcdoc = s.srcdoc;

      this.segmentManager.insertIframe(iframeId, iframe, s.rows);
      this.allIframes.set(iframeId, { element: iframe, sessionId, clientId: s.clientId, channelId: s.channelId, lifetime: s.lifetime, rows: s.rows });
      this.activeBySession.set(sessionId, iframeId);

      if (s.channelId !== undefined) {
        this.channels.set(s.channelId, { sessionId, iframeId, lifetime: s.lifetime });
      }
    }
  }

  dispose(): void {
    for (const [id] of this.allIframes) {
      this.segmentManager.removeIframe(id);
    }
    this.allIframes.clear();
    this.activeBySession.clear();
    this.channels.clear();
  }
}
