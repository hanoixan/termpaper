import { describe, expect, it, vi } from 'vitest';
import { LineFeedHandler } from '../../src/protocol/handlers/line-feed';
import { PaneProtocol } from '../../src/protocol/pane-protocol';
import { SegmentManager } from '../../src/segment-manager';
import { allowWarnings, LOADED_NOT_SENT } from '../fixtures/console';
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
  }, undefined, 'y'); // consent granted: content shows
  protocol.addHandler(new LineFeedHandler(segments, protocol));
  return { protocol, root, pty, text };
}

describe('pane pipeline', () => {
  it('shows content from an output-only program, with its text around it', () => {
    allowWarnings(LOADED_NOT_SENT);
    const p = pane();
    p.protocol.feed(enc('before\x1b]1338;sc;k=AAAAAA\x07\x1b]1338;c;k=AAAAAA;i=0;cb=1:PGI+aGk8L2I+\x07\n\nafter'));
    expect(p.text.join('')).toBe('before\n\nafter');
    expect(p.root.querySelector('iframe')!.srcdoc).toContain('<b>hi</b>');
    expect(p.pty).toEqual([]);
  });

  it('keeps the sandbox and content policy, whatever the page contains', () => {
    const p = pane();
    const html = btoa('<script>parent.document.title="x"</script><img src="https://evil.example/x.png">');
    p.protocol.feed(enc(`\x1b]1338;sc;k=AAAAAA\x07\x1b]1338;c;k=AAAAAA;i=0;cb=1:${html}\x07`));
    const frame = p.root.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.srcdoc).toContain("default-src 'none'");
    expect(frame.srcdoc).toContain("connect-src 'none'");
  });

  it('survives malformed and truncated messages', () => {
    const p = pane();
    for (const bad of ['\x1b]1338;\x07', '\x1b]1338;C;k=1\x07', '\x1b]1338;c;k=AAAAAA;i=0;cb=1:!!\x07', '\x1b]1338;sc;k=AAAAAA;h;' + 'x'.repeat(70000) + '\x07']) {
      p.protocol.feed(enc(bad));
    }
    p.protocol.feed(enc('ok'));
    // The 70,000-byte sc is over the 64 KiB message limit: dropped, its tail shown as text.
    expect(p.text.join('').endsWith('ok')).toBe(true);
    expect(p.root.querySelector('iframe')).toBeNull();
  });
});

/** A pane whose terminal queues writes as xterm does; `flush()` runs them. */
function queuedPane() {
  document.body.innerHTML = '';
  const term = createMockTerminal();
  term.queueWrites = true;
  const root = createRoot();
  const segments = new SegmentManager(root);
  segments.init(term);
  const protocol = new PaneProtocol({
    writeTerminal: (d) => term.write(d),
    writePty: () => {},
    metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 17, dpr: 1, widthPx: 640, heightPx: 408 }),
    requestFrame: (fn) => fn(),
    promptConsent: vi.fn(),
  }, undefined, 'y'); // consent granted: content shows
  protocol.addHandler(new LineFeedHandler(segments, protocol));
  return { protocol, root, term };
}

const c = (body: string) => `\x1b]1338;${body}\x07`;

describe('pane pipeline: placement against queued writes', () => {
  it('anchors after the text that came before the message in the same read', () => {
    const p = queuedPane();
    p.protocol.feed(enc(`Title\r\n${c('sc;k=AAAAAA')}${c('c;k=AAAAAA;i=0;cb=2:PGI+')}\n\n\n`));
    p.term.flush();
    expect(p.term.markers.map((m: { line: number }) => m.line)).toEqual([1]);
  });

  it('keeps the anchor when the line feeds trim a full scrollback', () => {
    const p = queuedPane();
    p.term.rows = 5;
    p.term.scrollback = 10;
    p.term.buffer.active.baseY = 10;
    p.term.buffer.active.cursorY = 4;
    p.protocol.feed(enc(`${c('sc;k=AAAAAA')}${c('c;k=AAAAAA;i=0;cb=2:PGI+')}\n\n\n`));
    p.term.flush();
    expect(p.term.markers.map((m: { line: number }) => m.line)).toEqual([11]);
  });

  it('does not place content removed before its turn in the stream', () => {
    const p = queuedPane();
    p.protocol.feed(enc(`${c('sc;k=AAAAAA')}${c('c;k=AAAAAA;i=0;cb=1;l=r:PGI+')}\n\n${c('sc;k=AAAAAA;x')}`));
    p.term.flush();
    expect(p.root.querySelectorAll('iframe')).toHaveLength(0);
  });

  it('places both contents with the same id; the first has ended (spec 1.2)', () => {
    const p = queuedPane();
    p.protocol.feed(enc(`${c('sc;k=AAAAAA')}${c('c;k=AAAAAA;i=0;cb=1:PGI+')}\n\n${c('c;k=AAAAAA;i=0;cb=1:PGk+')}\n\n`));
    p.term.flush();
    expect(p.root.querySelectorAll('iframe')).toHaveLength(2);
  });
});
