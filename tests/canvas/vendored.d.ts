/**
 * Vendored addon modules the tests import whose sources Termpaper's tsc does
 * not compile (they import xterm internals). vitest resolves them to
 * vendor/xterm/out (vite/xterm-alias.ts).
 */
declare module 'xterm-webgl/canvas/TextureRenderer' {
  import type { ITextureProvider } from '../../src/canvas/provider';

  export class TextureRenderer {
    constructor(gl: unknown, dimensions: unknown);
    setDimensions(dimensions: unknown): void;
    updateRegions(bindings: Int32Array, cols: number, rows: number): void;
    updateForeground(colors: Uint8Array, cols: number, rows: number): void;
    render(provider: ITextureProvider | undefined): void;
    dispose(): void;
  }
}
