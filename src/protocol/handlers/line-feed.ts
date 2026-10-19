import type { AudioPage, AudioPages } from '../../audio/pages';
import { FRAME_ALLOW } from '../../audio/policy';
import { SegmentManager } from '../../segment-manager';
import { TERMPAPER_RUNTIME } from '../page-runtime';
import { DecodedMessage, Handler, HandlerContext, scopeK } from '../pane-protocol';
import { EndReason, Scope } from '../scopes';
import { decimal, encodeBase64Utf8 } from '../wire';

/** The content policy of line feed content (RFC 11, appendix B.3). Media from data: and blob: URLs plays (spec 4.4). */
export const LINE_FEED_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data: blob:; connect-src 'none'";
const CSP = `<meta http-equiv="Content-Security-Policy" content="${LINE_FEED_POLICY}">`;

export interface SavedContent {
  srcdoc: string;
  rows: number;
}

interface ContentItem {
  id: string;
  /** null once the item has no channel: its scope ended, or it was restored. */
  scope: Scope | null;
  index: number;
  lifetime: 'con' | 'inf';
  element: HTMLIFrameElement;
  rows: number;
}

/** Line feed mode (RFC 8): content items, their channels and their removal. */
export class LineFeedHandler implements Handler {
  readonly commands = ['c', 'x:i', 'e:i'] as const;
  private items = new Map<string, ContentItem>();
  private nextId = 0;
  private onMessage = (event: MessageEvent) => this.pageMessage(event);
  private readonly audioResolver: { dispose(): void } | undefined;

  constructor(private segments: SegmentManager, private ctx: HandlerContext, audio?: Pick<AudioPages, 'addResolver'>) {
    segments.onRemoved = (id) => this.removedByTerminal(id);
    window.addEventListener('message', this.onMessage);
    // Sound (spec 4.4): this pane's content frames, their areas, and where to arm them.
    this.audioResolver = audio?.addResolver((source) => this.audioPage(source));
  }

  handle(msg: DecodedMessage, scope: Scope): void {
    const index = decimal(msg.keys.get('i'), 0, 65535);
    if (index === undefined) return;
    if (msg.cmd === 'c') return this.content(msg, scope, index);
    const item = this.find(scope, index);
    if (!item) return;
    if (msg.cmd === 'x') this.transmit(item, msg.data);
    else if (msg.cmd === 'e') this.channelEnded(item);
  }

  scopeEnded(scope: Scope, _reason: EndReason): void {
    for (const item of [...this.items.values()]) if (item.scope === scope) this.channelEnded(item);
  }

  exportState(): SavedContent[] {
    return [...this.items.values()].map((item) => ({ srcdoc: item.element.srcdoc, rows: item.rows }));
  }

  restoreState(states: SavedContent[]): void {
    for (const state of states) this.place(state.srcdoc, state.rows, null, -1, 'inf');
  }

  dispose(): void {
    this.audioResolver?.dispose();
    window.removeEventListener('message', this.onMessage);
    for (const id of [...this.items.keys()]) this.segments.removeIframe(id, false);
    this.items.clear();
  }

  private content(msg: DecodedMessage, scope: Scope, index: number): void {
    const rows = decimal(msg.keys.get('h'), 1, 65535);
    if (rows === undefined || msg.data === null) return;
    const old = this.find(scope, index);
    if (old) this.remove(old);
    const lifetime = msg.keys.get('lt') === 'con' ? 'con' : 'inf';
    const body = new TextDecoder().decode(msg.data);
    const srcdoc = `<!DOCTYPE html><html><head>${CSP}<script>${TERMPAPER_RUNTIME}</script></head><body>${body}</body></html>`;
    this.place(srcdoc, rows, scope, index, lifetime);
  }

  private place(srcdoc: string, rows: number, scope: Scope | null, index: number, lifetime: 'con' | 'inf'): void {
    const id = String(this.nextId++);
    const element = document.createElement('iframe');
    element.setAttribute('sandbox', 'allow-scripts');
    // Enforced on every document the frame ever loads: the page cannot navigate
    // itself to one without the policy and reach the network (RFC 11).
    element.setAttribute('csp', LINE_FEED_POLICY);
    // Silent until a trusted click lands in the content itself (spec 4.4).
    element.setAttribute('allow', FRAME_ALLOW);
    element.srcdoc = srcdoc;
    const item: ContentItem = { id, scope, index, lifetime, element, rows };
    this.items.set(id, item);
    this.segments.insertIframe(id, element, rows);
    element.addEventListener('load', () => {
      if (!item.scope) return;
      // Termpaper's own event (RFC appendix B.3): the page has loaded.
      this.sendX(item, { name: 'loaded', data: {} });
      element.contentWindow?.focus();
      this.segments.onIframeFocused?.(id);
    }, { once: true });
  }

  private pageMessage(event: MessageEvent): void {
    const { type, name, data } = event.data ?? {};
    if (type !== 'termpaper' || typeof name !== 'string' || name.startsWith('_')) return;
    for (const item of this.items.values()) {
      if (item.element.contentWindow === event.source) {
        if (item.scope) this.sendX(item, { name, data });
        return;
      }
    }
  }

  private sendX(item: ContentItem, message: { name: string; data: unknown }): void {
    if (!item.scope) return;
    this.ctx.send('x', [['k', scopeK(item.scope)], ['i', String(item.index)]], encodeBase64Utf8(JSON.stringify(message)), item.scope);
  }

  private transmit(item: ContentItem, data: Uint8Array | null): void {
    if (!data) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(data));
    } catch {
      return;
    }
    const message = parsed as { name?: unknown; data?: unknown };
    // Names beginning with _ are the terminal's own and are never relayed (RFC 7.2).
    if (!message || typeof message.name !== 'string' || message.name.startsWith('_')) return;
    item.element.contentWindow?.postMessage({ name: message.name, data: message.data }, '*');
  }

  /** The item's channel ended: con content goes, inf content stays without a channel. */
  private channelEnded(item: ContentItem): void {
    if (item.lifetime === 'con') this.remove(item);
    else item.scope = null;
  }

  private remove(item: ContentItem): void {
    this.items.delete(item.id);
    this.segments.removeIframe(item.id, false);
  }

  private removedByTerminal(id: string): void {
    const item = this.items.get(id);
    if (!item) return;
    this.items.delete(id);
    if (item.scope) this.ctx.send('e', [['k', scopeK(item.scope)], ['i', String(item.index)]], null, item.scope);
  }

  private find(scope: Scope, index: number): ContentItem | undefined {
    for (const item of this.items.values()) if (item.scope === scope && item.index === index) return item;
    return undefined;
  }

  private audioPage(source: MessageEventSource): AudioPage | undefined {
    const item = [...this.items.values()].find((i) => i.element.contentWindow === source);
    if (!item) return undefined;
    const element = item.element;
    return {
      area: () => element.getBoundingClientRect(),
      viewport: () => (element.closest('.xterm-screen') as HTMLElement | null)?.getBoundingClientRect() ?? null,
      // The runtime places its DIV in the frame's own coordinates.
      arm: (icon) => {
        const frame = element.getBoundingClientRect();
        element.contentWindow?.postMessage({
          name: '_audio_arm',
          data: { left: icon.left - frame.left, top: icon.top - frame.top, width: icon.right - icon.left, height: icon.bottom - icon.top },
        }, '*');
      },
      disarm: () => element.contentWindow?.postMessage({ name: '_audio_disarm' }, '*'),
    };
  }
}
