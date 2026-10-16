import { describe, it, expect, beforeEach, vi } from 'vitest';
import { OscParser } from '../../src/protocol/stream';
import { parseOsc, encodeOsc } from '../../src/osc-protocol';
import { ChunkAssembler } from '../../src/chunk-assembler';
import { SegmentManager } from '../../src/segment-manager';
import { IframeManager } from '../../src/iframe-manager';

// OSC 7770 envelope
const OSC_START = '\x1b]7770;';
const BEL = '\x07';

function createMockTerminal() {
  return {
    options: { fontFamily: 'monospace', fontSize: 14 },
    cols: 80,
    rows: 24,
    write: vi.fn((_data: any, cb?: () => void) => { if (cb) cb(); }),
    focus: vi.fn(),
    scrollToBottom: vi.fn(),
    registerMarker: vi.fn().mockReturnValue({ line: 4, dispose: vi.fn() }),
    buffer: {
      active: { viewportY: 0, baseY: 0, cursorY: 23 },
    },
    parser: {
      registerCsiHandler: vi.fn(() => ({ dispose: vi.fn() })),
    },
    onScroll: vi.fn(() => ({ dispose: vi.fn() })),
    onRender: vi.fn(() => ({ dispose: vi.fn() })),
    _core: {
      _renderService: {
        dimensions: { css: { cell: { height: 17 } } },
      },
    },
  } as any;
}

// removed in Task 10 (7770)
describe.skip('OSC Pipeline Integration', () => {
  let root: HTMLElement;
  let terminal: any;
  let segmentManager: SegmentManager;
  let parser: OscParser;
  let assembler: ChunkAssembler;
  let manager: IframeManager;
  let writeToPty: ReturnType<typeof vi.fn>;
  let completedActions: { params: Record<string, string>; payload: string | null }[];

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);

    terminal = createMockTerminal();

    segmentManager = new SegmentManager(root);
    segmentManager.init(terminal);

    // insertIframe needs .xterm-screen inside the active container
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    segmentManager.getActiveContainer().appendChild(screen);

    writeToPty = vi.fn();
    manager = new IframeManager(segmentManager, writeToPty);

    completedActions = [];
    const originalHandleAction = manager.handleAction.bind(manager);
    manager.handleAction = (sessionId, params, payload) => {
      completedActions.push({ params, payload });
      originalHandleAction(sessionId, params, payload);
    };

    assembler = new ChunkAssembler(
      (params, payload) =>
        manager.handleAction('test-session', params, payload),
      (tid, msg) => console.warn(`Chunk error [${tid}]: ${msg}`),
    );

    parser = new OscParser();
  });

  function feedRawBytes(data: string) {
    const raw = new TextEncoder().encode(data);
    const segments = parser.parse(raw);

    for (const seg of segments) {
      if (seg.kind === 'data') {
        terminal.write(seg.data);
      } else {
        const oscRaw = seg.content;
        // Extract params string and raw base64 without decoding
        const body = oscRaw.startsWith('T') ? oscRaw.slice(1) : oscRaw;
        const semiIdx = body.indexOf(';');
        const paramStr = semiIdx !== -1 ? body.slice(0, semiIdx) : body;
        const rawBase64 = semiIdx !== -1 ? body.slice(semiIdx + 1) : '';

        // Parse params only (no payload decode)
        const params: Record<string, string> = {};
        for (const pair of paramStr.split(',')) {
          const eqIdx = pair.indexOf('=');
          if (eqIdx !== -1) {
            params[pair.slice(0, eqIdx)] = pair.slice(eqIdx + 1);
          }
        }

        if (params.tid !== undefined) {
          assembler.addChunk(params, rawBase64);
        } else {
          // For non-chunked, decode payload normally
          const { params: fullParams, payload } = parseOsc(oscRaw);
          manager.handleAction('test-session', fullParams, payload);
        }
      }
    }
  }

  it('routes a single set action to iframe-manager', () => {
    feedRawBytes(`${OSC_START}Ta=set,h=1,cid=abc12345,r=5;SGVsbG8=${BEL}`);

    expect(completedActions).toHaveLength(1);
    expect(completedActions[0].params.a).toBe('set');
    expect(completedActions[0].payload).toBe('Hello');
  });

  it('passes terminal data through without modification', () => {
    feedRawBytes('Hello World');

    expect(terminal.write).toHaveBeenCalled();
    const written = terminal.write.mock.calls[0][0];
    expect(new TextDecoder().decode(written)).toBe('Hello World');
    expect(completedActions).toHaveLength(0);
  });

  it('handles mixed OSC and terminal data', () => {
    feedRawBytes(`before${OSC_START}Ta=set,h=1,cid=abc12345,r=5;SGVsbG8=${BEL}after`);

    // terminal.write is called for "before" and "after" (newlines come from client via PTY, not from _placeIframe)
    const textWrites = terminal.write.mock.calls
      .filter((c: any) => c[0] instanceof Uint8Array || (typeof c[0] === 'string' && c[0].length > 0))
      .map((c: any) => typeof c[0] === 'string' ? c[0] : new TextDecoder().decode(c[0]));
    expect(textWrites).toEqual(['before', 'after']);
    expect(completedActions).toHaveLength(1);
  });

  it('writes data before OSC before handling OSC', () => {
    const writeOrder: string[] = [];
    terminal.write = vi.fn((_data: any, cb?: () => void) => {
      writeOrder.push('write');
      if (cb) cb();
    });
    const origHandleAction = manager.handleAction;
    manager.handleAction = (...args: any) => {
      writeOrder.push('osc');
      return (origHandleAction as any).apply(manager, args);
    };

    feedRawBytes(`\r\n${OSC_START}Ta=set,h=1,cid=abc12345,r=5;SGVsbG8=${BEL}\n\n\n\n\n`);

    // Data("\r\n") should be written before OSC is handled
    expect(writeOrder[0]).toBe('write');
    expect(writeOrder[1]).toBe('osc');
    expect(writeOrder[2]).toBe('write');
  });

  it('handles OSC split across PTY chunks', () => {
    const full = `${OSC_START}Ta=set,h=1,cid=abc12345,r=5;SGVsbG8=${BEL}`;
    const mid = Math.floor(full.length / 2);

    feedRawBytes(full.slice(0, mid));
    expect(completedActions).toHaveLength(0);

    feedRawBytes(full.slice(mid));
    expect(completedActions).toHaveLength(1);
    expect(completedActions[0].params.a).toBe('set');
  });

  it('routes chunked messages through assembler', () => {
    const b64 = btoa('Chunked Hello');
    const mid = Math.ceil(b64.length / 2);

    feedRawBytes(
      `${OSC_START}Ta=set,h=1,cid=abc12345,r=5,tid=42,ci=0,m=1;${b64.slice(0, mid)}${BEL}`,
    );
    expect(completedActions).toHaveLength(0);

    feedRawBytes(
      `${OSC_START}Ttid=42,ci=1,m=0;${b64.slice(mid)}${BEL}`,
    );
    expect(completedActions).toHaveLength(1);
    expect(completedActions[0].payload).toBe('Chunked Hello');
  });

  it('handles rapid set/close cycling', () => {
    for (let i = 0; i < 10; i++) {
      const payload = btoa(`<p>Content ${i}</p>`);
      feedRawBytes(`${OSC_START}Ta=set,h=${i},cid=abc12345,r=5;${payload}${BEL}`);
      feedRawBytes(`${OSC_START}Ta=close${BEL}`);
    }

    // All sets and closes processed
    expect(completedActions).toHaveLength(20);
  });
});
