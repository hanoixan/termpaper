import type { Terminal } from '@xterm/xterm';
import { CanvasHandler } from '../protocol/handlers/canvas';
import type { PaneProtocol } from '../protocol/pane-protocol';
import type { PageFactory } from './host';
import { createIframePage } from './page';
import { TextureProvider } from './provider';

export interface CanvasMode {
  readonly handler: CanvasHandler;
  readonly provider: TextureProvider;
}

/**
 * Canvas address mode for one pane. Canvas pages live in an invisible layer
 * over the pane (spec 4.1); the handler joins the pane's protocol, which
 * disposes it, and the layer with it.
 */
export function attachCanvasMode(
  terminal: Terminal,
  protocol: PaneProtocol,
  container: HTMLElement,
  factory: PageFactory = createIframePage,
): CanvasMode {
  const layer = document.createElement('div');
  layer.className = 'canvas-pages';
  Object.assign(layer.style, { position: 'absolute', inset: '0', overflow: 'hidden', opacity: '0', pointerEvents: 'none' });
  container.appendChild(layer);
  let provider: TextureProvider | undefined;
  const handler = new CanvasHandler(terminal, protocol, factory, layer, {
    frame: () => provider?.frame(),
    changed: () => provider?.changed(),
  });
  provider = new TextureProvider(handler.registry);
  protocol.addHandler(handler);
  return { handler, provider };
}
