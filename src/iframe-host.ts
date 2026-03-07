import { IframeManager } from './iframe-manager';
import { encodeInputMessage, encode1338Input } from './osc-protocol';

export class IframeHost {
  private _boundHandler: (event: MessageEvent) => void;

  constructor(
    private sendToInputChannel: (sessionId: string, clientId: string, data: Uint8Array) => Promise<void>,
    private iframeManager: IframeManager,
    private writeToPty?: (sessionId: string, data: Uint8Array) => void,
    private useTcp = true,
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

    if (!this.useTcp && result.channelId !== undefined && this.writeToPty) {
      // 1338 mode: encode as x;i=<channelId>:<json> SOH-framed, write to PTY
      const payload = JSON.stringify({ name, data });
      const msg = encode1338Input('x', { i: String(result.channelId) }, payload);
      this.writeToPty(result.sessionId, msg);
    } else {
      // TCP mode: existing behavior
      const payload = JSON.stringify(data);
      const msg = encodeInputMessage({ a: 'input', n: name }, payload);
      this.sendToInputChannel(result.sessionId, result.clientId, msg).catch(() => {});
    }
  }

  dispose(): void {
    window.removeEventListener('message', this._boundHandler);
  }
}
