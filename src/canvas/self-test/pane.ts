import type { Terminal } from '@xterm/xterm';
import type { WebglAddon } from '@xterm/addon-webgl';
import type { PaneRenderer } from '../../pane-renderer';
import { attachRenderer } from '../../terminal';
import type { ITextureProvider } from '../provider';
import type { AudioPages } from '../../audio/pages';
import { onPromptMark, RowCollapse } from '../../collapse';
import { defaultCapturers, freezeContent } from '../../freeze';
import type { CaptureMethod } from '../../freeze/policy';
import type { Size, Still } from '../../freeze/still';
import { LineFeedHandler } from '../../protocol/handlers/line-feed';
import { PaneProtocol } from '../../protocol/pane-protocol';
import { terminalViewport } from '../../protocol/live-pages';
import type { ShortIdSource } from '../../protocol/scopes';
import { encodeBase64Utf8 } from '../../protocol/wire';
import { SegmentManager } from '../../segment-manager';
import { attachCanvasMode, CanvasMode } from '../attach';
import { deviceCell, nextFrames, readCanvasPixels, rendererCanvas, Rgba, toPixels } from './pixels';
import { nth } from '../../bounds';
import { makeTestTerminal, write } from './smoke';
import { warnWith } from '../../log';

/** The output-only scope key the scenes use. */
export const KEY = 'SLFTST';
/** The handshake scope key, and its blob cache token, for scenes that need replies (blobs). */
const HANDSHAKE_KEY = 'SLFTSH';
const TOKEN = 'SELFTESTSELFTESTSELFTE';

/** Base64 parts, as the clients send them. */
export const PART = 48000;

interface PaneOptions {
  /** Open a handshake scope with TOKEN as its cache token, instead of an output-only one. */
  handshake?: boolean;
  /** The window's audio pages, for the sound scenes. */
  audio?: AudioPages;
  /** Also take line feed content (RFC 8), as a real pane does. */
  lineFeed?: boolean;
  /** Where the pane's short ids come from (default: random, as in Termpaper). */
  shortIds?: ShortIdSource;
  /** How ended line feed content is frozen (the "Frozen Content Capture" setting); default page render. */
  capture?: CaptureMethod;
  /** Render through a PaneRenderer, as the app's panes do (recreated after a lost context, released and restored). */
  controlled?: boolean;
}

/** One freeze of line feed content: the methods tried, the one that made the still, and a copy of it. */
export interface FreezeRecord {
  tried: CaptureMethod[];
  made: CaptureMethod | null;
  still: Still | null;
  done: boolean;
}

export interface TestPane {
  terminal: Terminal;
  /** The WebGL addon it has now (with `controlled`, the renderer's current one). */
  readonly webgl: WebglAddon;
  /** With `controlled`: the pane's renderer. */
  readonly renderer: PaneRenderer<ITextureProvider> | null;
  /** Renderer changes (with `controlled`), as `mode: why`. */
  readonly rendererLog: string[];
  canvas: CanvasMode;
  /** The pane's collapse (spec 3), always allowed: the self-test has no shell. */
  readonly collapse: RowCollapse;
  readonly segments: SegmentManager | null;
  /** Every freeze of the pane's line feed content, in order. */
  readonly freezes: FreezeRecord[];
  /** The k the scope's messages carry: KEY, or the handshake scope's short id. */
  readonly k: string;
  /** Bodies of the replies the terminal wrote to the PTY, in order. */
  readonly replies: string[];
  /** One cell, in device pixels. */
  readonly cell: { width: number; height: number };
  feed(text: string): Promise<void>;
  /** Send a 1533 message, with an optional UTF-8 payload. */
  send(body: string, payload?: string): Promise<void>;
  /** Send a blob with data (bl), in parts of `part` Base64 characters as the clients do, and wait until it is delivered; the number of parts. */
  blob(v: number, name: string, hash: string, type: string, bytes: Uint8Array, part?: number): Promise<number>;
  /** Open the handshake scope again under the same token, as a rebuild does; the sr's body. */
  reopen(): Promise<string>;
  /** Let pages draw, then let the renderer show it. */
  settle(ms?: number): Promise<void>;
  pixel(x: number, y: number): Rgba;
  row(y: number, x0: number, x1: number): Rgba[];
  dispose(): void;
}

export function base64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** A real terminal, renderer and canvas mode, fed directly (no PTY). */
export async function makeTestPane(cols = 60, rows = 12, options: PaneOptions = {}): Promise<TestPane> {
  const { terminal, webgl: firstAddon, host } = makeTestTerminal(cols, rows);
  const rendererLog: string[] = [];
  let renderer: PaneRenderer<ITextureProvider> | null = null;
  if (options.controlled) {
    firstAddon.dispose();
    // As the app's panes: the same renderer, budget and disposal (with the terminal).
    renderer = attachRenderer(terminal, { transparent: false, preserveDrawingBuffer: true, log: (line) => rendererLog.push(line) });
  }
  const current = () => (renderer ? (renderer.current as WebglAddon | null) : firstAddon);
  const replies: string[] = [];
  const protocol = new PaneProtocol({
    writeTerminal: (data) => terminal.write(data),
    writePty: (data) => replies.push(new TextDecoder().decode(data).replace(/^\x011533;/, '').replace(/\x07$/, '')),
    metrics: () => ({ rows, cols, cellWidth: 8, cellHeight: 16, dpr: devicePixelRatio, widthPx: 0, heightPx: 0 }),
    requestFrame: (fn) => requestAnimationFrame(fn),
    promptConsent: () => {},
    atStream: (fn) => terminal.write('', fn),
    viewport: () => terminalViewport(terminal, () => !document.hidden),
  }, undefined, 'y', options.shortIds); // consent granted: the self-test is its own program, never the setting's
  let segments: SegmentManager | null = null;
  const collapse = new RowCollapse(terminal, { allowed: () => true, occupied: (line) => segments?.covers(line) ?? false });
  const canvas = attachCanvasMode(terminal, protocol, undefined, options.audio, collapse);
  if (renderer) renderer.setTextureProvider(canvas.provider);
  else firstAddon.setTextureProvider(canvas.provider);
  const promptMarks = onPromptMark(terminal.parser, () => {
    protocol.promptMark();
    terminal.write('', () => collapse.promptMark());
  });
  const freezes: FreezeRecord[] = [];
  const freeze = async (frame: HTMLIFrameElement, size: Size): Promise<Still | null> => {
    const record: FreezeRecord = { tried: [], made: null, still: null, done: false };
    freezes.push(record);
    const tracked = (which: CaptureMethod) => async (f: HTMLIFrameElement, s: Size) => {
      record.tried.push(which);
      const still = await defaultCapturers[which](f, s);
      if (still && !record.made) record.made = which;
      return still;
    };
    const still = await freezeContent(frame, size, options.capture ?? 'page', { page: tracked('page'), screen: tracked('screen') });
    // A copy: the pane's picture closes the still's own bitmap.
    if (still) record.still = { bitmap: await createImageBitmap(still.bitmap), width: still.width, height: still.height };
    record.done = true;
    return still;
  };
  if (options.lineFeed) {
    segments = new SegmentManager(host);
    segments.init(terminal);
    protocol.addHandler(new LineFeedHandler(segments, protocol, options.audio, { collapse, freeze }));
  }
  let k = KEY;
  let beat: ReturnType<typeof setInterval> | null = null;
  const feed = async (text: string) => {
    protocol.feed(new TextEncoder().encode(text));
    await write(terminal, '');
    await nextFrames(2);
  };
  const send = (body: string, payload?: string) => feed(`\x1b]1533;${body}${payload === undefined ? '' : ':' + encodeBase64Utf8(payload)}\x07`);
  const openHandshake = async (): Promise<string> => {
    const before = replies.length;
    await send(`sc;k=${HANDSHAKE_KEY};h;bc=${TOKEN}`);
    const sr = replies.slice(before).find((r) => r.startsWith('sr;')) ?? '';
    const short = /;s=([0-9A-Za-z]+)/.exec(sr)?.[1];
    if (!short) throw new Error(`no handshake reply: ${replies.join(' | ')}`);
    k = short;
    return sr;
  };
  const pane: TestPane = {
    terminal,
    get webgl() {
      const addon = current();
      if (!addon) throw new Error('no WebGL addon now');
      return addon;
    },
    renderer,
    rendererLog,
    canvas,
    collapse,
    get segments() {
      return segments;
    },
    freezes,
    get k() {
      return k;
    },
    replies,
    get cell() {
      return deviceCell(terminal);
    },
    feed,
    send,
    blob: async (v, name, hash, type, bytes, part = PART) => {
      const b64 = base64(bytes);
      let parts = 0;
      for (let at = 0; at === 0 || at < b64.length; at += part) {
        const last = at + part >= b64.length;
        const keys = at === 0 ? `bl;k=${k};v=${v};n=${name};h=${hash};t=${type}` : `bl;k=${k};v=${v};n=${name}`;
        await feed(`\x1b]1533;${keys}${at === 0 ? '' : ';q'}${last ? '' : ';p'}:${b64.slice(at, at + part)}\x07`);
        parts++;
      }
      await canvas.handler.blobsIdle();
      return parts;
    },
    reopen: openHandshake,
    settle: async (ms = 400) => {
      await new Promise((r) => setTimeout(r, ms));
      terminal.refresh(0, rows - 1);
      await nextFrames(3);
    },
    pixel: (x, y) => nth(toPixels(readCanvasPixels(rendererCanvas(terminal), x, y, 1, 1)), 0),
    row: (y, x0, x1) => toPixels(readCanvasPixels(rendererCanvas(terminal), x0, y, x1 - x0, 1)),
    dispose: () => {
      if (beat !== null) clearInterval(beat);
      for (const record of freezes) record.still?.bitmap.close();
      promptMarks.dispose();
      collapse.dispose();
      protocol.dispose();
      segments?.dispose();
      terminal.dispose();
      host.remove();
    },
  };
  try {
    if (options.handshake) {
      await openHandshake();
      // A handshake scope lapses after 6 s without a heartbeat (RFC 6.6).
      beat = setInterval(() => { send(`hb;k=${k}`).catch(warnWith('self-test', 'a heartbeat was not sent:')); }, 2000);
    } else {
      await send(`sc;k=${KEY}`);
    }
  } catch (err) {
    // No caller gets the pane to dispose: its terminal and host would stay in the document.
    pane.dispose();
    throw err;
  }
  return pane;
}
