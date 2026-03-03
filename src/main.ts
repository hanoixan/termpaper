import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createTerminal } from './terminal';
import { ApcParser } from './apc-parser';
import { decodePayload, parseApc, parseApcParams } from './apc-protocol';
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
    invoke('write_to_pty', { sessionId: sid, data: Array.from(data) });
  };

  const parser = new ApcParser();
  const iframeManager = new IframeManager(segmentManager, writeToPty);
  new IframeHost(writeToPty, iframeManager);

  const assembler = new ChunkAssembler(
    (params, payload) =>
      iframeManager.handleAction(currentSessionId, params, payload),
    (tid, msg) => console.warn(`Chunk error [${tid}]: ${msg}`),
  );

  // Register listeners BEFORE creating the session so no early PTY output is lost.
  let currentSessionId = '';

  await listen<{ session_id: string; data: number[] }>('pty-output', (event) => {
    const raw = new Uint8Array(event.payload.data);
    const { terminalData, apcSequences } = parser.parse(raw);

    // Process APC sequences BEFORE writing terminal data.  The client
    // sends the APC (with the iframe content) before the blank newlines
    // that reserve screen space.  By handling the APC first we register
    // the iframe marker at the current cursor position — which is always
    // *before* the newlines — regardless of how the PTY batches output
    // across events.
    for (const apcRaw of apcSequences) {
      const body = apcRaw.startsWith('T') ? apcRaw.slice(1) : apcRaw;
      const semiIdx = body.indexOf(';');
      const paramStr = semiIdx !== -1 ? body.slice(0, semiIdx) : body;
      const rawBase64 = semiIdx !== -1 ? body.slice(semiIdx + 1) : '';
      const params = parseApcParams(paramStr);

      if (params.tid !== undefined) {
        assembler.addChunk(params, rawBase64);
      } else if (params.z === '1' && rawBase64) {
        // Compressed non-chunked message — must decompress asynchronously.
        decodePayload(rawBase64, true)
          .then((payload) => {
            iframeManager.handleAction(currentSessionId, params, payload);
          })
          .catch((err) => {
            console.warn('Decompression failed for non-chunked message:', err);
          });
      } else {
        const { params: fullParams, payload } = parseApc(apcRaw);
        iframeManager.handleAction(currentSessionId, fullParams, payload);
      }

      invoke('mark_opted_in', { sessionId: currentSessionId });
    }

    if (terminalData.length > 0) {
      terminal.write(terminalData);
    }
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
