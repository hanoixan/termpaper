/**
 * xterm's own key encoding (vendor/xterm/src/common/input/Keyboard.ts), its compiled module resolved by the
 * `common/` alias (vite/xterm-alias.ts). Declared here: its source's types reach into the rest of xterm.
 */
declare module 'common/input/Keyboard' {
  export function evaluateKeyboardEvent(
    ev: { altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean; keyCode: number; key: string; type: string; code: string },
    applicationCursorMode: boolean,
    isMac: boolean,
    macOptionIsMeta: boolean,
  ): { type: number; cancel: boolean; key: string | undefined };
}
