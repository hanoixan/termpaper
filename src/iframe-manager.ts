import { TERMPAPER_RUNTIME } from './termpaper-runtime';
import { SegmentManager } from './segment-manager';
import { encodeInputMessage } from './osc-protocol';

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none';">`;

export class IframeManager {
  private nextIframeId = 0;
  private allIframes = new Map<string, { element: HTMLIFrameElement; sessionId: string; clientId: string }>();
  private activeBySession = new Map<string, string>(); // sessionId → iframeId

  constructor(
    private segmentManager: SegmentManager,
    private writeToPty: (sessionId: string, data: Uint8Array) => void,
    private sendToInputChannel: (sessionId: string, clientId: string, data: Uint8Array) => Promise<void> = async () => {},
  ) {
    const encoder = new TextEncoder();
    const ctrlC = encoder.encode('\x03');

    segmentManager.onBackground = (id) => {
      const entry = this.allIframes.get(id);
      if (entry) {
        // Ctrl+C kills the foreground process and returns the prompt.
        // The dying process sends OSC close, but closeIframe() will
        // skip the freeze because the iframe is marked as detached.
        this.writeToPty(entry.sessionId, ctrlC);
        this.segmentManager.focusTerminal();
      }
    };

    segmentManager.onKill = (id) => {
      const entry = this.allIframes.get(id);
      if (entry) {
        // Process is still running (not yet detached) — Ctrl+C to kill it.
        this.writeToPty(entry.sessionId, ctrlC);
        this.activeBySession.delete(entry.sessionId);
        this.segmentManager.focusTerminal();
      }
    };
  }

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
    this.allIframes.set(iframeId, { element: iframe, sessionId, clientId });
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
      // If the iframe was detached (user clicked &), the iframe should
      // stay alive — don't freeze it.  Just remove the active mapping.
      if (!this.segmentManager.isDetached(activeId)) {
        this.segmentManager.freezeIframe(activeId);
      }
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

  findSessionByWindow(source: Window): { sessionId: string; clientId: string } | undefined {
    for (const [sessionId, iframeId] of this.activeBySession) {
      const entry = this.allIframes.get(iframeId);
      if (entry && entry.element.contentWindow === source) {
        return { sessionId, clientId: entry.clientId };
      }
    }
    return undefined;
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

  dispose(): void {
    for (const [id] of this.allIframes) {
      this.segmentManager.removeIframe(id);
    }
    this.allIframes.clear();
    this.activeBySession.clear();
  }
}
