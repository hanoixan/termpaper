import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createTerminal } from './terminal';
import { ApcParser, ParsedSegment } from './apc-parser';
import { decodePayload, decodePayloadSync, parseApcParams } from './apc-protocol';
import { ChunkAssembler } from './chunk-assembler';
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

  const parser = new ApcParser();
  const iframeManager = new IframeManager(segmentManager, writeToPty, sendToInputChannel);
  new IframeHost(sendToInputChannel, iframeManager);

  const assembler = new ChunkAssembler(
    (params, payload) =>
      iframeManager.handleAction(currentSessionId, params, payload),
    (tid, msg) => console.warn(`Chunk error [${tid}]: ${msg}`),
  );

  // Register listeners BEFORE creating the session so no early PTY output is lost.
  let currentSessionId = '';

  function handleApc(apcRaw: string): Promise<void> | undefined {
    const body = apcRaw.startsWith('T') ? apcRaw.slice(1) : apcRaw;
    const semiIdx = body.indexOf(';');
    const paramStr = semiIdx !== -1 ? body.slice(0, semiIdx) : body;
    const rawBase64 = semiIdx !== -1 ? body.slice(semiIdx + 1) : '';
    const params = parseApcParams(paramStr);

    invoke('mark_opted_in', { sessionId: currentSessionId });

    if (params.tid !== undefined) {
      assembler.addChunk(params, rawBase64);
    } else if (params.z === '1' && rawBase64) {
      // Compressed non-chunked message — must decompress asynchronously.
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
   *  each APC so that registerMarker() captures the correct cursor position. */
  function processSegments(segments: ParsedSegment[], startIdx: number): void {
    for (let i = startIdx; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.kind === 'data') {
        terminal.write(seg.data);
      } else {
        const asyncOp = handleApc(seg.content);
        if (asyncOp) {
          // Compressed APC — defer remaining segments until decompression
          // completes so the marker is registered at the right position.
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
  currentSessionId = await invoke<string>('create_session', {});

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
