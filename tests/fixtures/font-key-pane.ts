/**
 * A real pane (SplitViewTree.createLeaf) for the font size keys' tests: keys pressed on its terminal's own
 * textarea, as xterm hears them, and what reached its PTY. The test file mocks Tauri (`invoke` records
 * write_to_pty and accepts it), as create-leaf.test.ts does.
 */
import { vi } from 'vitest';
import type { SplitViewCallbacks, ViewLeaf } from '../../src/split-view';

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const callbacks = (): SplitViewCallbacks => ({
  onLeafCreated: () => {}, onLeafRemoved: () => {}, onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
  onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
});

export function stubPage(): void {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
}

/** keyCodes of the keys the tests press (Chromium's, which xterm and win32-input-mode read). */
const KEY_CODES: Record<string, number> = {
  Equal: 187, Minus: 189, KeyB: 66, Digit0: 48, NumpadAdd: 107, NumpadSubtract: 109, Numpad0: 96, KeyA: 65, ControlLeft: 17,
  KeyC: 67, KeyV: 86, Insert: 45,
};

interface Pane {
  leaf: ViewLeaf;
  /** Program-bound bytes since the last call, as text. */
  written(): string;
  /** A press and release of `key` (`code`), with the modifiers; the press's event is returned. */
  press(key: string, code: string, mods?: { ctrl?: boolean; shift?: boolean; meta?: boolean }): KeyboardEvent;
  /** One keydown or keyup, in the pane's terminal or at `at` (the mini split's textarea). */
  key(type: 'keydown' | 'keyup', key: string, code: string, mods?: { ctrl?: boolean; shift?: boolean; meta?: boolean; repeat?: boolean }, at?: Element): KeyboardEvent;
  /** Bytes the program writes, parsed. */
  output(data: string): Promise<void>;
  dispose(): void;
}

export async function makePane(invoke: { mock: { calls: unknown[][] } }, SplitViewTree: typeof import('../../src/split-view').SplitViewTree): Promise<Pane> {
  const calls = invoke.mock.calls;
  calls.length = 0;
  const root = document.createElement('div');
  document.body.appendChild(root);
  const tree = new SplitViewTree(root, callbacks());
  const leaf = tree.createLeaf(`fk${Math.random()}`, root, null);
  const textarea = leaf.container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
  let seen = 0;
  const written = () => {
    const all = calls.filter(([cmd]) => cmd === 'write_to_pty');
    const fresh = all.slice(seen);
    seen = all.length;
    return fresh.map(([, data]) => new TextDecoder().decode(data as Uint8Array)).join('');
  };
  const event = (type: 'keydown' | 'keyup', key: string, code: string, mods: { ctrl?: boolean; shift?: boolean; meta?: boolean; repeat?: boolean }) => {
    const e = new KeyboardEvent(type, { key, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, metaKey: !!mods.meta, repeat: !!mods.repeat, bubbles: true, cancelable: true });
    const keyCode = KEY_CODES[code] ?? 0;
    Object.defineProperty(e, 'keyCode', { get: () => keyCode });
    Object.defineProperty(e, 'which', { get: () => keyCode });
    return e;
  };
  return {
    leaf,
    written,
    press: (key, code, mods = {}) => {
      const e = event('keydown', key, code, mods);
      textarea.dispatchEvent(e);
      textarea.dispatchEvent(event('keyup', key, code, mods));
      return e;
    },
    key: (type, key, code, mods = {}, at = textarea) => {
      const e = event(type, key, code, mods);
      at.dispatchEvent(e);
      return e;
    },
    output: (data) => new Promise<void>((resolve) => leaf.terminal.write(data, resolve)),
    dispose: () => {
      tree.dispose();
      root.remove();
    },
  };
}

/** Lets the PTY writes queued by the pane's input go out (they are sent on a microtask or two). */
export const settle = () => new Promise((r) => setTimeout(r, 20));
