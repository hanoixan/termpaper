import type { Terminal } from '@xterm/xterm';
import type { AudioPages } from '../audio/pages';
import type { RowCollapse } from '../collapse';
import { CanvasHandler } from '../protocol/handlers/canvas';
import type { PaneProtocol } from '../protocol/pane-protocol';
import type { PageFactory } from './host';
import { InputRouter } from './input';
import { createIframePage } from './page';
import { guardFrame } from '../frame-focus';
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
  audio?: Pick<AudioPages, 'addResolver'>,
  rows?: Pick<RowCollapse, 'mark'>,
): CanvasMode {
  const layer = document.createElement('div');
  layer.className = 'canvas-pages';
  Object.assign(layer.style, { position: 'fixed', inset: '0', overflow: 'hidden', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(layer);
  let provider: TextureProvider | undefined;
  let router: InputRouter | null = null;
  // Every page takes the keyboard only when the terminal gives it (a press, 9.11), never by its own script; one
  // turned back with nothing focused before gives it to this pane's terminal (RFC 11.3).
  const guarded: PageFactory = (html, width, height, into) => {
    const page = factory(html, width, height, into);
    const element = page.element;
    if (element instanceof HTMLIFrameElement) guardFrame(element, () => terminal.focus());
    return page;
  };
  const handler = new CanvasHandler(terminal, protocol, guarded, layer, {
    frame: () => provider?.frame(),
    changed: () => provider?.changed(),
    frozen: (record) => router?.canvasFrozen(record),
    focusRelease: (record) => router?.focusReleased(record),
    replaced: (record) => router?.pageReplaced(record),
    vacated: (lines) => rows?.mark(lines),
  });
  provider = new TextureProvider(handler.registry);
  const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen') ?? null;
  if (screen) {
    const input = new InputRouter(terminal, screen, handler.registry, handler.host);
    router = input;
    handler.own(input);
    // Sound (spec 4.4): this pane's canvas pages, their areas and their frames to arm.
    if (audio) {
      handler.own(audio.addResolver((source) => {
        const record = handler.host.recordFor(source);
        const page = record?.page;
        if (!record || !page) return undefined;
        // The page resolved now: a replacement page (RFC 9.2) is a different source.
        return {
          area: () => input.areaOf(record),
          viewport: () => screen.getBoundingClientRect(),
          arm: (icon) => page.arm(icon),
          disarm: () => page.disarm(),
        };
      }));
    }
  }
  // What is on screen, for ranking live pages (RFC 3.8): looked at as the pane renders, scrolls and resizes.
  // Where pages are is kept between buffer changes, so ranking past a limit does not scan the buffer each time.
  const seen = () => protocol.pages.seen();
  const moved = protocol.pages.cachePlaces();
  handler.own(terminal.onRender(seen));
  handler.own(terminal.onScroll(() => { moved(); seen(); }));
  handler.own(terminal.onResize(() => { moved(); seen(); }));
  handler.own(terminal.onWriteParsed(moved));
  handler.own(terminal.buffer.onBufferChange(moved));
  // The window hidden or shown (minimized, restored): its pages leave or reach the screen now, not at the next render.
  const visibility = () => protocol.pages.refresh();
  document.addEventListener('visibilitychange', visibility);
  handler.own({ dispose: () => document.removeEventListener('visibilitychange', visibility) });
  protocol.addHandler(handler);
  return { handler, provider, router };
}
