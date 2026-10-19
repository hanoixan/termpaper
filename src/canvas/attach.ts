import type { Terminal } from '@xterm/xterm';
import { CanvasHandler } from '../protocol/handlers/canvas';
import type { PaneProtocol } from '../protocol/pane-protocol';
import type { PageFactory } from './host';
import { InputRouter } from './input';
import { createIframePage } from './page';
import { TextureProvider } from './provider';

export interface CanvasMode {
  readonly handler: CanvasHandler;
  readonly provider: TextureProvider;
  /** Input to interactive textures (RFC 9.11); null for a terminal not opened yet. */
  readonly router: InputRouter | null;
}

/**
 * Canvas address mode for one pane. Canvas pages live in an invisible layer
 * (spec 4.1), full window size and on screen so the webview keeps animating
 * them. The layer is the document's, not the pane's: splitting a pane moves
 * its container, and moving an iframe reloads its page, which would lose its
 * canvas. The layer and its frames take no pointer hits, so they reach the
 * pane's screen, where the input router listens. The handler joins the pane's
 * protocol, which disposes it, and the layer and the input router with it.
 */
export function attachCanvasMode(
  terminal: Terminal,
  protocol: PaneProtocol,
  factory: PageFactory = createIframePage,
): CanvasMode {
  const layer = document.createElement('div');
  layer.className = 'canvas-pages';
  Object.assign(layer.style, { position: 'fixed', inset: '0', overflow: 'hidden', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(layer);
  let provider: TextureProvider | undefined;
  let router: InputRouter | null = null;
  const handler = new CanvasHandler(terminal, protocol, factory, layer, {
    frame: () => provider?.frame(),
    changed: () => provider?.changed(),
    frozen: (record) => router?.canvasFrozen(record),
    focusRelease: (record) => router?.focusReleased(record),
    replaced: (record) => router?.pageReplaced(record),
  });
  provider = new TextureProvider(handler.registry);
  const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen') ?? null;
  if (screen) {
    router = new InputRouter(terminal, screen, handler.registry, handler.host);
    handler.own(router);
  }
  protocol.addHandler(handler);
  return { handler, provider, router };
}
