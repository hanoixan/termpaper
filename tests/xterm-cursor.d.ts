/**
 * The vendored xterm's cursor pieces, imported by tests/xterm-cursor.test.ts through the vitest alias `browser/`
 * (the blink timer's is src/dev-harness/xterm-internals.d.ts).
 */

declare module 'browser/renderer/shared/Constants' {
  export const FAINT_CURSOR_OPACITY: number;
}

declare module 'xterm-webgl/RectangleRenderer' {
  export class RectangleRenderer {}
}

declare module 'xterm-webgl/UnderbarCursor' {
  export function underbarTop(cellHeight: number, charTop: number, charHeight: number, inkBelowCharBottom: number, lineHeight: number): number;
  export function underbarInk(fontFamily: string, deviceFontSize: number): number | null;
}

declare module 'xterm-webgl/RenderModel' {
  export class RenderModel {}
}
