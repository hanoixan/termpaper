/**
 * The vendored xterm's cursor pieces, imported by tests/xterm-cursor.test.ts through the vitest alias `browser/`
 * (the blink timer's is src/dev-harness/xterm-internals.d.ts).
 */

declare module 'browser/renderer/shared/Constants' {
  export const FAINT_CURSOR_OPACITY: number;
}
