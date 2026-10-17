import type { CanvasRecord } from './host';
import type { TextureRegistry } from './registry';
import type { Scale } from './types';
import type { CanvasNotify } from '../protocol/handlers/canvas';

/** The renderer's view of a texture. vendor/xterm/addon-webgl/canvas/Types.ts mirrors these. */
export interface CanvasSource {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly frame: number;
  readonly source: TexImageSource | null;
}

export interface TextureInfo {
  readonly canvas: CanvasSource;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rows: number;
  readonly cols: number;
  readonly scale: Scale;
  readonly justify: string;
  readonly edges: string;
  readonly noFg: boolean;
  readonly tint: boolean;
}

export interface ITextureProvider {
  texture(handle: number): TextureInfo | undefined;
  onFrame(listener: () => void): { dispose(): void };
  onChange(listener: () => void): { dispose(): void };
}

/**
 * Hands the renderer the definitions cells are bound to. A texture whose
 * canvas has not drawn a frame yet (a loaded page's placeholder is not one), or was discarded, is undefined: its cells show
 * their own text and colours (RFC 9.8; review focus 1).
 */
export class TextureProvider implements ITextureProvider, CanvasNotify {
  private readonly frames = new Set<() => void>();
  private readonly changes = new Set<() => void>();

  constructor(private readonly registry: TextureRegistry<CanvasRecord>) {}

  texture(handle: number): TextureInfo | undefined {
    const def = this.registry.get(handle);
    return def && def.canvas.frame > 0 && def.canvas.source ? def : undefined;
  }

  onFrame(listener: () => void): { dispose(): void } {
    this.frames.add(listener);
    return { dispose: () => this.frames.delete(listener) };
  }

  onChange(listener: () => void): { dispose(): void } {
    this.changes.add(listener);
    return { dispose: () => this.changes.delete(listener) };
  }

  frame(): void {
    for (const listener of this.frames) listener();
  }

  changed(): void {
    for (const listener of this.changes) listener();
  }
}
