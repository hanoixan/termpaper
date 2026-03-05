import { IframeManager } from './iframe-manager';
import { encodeInputMessage } from './osc-protocol';

export class IframeHost {
  private _boundHandler: (event: MessageEvent) => void;

  constructor(
    private sendToInputChannel: (sessionId: string, clientId: string, data: Uint8Array) => Promise<void>,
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
    const result = this.iframeManager.findSessionByWindow(
      event.source as Window,
    );
    if (!result) return;

    // Build input message and send over TCP side-channel
    const payload = JSON.stringify(data);
    const msg = encodeInputMessage({ a: 'input', n: name }, payload);
    this.sendToInputChannel(result.sessionId, result.clientId, msg).catch(() => {});
  }

  dispose(): void {
    window.removeEventListener('message', this._boundHandler);
  }
}
