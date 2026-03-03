import { TERMPAPER_RUNTIME } from './termpaper-runtime';
import { SegmentManager } from './segment-manager';
import { encodeApc } from './apc-protocol';

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none';">`;

export class IframeManager {
  private nextIframeId = 0;
  private allIframes = new Map<string, { element: HTMLIFrameElement; sessionId: string }>();
  private activeBySession = new Map<string, string>(); // sessionId → iframeId

  constructor(
    private segmentManager: SegmentManager,
    private writeToPty: (sessionId: string, data: Uint8Array) => void,
  ) {}

  handleAction(
    sessionId: string,
    params: Record<string, string>,
    payload: string | null,
  ): void {
    switch (params.a) {
      case 'set':
        this.setContent(sessionId, params, payload!);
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
    this.segmentManager.insertIframe(iframeId, iframe, rows);
    this.allIframes.set(iframeId, { element: iframe, sessionId });
    this.activeBySession.set(sessionId, iframeId);

    iframe.addEventListener(
      'load',
      () => {
        this.sendResponse(sessionId, params.h, 'ok', { event: 'loaded' });
      },
      { once: true },
    );
  }

  private closeIframe(sessionId: string): void {
    const activeId = this.activeBySession.get(sessionId);
    if (activeId !== undefined) {
      this.segmentManager.freezeIframe(activeId);
      this.activeBySession.delete(sessionId);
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
      const data = payload ? JSON.parse(payload) : null;
      entry.element.contentWindow?.postMessage({ name, data }, '*');
    }
  }

  findSessionByWindow(source: Window): string | undefined {
    for (const [sessionId, iframeId] of this.activeBySession) {
      const entry = this.allIframes.get(iframeId);
      if (entry && entry.element.contentWindow === source) {
        return sessionId;
      }
    }
    return undefined;
  }

  private sendSizeResponse(sessionId: string, handle: string | undefined): void {
    const size = this.segmentManager.getWindowSize();
    this.sendResponse(sessionId, handle, 'ok', size);
  }

  private sendResponse(
    sessionId: string,
    handle: string | undefined,
    status: string,
    data?: object,
  ): void {
    if (!handle) return;
    const payload = data ? JSON.stringify(data) : undefined;
    const apc = encodeApc({ a: 'resp', h: handle, s: status }, payload);
    this.writeToPty(sessionId, new TextEncoder().encode(apc));
  }

  dispose(): void {
    for (const [id] of this.allIframes) {
      this.segmentManager.removeIframe(id);
    }
    this.allIframes.clear();
    this.activeBySession.clear();
  }
}
