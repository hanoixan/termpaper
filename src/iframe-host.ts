import { IframeManager } from './iframe-manager';
import { encodeApc } from './apc-protocol';

export class IframeHost {
  private _boundHandler: (event: MessageEvent) => void;

  constructor(
    private writeToPty: (sessionId: string, data: Uint8Array) => void,
    private iframeManager: IframeManager,
  ) {
    this._boundHandler = this.handleMessage.bind(this);
    window.addEventListener('message', this._boundHandler);
  }

  private handleMessage(event: MessageEvent): void {
    const { type, name, data } = event.data ?? {};
    if (type !== 'termpaper') return;

    // Internal messages (prefixed with '_') are handled by the host, not forwarded
    if (typeof name === 'string' && name.startsWith('_')) return;

    // Find which session owns this iframe
    const sessionId = this.iframeManager.findSessionByWindow(
      event.source as Window,
    );
    if (!sessionId) return;

    // Build APC input message and write to PTY stdin
    const payload = JSON.stringify(data);
    const apc = encodeApc({ a: 'input', n: name }, payload);
    this.writeToPty(sessionId, new TextEncoder().encode(apc));
  }

  dispose(): void {
    window.removeEventListener('message', this._boundHandler);
  }
}
