import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createTerminal } from './terminal';
import { OscParser, ParsedSegment } from './osc-parser';
import { decodePayload, decodePayloadSync, parseOscParams, parse1338BodyRaw } from './osc-protocol';
import { ChunkAssembler, MultipartAssembler1338 } from './chunk-assembler';
import { SegmentManager } from './segment-manager';
import { IframeManager } from './iframe-manager';
import { IframeHost } from './iframe-host';

async function main() {
  const root = document.getElementById('termpaper-root');
  if (!root) return;

  const segmentManager = new SegmentManager(root);
  const xtermContainer = segmentManager.getActiveContainer();
  const { terminal } = createTerminal(xtermContainer);
  segmentManager.init(terminal);

  const writeToPty = (sid: string, data: Uint8Array) => {
    invoke('write_to_pty', { sessionId: sid, data: Array.from(data) })
      .catch((err) => console.error('[MAIN] writeToPty FAILED:', err));
  };

  const sendToInputChannel = async (sid: string, clientId: string, data: Uint8Array) => {
    await invoke('send_to_input_channel', { sessionId: sid, clientId, data: Array.from(data) });
  };

  // Register listeners BEFORE creating the session so no early PTY output is lost.
  let currentSessionId = '';
  let useTcp = true;

  // Create parser, manager, host — will be configured after session creation.
  // Default to 7770 mode; will be reconfigured if 1338 mode is detected.
  let parser = new OscParser('7770');
  let iframeManager = new IframeManager(segmentManager, writeToPty, sendToInputChannel, true);
  let iframeHost = new IframeHost(sendToInputChannel, iframeManager, writeToPty, true);

  const assembler = new ChunkAssembler(
    (params, payload) =>
      iframeManager.handleAction(currentSessionId, params, payload),
    (tid, msg) => console.warn(`Chunk error [${tid}]: ${msg}`),
  );

  const assembler1338 = new MultipartAssembler1338(
    (cmd, kvs, payload) =>
      handle1338Command(cmd, kvs, payload),
    (key, msg) => console.warn(`1338 multipart error [${key}]: ${msg}`),
  );

  function handle1338(body: string): Promise<void> | undefined {
    const { cmd, kvs, rawPayload } = parse1338BodyRaw(body);

    invoke('mark_opted_in', { sessionId: currentSessionId });

    // Check for multipart
    if (kvs.p === true || rawPayload !== null) {
      const isMultipart = assembler1338.addPart(cmd, kvs, rawPayload || '');
      if (isMultipart) return undefined;
    }

    // Single complete message
    if (rawPayload !== null) {
      const compressed = kvs.z === true;
      if (compressed) {
        return decodePayload(rawPayload, true)
          .then((payload) => {
            const cleanKvs = { ...kvs };
            delete cleanKvs.z;
            handle1338Command(cmd, cleanKvs, payload);
          })
          .catch((err) => {
            console.warn('1338 decompression failed:', err);
          });
      }
      const bytes = Uint8Array.from(atob(rawPayload), (c) => c.charCodeAt(0));
      const payload = new TextDecoder().decode(bytes);
      handle1338Command(cmd, kvs, payload);
    } else {
      handle1338Command(cmd, kvs, null);
    }
    return undefined;
  }

  function handle1338Command(
    cmd: string,
    kvs: Record<string, string | true>,
    payload: string | null,
  ): void {
    switch (cmd) {
      case 's':
        iframeManager.handleStartChannel(currentSessionId, kvs);
        break;
      case 'c':
        if (payload !== null) {
          iframeManager.handleContent1338(currentSessionId, kvs, payload);
        }
        break;
      case 'x':
        iframeManager.handleTransmit(currentSessionId, kvs, payload);
        break;
      case 'e':
        iframeManager.handleEndChannel(currentSessionId, kvs);
        break;
      case 'mq':
        iframeManager.handleMetadataQuery(currentSessionId, kvs);
        break;
      default:
        console.warn(`[MAIN] Unknown 1338 command: ${cmd}`);
    }
  }

  function handleOsc7770(oscRaw: string): Promise<void> | undefined {
    const body = oscRaw.startsWith('T') ? oscRaw.slice(1) : oscRaw;
    const semiIdx = body.indexOf(';');
    const paramStr = semiIdx !== -1 ? body.slice(0, semiIdx) : body;
    const rawBase64 = semiIdx !== -1 ? body.slice(semiIdx + 1) : '';
    const params = parseOscParams(paramStr);

    invoke('mark_opted_in', { sessionId: currentSessionId });

    if (params.tid !== undefined) {
      assembler.addChunk(params, rawBase64);
    } else if (params.z === '1' && rawBase64) {
      return decodePayload(rawBase64, true)
        .then((payload) => {
          iframeManager.handleAction(currentSessionId, params, payload);
        })
        .catch((err) => {
          console.warn('Decompression failed for non-chunked message:', err);
        });
    } else {
      const payload = rawBase64 ? decodePayloadSync(rawBase64) : null;
      iframeManager.handleAction(currentSessionId, params, payload);
    }
    return undefined;
  }

  /** Process segments in order, flushing terminal data to xterm.js before
   *  each OSC so that registerMarker() captures the correct cursor position. */
  function processSegments(segments: ParsedSegment[], startIdx: number): void {
    for (let i = startIdx; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.kind === 'data') {
        terminal.write(seg.data);
      } else {
        const asyncOp = useTcp ? handleOsc7770(seg.content) : handle1338(seg.content);
        if (asyncOp) {
          const remaining = i + 1;
          asyncOp.then(() => processSegments(segments, remaining));
          return;
        }
      }
    }
  }

  await listen<{ session_id: string; data: number[] }>('pty-output', (event) => {
    const raw = new Uint8Array(event.payload.data);
    const segments = parser.parse(raw);
    processSegments(segments, 0);
  });

  await listen<{ session_id: string }>('pty-exit', () => {
    terminal.write('\r\n[Process exited]\r\n');
  });

  // Now spawn the shell — the listeners are already in place.
  const sessionResult = await invoke<{ session_id: string; use_tcp: boolean } | string>('create_session', {});

  // Handle both old (string) and new (object) return formats
  if (typeof sessionResult === 'string') {
    currentSessionId = sessionResult;
    useTcp = true;
  } else {
    currentSessionId = sessionResult.session_id;
    useTcp = sessionResult.use_tcp;
  }

  if (!useTcp) {
    // Reconfigure for 1338 mode
    parser = new OscParser('1338');
    iframeHost.dispose();
    iframeManager.dispose();
    assembler.dispose();
    iframeManager = new IframeManager(segmentManager, writeToPty, sendToInputChannel, false);
    iframeHost = new IframeHost(sendToInputChannel, iframeManager, writeToPty, false);
  }

  terminal.onData((data) => {
    writeToPty(currentSessionId, new TextEncoder().encode(data));
  });

  terminal.onResize(({ cols, rows }) => {
    invoke('resize_pty', { sessionId: currentSessionId, rows, cols });
  });

  // fitAddon.fit() ran before onResize was registered, so the initial
  // dimensions were never sent.  Sync them now to avoid a 80x24 mismatch.
  invoke('resize_pty', {
    sessionId: currentSessionId,
    rows: terminal.rows,
    cols: terminal.cols,
  });
}

main();
