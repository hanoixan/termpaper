import { DrawMask } from 'common/canvas/Types';

/**
 * Termpaper canvas mode (RFC 9): what the texture pass reads. Mirrors
 * src/canvas/provider.ts in Termpaper; keep the two identical.
 */
export interface ICanvasSource {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  /** Bumps whenever the canvas has a new frame. */
  readonly frame: number;
  readonly source: TexImageSource | null;
}

export interface ITextureInfo {
  readonly canvas: ICanvasSource;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rows: number;
  readonly cols: number;
  readonly scale: 'fit' | 'fill' | 'stretch';
  readonly justify: string;
  readonly edges: string;
  readonly noFg: boolean;
  readonly tint: boolean;
}

/**
 * Termpaper line feed content under and over the text (RFC 8.4, patch 34): per viewport cell, the topmost
 * under-text item's mask (an index into `masks`, -1 for none) and whether a covering item hides the glyph (`nf`).
 * Mirrors ContentCover in Termpaper's src/segment-manager.ts.
 */
export interface IContentCover {
  readonly version: number;
  readonly cols: number;
  readonly rows: number;
  readonly masks: readonly DrawMask[];
  readonly mask: Int16Array;
  readonly noFg: Uint8Array;
  /** Per cell, a tinted item's virtual binding (handle < 0, row, column offset), 0 for none (`tn`, patch 35). */
  readonly tint: Int32Array;
  /** Each virtual handle's texture. */
  readonly textures: ReadonlyMap<number, ITextureInfo>;
}

export interface IContentLayers {
  /** The cover now, asked at each render; null when no content covers a cell. */
  cover(): IContentCover | null;
  /** The cover changed outside a render (content placed, moved or gone): draw again. */
  onChange(listener: () => void): { dispose(): void };
}

export interface ITextureProvider {
  texture(handle: number): ITextureInfo | undefined;
  onFrame(listener: () => void): { dispose(): void };
  onChange(listener: () => void): { dispose(): void };
}
