import { describe, it, expect, vi } from 'vitest';

const invoke = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { forgetExited, holdOnExit, paneExited } from '../src/process-exit';
import { SplitViewTree } from '../src/split-view';
import type { SplitViewCallbacks, ViewLeaf } from '../src/split-view';

let nextId = 0;
/**
 * A pane whose terminal, like xterm, parses writes later: a write's callback
 * runs once `parse()` has handled it and everything queued before it.
 */
function pane() {
  const calls: string[] = [];
  const queue: { text: string; done?: () => void }[] = [];
  const write = vi.fn((text: string, done?: () => void) => {
    queue.push({ text, done });
  });
  return {
    sessionId: `session-${nextId++}`,
    calls,
    protocol: {
      processExited: vi.fn(() => calls.push('processExited')),
      // As PaneProtocol does with nothing held: once the terminal has parsed what was written.
      afterFeed(fn: () => void) { write('', fn); },
    },
    terminal: { write },
    stopReports: vi.fn(() => calls.push('stopReports')),
    parse() {
      while (queue.length > 0) {
        const { text, done } = queue.shift()!;
        if (text) calls.push(`write ${text}`);
        done?.();
      }
    },
  };
}

describe('paneExited', () => {
  it('closes the pane on exit code 0, after ending its scopes', () => {
    const p = pane();
    const close = vi.fn(() => p.calls.push('close'));
    paneExited(p, 0, close);
    p.parse();
    expect(p.calls).toEqual(['processExited', 'stopReports', 'close']);
  });

  it('keeps the pane with a notice on any other code', () => {
    const p = pane();
    const close = vi.fn();
    paneExited(p, 3, close);
    p.parse();
    expect(close).not.toHaveBeenCalled();
    expect(p.calls).toEqual(['processExited', 'stopReports', 'write \r\n[Process exited with code 3]\r\n']);
  });

  it('keeps a held pane (a launcher --hold) with the notice even on code 0', () => {
    const p = pane();
    holdOnExit(p.sessionId);
    const close = vi.fn();
    paneExited(p, 0, close);
    p.parse();
    expect(close).not.toHaveBeenCalled();
    expect(p.calls).toEqual(['processExited', 'stopReports', 'write \r\n[Process exited with code 0]\r\n']);
    forgetExited(p.sessionId);
  });

  it('treats an unknown code as nonzero', () => {
    for (const code of [null, undefined]) {
      const p = pane();
      const close = vi.fn();
      paneExited(p, code, close);
      p.parse();
      expect(close).not.toHaveBeenCalled();
      expect(p.calls).toEqual(['processExited', 'stopReports', 'write \r\n[Process exited]\r\n']);
    }
  });

  it('waits for output already written to be parsed', () => {
    const p = pane();
    p.terminal.write('\x1b]0;last title\x07');
    const close = vi.fn(() => p.calls.push('close'));
    paneExited(p, 0, close);
    expect(close).not.toHaveBeenCalled();
    expect(p.protocol.processExited).not.toHaveBeenCalled();
    p.parse();
    expect(p.calls).toEqual(['write \x1b]0;last title\x07', 'processExited', 'stopReports', 'close']);
  });
});

describe('paneExited behind the consent bar', () => {
  it('ends the scopes only after the output held before the exit is handled (RFC 6.7)', () => {
    const p = pane();
    const held: (() => void)[] = [];
    p.protocol.afterFeed = (fn) => { held.push(fn); };
    const close = vi.fn(() => p.calls.push('close'));
    paneExited(p, 0, close);
    p.parse();
    expect(p.calls).toEqual([]);
    held.splice(0).forEach((fn) => fn());
    expect(p.calls).toEqual(['processExited', 'stopReports', 'close']);
  });
});

describe('SplitViewTree.closePane', () => {
  function tree() {
    const t = new SplitViewTree(document.createElement('div'), {} as SplitViewCallbacks);
    const removeLeaf = vi.spyOn(t, 'removeLeaf').mockImplementation(() => {});
    const onCloseLastPane = vi.fn();
    t.onCloseLastPane = onCloseLastPane;
    return { t, removeLeaf, onCloseLastPane };
  }

  it('closes the tab when it is the last pane', () => {
    const { t, removeLeaf, onCloseLastPane } = tree();
    const leaf = { kind: 'leaf', parent: null } as unknown as ViewLeaf;
    (t as unknown as { _root: ViewLeaf })._root = leaf;
    t.closePane(leaf);
    expect(onCloseLastPane).toHaveBeenCalledTimes(1);
    expect(removeLeaf).not.toHaveBeenCalled();
  });

  it('removes just the pane when there are others', () => {
    const { t, removeLeaf, onCloseLastPane } = tree();
    const leaf = { kind: 'leaf', parent: {} } as unknown as ViewLeaf;
    t.closePane(leaf);
    expect(removeLeaf).toHaveBeenCalledWith(leaf);
    expect(onCloseLastPane).not.toHaveBeenCalled();
  });
});
