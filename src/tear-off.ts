/**
 * What a torn-off tab takes to the window that adopts it: its layout and, for
 * each pane by session id, its buffer, line feed content (live pages and
 * PNG stills), the user's Allow or Deny, the output its consent bar held,
 * its zoom, and whether its process had exited.
 * It goes through Rust (offer_tab, claim_tab) under a one-time token, so
 * exactly one window gets it.
 */

import type { SerializeAddon } from '@xterm/addon-serialize';
import { parseWindowLayout, paneLayouts } from './layout';
import type { TabLayout } from './layout';
import type { LeafOptions } from './split-view';
import type { SavedContent } from './protocol/handlers/line-feed';
import type { SpawnFailure } from './failed-pane';
import { exitCode, exitNotice } from './process-exit';
import { MEMORY_ROWS, savedRows } from './scrollback';
import { blocksTrailer } from './split-view-types';
import { log, errorKind } from './log';
import { encodeBase64 } from './protocol/wire';
import { parseKeyModesState, type KeyModesState } from './keys/modes';

/** A pane as it goes with its torn-off tab. */
export interface CarriedPane {
  paneId: string;
  /** Its buffer, serialized with colors and modes, written back as it was; null if it could not be. */
  scrollback: string | null;
  /** Line feed content: live pages and stills (PNG data: URLs). */
  content: SavedContent[];
  /** The user's Allow or Deny: not asked again. */
  consent: 'y' | 'n' | null;
  /**
   * Output its pane had received and not yet shown (Base64): what waited for the consent bar's answer
   * (RFC 6.7). The new pane handles it before the session's output there, and asks again.
   */
  held?: string;
  /** Its process exited (a pane kept after a nonzero exit): it has no session. */
  exited?: { code: number | null; notice: string };
  /** Its shell failed to start: a placeholder, with no session. */
  failed?: SpawnFailure;
  /** The keyboard modes its program and ConPTY asked for (keys/modes.ts): ConPTY asks only once, at its start. */
  keys?: KeyModesState;
  /** Its zoom (Ctrl+wheel, the font size keys): points relative to the Settings font size, when not 0. */
  fontOffset?: number;
  /**
   * Its terminal's size, which its shell's pseudo console has too: the new
   * window parses the buffer at this size, then resizes the pane to its new
   * place, as a live pane resizes, so the terminal and the pseudo console agree
   * on what is where (written at the new size, later output lands on the wrong rows).
   */
  size?: { cols: number; rows: number };
}

export interface TearOffPayload {
  version: 1;
  tab: TabLayout;
  /** Every pane of `tab`, by session id. */
  panes: Record<string, CarriedPane>;
}

/** The parts of a leaf a tear-off reads. */
interface CarriableLeaf {
  paneId: string;
  sessionId: string;
  failed?: SpawnFailure;
  keptScrollback?: string | null;
  serializer: Pick<SerializeAddon, 'serialize'>;
  /** Its command blocks and terminal, carried after its buffer (experimental `commandBlocks`). */
  commandBlocks?: Parameters<typeof blocksTrailer>[0]['commandBlocks'];
  /** Its size (absent for a leaf without a terminal), and its buffer's length for its blocks' rows. */
  terminal?: { cols: number; rows: number; buffer?: { normal: { length: number } } };
  lineFeed: { exportState(): SavedContent[] };
  protocol: { userConsent(): 'y' | 'n' | null; heldOutput(): Uint8Array | null };
  keyModes?: { state(): KeyModesState };
  /** Its zoom, in points relative to the Settings font size. */
  fontOffset?: number;
}

/**
 * A pane's buffer for its next window: all of it (history, screen, alternate
 * screen and modes), so a program running full screen carries on there.
 * @internal Exported for its tests.
 */
export function serializeForMove(serializer: Pick<SerializeAddon, 'serialize'>, scrollback = MEMORY_ROWS): string | null {
  try {
    return serializer.serialize({ scrollback });
  } catch (e) {
    log.warn('tab', 'Could not serialize a torn-off pane:', errorKind(e));
    return null;
  }
}

/** A moved pane's buffer with its command blocks after it (command-blocks.ts). */
function withBlocks(text: string | null, leaf: Parameters<typeof blocksTrailer>[0]): string | null {
  return text === null ? null : text + blocksTrailer(leaf);
}

/** @internal Exported for its tests. */
export function carryPane(leaf: CarriableLeaf): CarriedPane {
  let content: SavedContent[] = [];
  try {
    content = leaf.lineFeed.exportState();
  } catch (e) {
    log.warn('tab', 'Could not carry a pane\'s content:', errorKind(e));
  }
  const pane: CarriedPane = {
    paneId: leaf.paneId,
    // A placeholder carries the history it was restored with, as a session file keeps it.
    scrollback: leaf.failed ? leaf.keptScrollback ?? null : withBlocks(serializeForMove(leaf.serializer, leaf.terminal?.buffer ? savedRows(leaf.terminal as Parameters<typeof savedRows>[0]) : MEMORY_ROWS), leaf),
    content,
    consent: leaf.protocol.userConsent(),
    ...(leaf.terminal ? { size: { cols: leaf.terminal.cols, rows: leaf.terminal.rows } } : {}),
    ...(leaf.keyModes && !leaf.failed ? { keys: leaf.keyModes.state() } : {}),
    ...(leaf.fontOffset ? { fontOffset: leaf.fontOffset } : {}),
  };
  const held = leaf.failed ? null : leaf.protocol.heldOutput();
  if (held) pane.held = encodeBase64(held);
  if (leaf.failed) return { ...pane, failed: leaf.failed };
  const code = exitCode(leaf.sessionId);
  return code === undefined ? pane : { ...pane, exited: { code, notice: exitNotice(code) } };
}

export function carryTab(tab: TabLayout, leaves: CarriableLeaf[]): TearOffPayload {
  return { version: 1, tab, panes: Object.fromEntries(leaves.map((leaf) => [leaf.sessionId, carryPane(leaf)])) };
}

/** The sessions still running: released by the tab's window, adopted by the next. */
export function liveSessions(payload: TearOffPayload): string[] {
  return Object.entries(payload.panes).filter(([, p]) => !p.exited && !p.failed).map(([id]) => id);
}

const isDimension = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 4096;

/** A zoom as carried: whole points, within any font size's reach (paneFontSize clamps it again). */
const isFontOffset = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 100;

const isConsent = (v: unknown): v is 'y' | 'n' | null => v === 'y' || v === 'n' || v === null;

function parsePane(raw: unknown): CarriedPane | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.paneId !== 'string' || !(typeof r.scrollback === 'string' || r.scrollback === null)) return null;
  if (!Array.isArray(r.content) || !isConsent(r.consent)) return null;
  const pane: CarriedPane = { paneId: r.paneId, scrollback: r.scrollback, content: r.content as SavedContent[], consent: r.consent };
  const exited = r.exited as Record<string, unknown> | undefined;
  if (exited && (typeof exited.code === 'number' || exited.code === null) && typeof exited.notice === 'string') {
    pane.exited = { code: exited.code, notice: exited.notice };
  }
  if (typeof r.held === 'string' && r.held.length > 0) pane.held = r.held;
  const size = r.size as Record<string, unknown> | undefined;
  if (size && isDimension(size.cols) && isDimension(size.rows)) pane.size = { cols: size.cols, rows: size.rows };
  const failed = r.failed as Record<string, unknown> | undefined;
  if (failed && typeof failed.error === 'string' && (typeof failed.shell === 'string' || failed.shell === null)) {
    pane.failed = { shell: failed.shell, error: failed.error };
  }
  const keys = parseKeyModesState(r.keys);
  if (keys) pane.keys = keys;
  if (isFontOffset(r.fontOffset) && r.fontOffset !== 0) pane.fontOffset = r.fontOffset;
  return pane;
}

/** A payload as claimed, or null if there is none or it cannot be used (every pane of the layout must be carried). */
export function parseTearOff(raw: string | null): TearOffPayload | null {
  if (!raw) return null;
  try {
    return tearOffOf(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** A tab's payload, as parsed JSON; null if it is not one. */
function tearOffOf(value: unknown): TearOffPayload | null {
  const r = value as Record<string, unknown>;
  if (!r || typeof r !== 'object' || r.version !== 1 || !r.panes || typeof r.panes !== 'object') return null;
  const tab = parseWindowLayout({ tabs: [r.tab] })?.tabs[0];
  if (!tab) return null;
  const panes: Record<string, CarriedPane> = {};
  for (const [id, p] of Object.entries(r.panes as Record<string, unknown>)) {
    const pane = parsePane(p);
    if (!pane) return null;
    panes[id] = pane;
  }
  const carried = Object.values(panes).map((p) => p.paneId).sort();
  const laidOut = paneLayouts(tab.root).map((p) => p.id).sort();
  if (carried.length !== laidOut.length || carried.some((id, i) => id !== laidOut[i])) return null;
  return { version: 1, tab, panes };
}

/**
 * A window parked before its page goes (a recycle; an app restart): every tab as a torn-off tab carries it,
 * each pane's buffer serialized at the moment its session's output was held, in tab-bar order. The page
 * that comes back claims it by the window's id and carries on from there (src-tauri/src/tear_off.rs).
 */
export interface ParkedWindow {
  version: 1;
  tabs: TearOffPayload[];
  /** The tab shown, by its place in `tabs`. */
  activeTab: number;
}

export function parseParked(raw: string | null): ParkedWindow | null {
  if (!raw) return null;
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!r || typeof r !== 'object' || r.version !== 1 || !Array.isArray(r.tabs)) return null;
  const tabs: TearOffPayload[] = [];
  for (const t of r.tabs) {
    const tab = tearOffOf(t);
    if (!tab) return null;
    tabs.push(tab);
  }
  const activeTab = Number.isInteger(r.activeTab) && (r.activeTab as number) >= 0 && (r.activeTab as number) < tabs.length ? r.activeTab as number : 0;
  return { version: 1, tabs, activeTab };
}

/** Every live session of a parked window. */
export function parkedSessions(parked: ParkedWindow): string[] {
  return parked.tabs.flatMap(liveSessions);
}

/** How a carried pane's leaf is made in its new window. */
export function carriedOptions(pane: CarriedPane): LeafOptions {
  const zoom = pane.fontOffset ? { carriedFontOffset: pane.fontOffset } : {};
  if (pane.failed) return { consent: pane.consent, scrollback: pane.scrollback, ...zoom };
  return {
    ...zoom,
    consent: pane.consent,
    carriedScrollback: pane.scrollback,
    ...(pane.held ? { carriedHeld: pane.held } : {}),
    ...(pane.size ? { carriedSize: pane.size } : {}),
    ...(pane.keys ? { carriedKeys: pane.keys } : {}),
    ...(pane.exited ? { exited: pane.exited } : {}),
  };
}
