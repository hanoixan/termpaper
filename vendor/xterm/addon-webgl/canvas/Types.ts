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

export interface ITextureProvider {
  texture(handle: number): ITextureInfo | undefined;
  onFrame(listener: () => void): { dispose(): void };
  onChange(listener: () => void): { dispose(): void };
}
