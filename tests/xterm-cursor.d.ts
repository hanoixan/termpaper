/** The vendored xterm's cursor pieces, imported by tests/xterm-cursor.test.ts through the vitest alias `browser/`. */

declare module 'browser/renderer/shared/CursorBlinkStateManager' {
  export class CursorBlinkStateManager {
    constructor(renderCallback: () => void, coreBrowserService: { isFocused: boolean; window: Window }, interval?: number);
    readonly isCursorVisible: boolean;
    dispose(): void;
  }
}

declare module 'browser/renderer/shared/Constants' {
  export const FAINT_CURSOR_OPACITY: number;
}
