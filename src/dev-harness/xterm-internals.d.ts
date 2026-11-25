/**
 * The vendored xterm's internals imported through Vite's aliases (vite/xterm-alias.ts): the dev harness's
 * blink record (blink-trace.ts) wraps their prototypes, and tests/xterm-cursor.test.ts makes blink timers.
 */
declare module 'browser/renderer/shared/CursorBlinkStateManager' {
  export class CursorBlinkStateManager {
    constructor(renderCallback: () => void, coreBrowserService: { isFocused: boolean; window: Window }, interval?: number);
    readonly isCursorVisible: boolean;
    dispose(): void;
  }
}

declare module 'xterm-webgl/WebglRenderer' {
  export class WebglRenderer {}
}
