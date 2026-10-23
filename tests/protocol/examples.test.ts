import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LineFeedHandler } from '../../src/protocol/handlers/line-feed';
import { PaneProtocol } from '../../src/protocol/pane-protocol';
import { SegmentManager } from '../../src/segment-manager';
import { allowWarnings, LOADED_NOT_SENT } from '../fixtures/console';
import { createMockTerminal, createRoot } from './mock-terminal';

describe('examples/hello-world.tans', () => {
  it('shows its content in an output-only scope, with the rows it reserves', () => {
    allowWarnings(LOADED_NOT_SENT);
    document.body.innerHTML = '';
    const term = createMockTerminal();
    const root = createRoot();
    const segments = new SegmentManager(root);
    segments.init(term);
    const text: string[] = [];
    const pty: string[] = [];
    const protocol = new PaneProtocol({
      writeTerminal: (d) => text.push(new TextDecoder().decode(d)),
      writePty: (d) => pty.push(new TextDecoder().decode(d)),
      metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 17, dpr: 1, widthPx: 640, heightPx: 408 }),
      requestFrame: (fn) => fn(),
      promptConsent: vi.fn(),
    }, undefined, 'y'); // consent granted: content shows
    protocol.addHandler(new LineFeedHandler(segments, protocol));
    protocol.feed(readFileSync(resolve(__dirname, '..', '..', 'examples', 'hello-world.tans')));
    expect(root.querySelectorAll('iframe')).toHaveLength(1);
    expect(text.join('')).toBe('\n'.repeat(5));
    expect(pty).toEqual([]);
  });
});
