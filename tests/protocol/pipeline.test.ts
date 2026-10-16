import { describe, expect, it, vi } from 'vitest';
import { LineFeedHandler } from '../../src/protocol/handlers/line-feed';
import { PaneProtocol } from '../../src/protocol/pane-protocol';
import { SegmentManager } from '../../src/segment-manager';
import { createMockTerminal, createRoot } from './mock-terminal';

const enc = (s: string) => new TextEncoder().encode(s);

function pane() {
  document.body.innerHTML = '';
  const term = createMockTerminal();
  const root = createRoot();
  const segments = new SegmentManager(root);
  segments.init(term);
  const pty: string[] = [];
  const text: string[] = [];
  const protocol = new PaneProtocol({
    writeTerminal: (d) => text.push(new TextDecoder().decode(d)),
    writePty: (d) => pty.push(new TextDecoder().decode(d)),
    metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 17, dpr: 1, widthPx: 640, heightPx: 408 }),
    requestFrame: (fn) => fn(),
    promptConsent: vi.fn(),
  });
  protocol.addHandler(new LineFeedHandler(segments, protocol));
  return { protocol, root, pty, text };
}

describe('pane pipeline', () => {
  it('shows content from an output-only program, with its text around it', () => {
    const p = pane();
    p.protocol.feed(enc('before\x1b]1338;sc;k=AAAAAA\x07\x1b]1338;c;k=AAAAAA;i=0;h=2:PGI+aGk8L2I+\x07\n\nafter'));
    expect(p.text.join('')).toBe('before\n\nafter');
    expect(p.root.querySelector('iframe')!.srcdoc).toContain('<b>hi</b>');
    expect(p.pty).toEqual([]);
  });

  it('keeps the sandbox and content policy, whatever the page contains', () => {
    const p = pane();
    const html = btoa('<script>parent.document.title="x"</script><img src="https://evil.example/x.png">');
    p.protocol.feed(enc(`\x1b]1338;sc;k=AAAAAA\x07\x1b]1338;c;k=AAAAAA;i=0;h=2:${html}\x07`));
    const frame = p.root.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.srcdoc).toContain("default-src 'none'");
    expect(frame.srcdoc).toContain("connect-src 'none'");
  });

  it('survives malformed and truncated messages', () => {
    const p = pane();
    for (const bad of ['\x1b]1338;\x07', '\x1b]1338;C;k=1\x07', '\x1b]1338;c;k=AAAAAA;i=0;h=2:!!\x07', '\x1b]1338;sc;k=AAAAAA;h;' + 'x'.repeat(70000) + '\x07']) {
      p.protocol.feed(enc(bad));
    }
    p.protocol.feed(enc('ok'));
    expect(p.text.join('')).toBe('ok');
    expect(p.root.querySelector('iframe')).toBeNull();
  });
});
