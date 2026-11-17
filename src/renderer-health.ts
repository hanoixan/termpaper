/**
 * A window's renderer, counted (the dev harness's `renderer.health`, read by the soak test at each sample:
 * reference/designs/soak-test.md). Counts that must level off over a day: WebGL contexts, canvas pages,
 * textures and the bytes of the canvases they show, the glyph atlas, the blobs stored; and one that must
 * not climb: the contexts lost since the page started. `pagesMade` counts every page a program's content
 * ever made in this window (canvases and line feed content), so that a run of a program can tell it showed
 * one.
 */
import type { Terminal } from '@xterm/xterm';

let pagesMade = 0;
let contextLosses = 0;

/** A program's page was made (a canvas page, or line feed content). */
export function notePageMade(): void {
  pagesMade++;
}

/** A pane's WebGL context was lost (pane-renderer.ts). */
export function noteContextLoss(): void {
  contextLosses++;
}

/** A canvas a pane holds: its size, and whether its page still runs. */
interface CanvasCount {
  readonly width: number;
  readonly height: number;
  readonly page: unknown;
  readonly state: string;
}

/** What is read of one pane. */
export interface HealthPane {
  readonly terminal: Terminal;
  /** Its textures (RFC 9.3) and canvases; none for a pane without canvas mode. */
  readonly textures?: number;
  readonly canvases?: Iterable<CanvasCount>;
}

interface RendererHealth {
  /** WebGL contexts held now (the window's budget, pane-renderer.ts). */
  webglContexts: number;
  /** Contexts lost since the page started. */
  contextLosses: number;
  /** Canvas pages running now, and every live page (canvases and line feed content, RFC 3.8). */
  canvasPages: number;
  livePages: number;
  pagesMade: number;
  /**
   * Texture definitions, and the bytes of the canvases the panes hold (RGBA, as uploaded): live ones, and
   * frozen stills, which are let go only when the frozen budget needs room (RFC 3.8).
   */
  textures: number;
  textureBytes: number;
  /** The glyph atlases' pages (shared by panes with the same font), and their bytes (RGBA). */
  atlasPages: number;
  atlasBytes: number;
  /** Blob storage, stored and reserved (RFC 3.8). */
  blobBytes: number;
  /** Frozen stills, canvas and line feed content together (the window's frozen budget, RFC 3.8). */
  frozenBytes: number;
  /** Frames and terminals in the window's document (live pages' frames, and every pane's xterm), as a leak hunt counts. */
  frames: number;
  terminals: number;
  /** Elements in the window's document (its scrollback's live content included), as a leak hunt counts. */
  nodes: number;
}

type Obj = Record<string, unknown>;

/** The glyph atlas of a terminal's WebGL renderer, when it has one (xterm's internals: read only). */
function atlasOf(terminal: Terminal): { pages?: { canvas?: { width: number; height: number } }[] } | undefined {
  const core = (terminal as unknown as { _core?: Obj })._core;
  const service = core?._renderService as Obj | undefined;
  const renderer = (service?._renderer as { value?: Obj } | undefined)?.value;
  return renderer?._charAtlas as { pages?: { canvas?: { width: number; height: number } }[] } | undefined;
}

/** The window's renderer, from its panes and the window-wide counts. */
export function rendererHealth(
  panes: Iterable<HealthPane>,
  window: { webglContexts: number; livePages: number; blobBytes: number; frozenBytes?: number },
): RendererHealth {
  let textures = 0;
  let textureBytes = 0;
  let canvasPages = 0;
  const atlases = new Set<object>();
  let atlasPages = 0;
  let atlasBytes = 0;
  for (const pane of panes) {
    textures += pane.textures ?? 0;
    for (const canvas of pane.canvases ?? []) {
      if (canvas.state !== 'discarded') textureBytes += canvas.width * canvas.height * 4;
      if (canvas.page) canvasPages++;
    }
    const atlas = atlasOf(pane.terminal);
    if (atlas && !atlases.has(atlas)) {
      atlases.add(atlas);
      for (const page of atlas.pages ?? []) {
        atlasPages++;
        if (page.canvas) atlasBytes += page.canvas.width * page.canvas.height * 4;
      }
    }
  }
  return {
    webglContexts: window.webglContexts,
    contextLosses,
    canvasPages,
    livePages: window.livePages,
    pagesMade,
    textures,
    textureBytes,
    atlasPages,
    atlasBytes,
    blobBytes: window.blobBytes,
    frozenBytes: window.frozenBytes ?? 0,
    frames: typeof document === 'undefined' ? 0 : document.querySelectorAll('iframe').length,
    terminals: typeof document === 'undefined' ? 0 : document.querySelectorAll('.xterm').length,
    nodes: typeof document === 'undefined' ? 0 : document.getElementsByTagName('*').length,
  };
}
