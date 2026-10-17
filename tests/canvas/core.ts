import { CoreTerminal } from 'common/CoreTerminal';
import type { DrawMask, DrawPen } from '../../src/canvas/types';

class TestTerminal extends CoreTerminal {}

/** The vendored xterm core without a renderer, as xterm's own headless build uses it. */
export function makeCore(cols = 20, rows = 5, scrollback = 100): CoreTerminal {
  return new TestTerminal({ cols, rows, scrollback, allowProposedApi: true });
}

export const write = (t: CoreTerminal, data: string): Promise<void> => new Promise((r) => t.write(data, r));

export const ANY: DrawMask = { kind: 'any' };

export function pen(handle: number, extra: Partial<DrawPen> = {}): DrawPen {
  return { handle, mask: ANY, offset: [0, 0], ...extra };
}

export function text(t: CoreTerminal, line: number): string {
  return t.buffers.active.lines.get(line)!.translateToString(true);
}
