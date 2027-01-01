import { describe, it, expect, vi, beforeEach } from 'vitest';
import { log } from '../src/log';
import type { Call } from './fixtures/tab-harness';

const calls: Call[] = [];
let nextSession = 0;
/** What offer_tab was given, by token; claim_tab hands each out once, as Rust does. */
const offers = new Map<string, { payload: string; sessions: string[] }>();
let offerFails = false;
let parkFails = false;
/** What the app does as a session is released: by default, mark its output held at once. */
let onRelease: (sessionId: string) => void = () => {};
/** Sessions release_session says are gone (their child exited just before). */
const releaseFails = new Set<string>();
let retargetOk = true;
/** Where KWin says the pointer is (KDE on Wayland); null elsewhere. */
let kwinCursor: { x: number; y: number } | null = null;
const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  calls.push({ cmd, args });
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  if (cmd === 'offer_tab') {
    if (offerFails) throw 'offer failed';
    const token = `t${offers.size + 1}`;
    offers.set(token, { payload: args!.payload as string, sessions: args!.sessionIds as string[] });
    return token;
  }
  if (cmd === 'claim_tab') {
    const claim = offers.get(args!.token as string) ?? null;
    offers.delete(args!.token as string);
    return claim;
  }
  if (cmd === 'park_window') {
    if (parkFails) throw 'park failed';
    offers.set(`window:${args!.windowId}`, { payload: args!.payload as string, sessions: args!.sessionIds as string[] });
    return null;
  }
  if (cmd === 'claim_parked') {
    const claim = offers.get(`window:${args!.windowId}`) ?? null;
    offers.delete(`window:${args!.windowId}`);
    return claim;
  }
  if (cmd === 'retarget_tab') return retargetOk;
  if (cmd === 'kwin_cursor') return kwinCursor;
  if (cmd === 'release_session') {
    if (releaseFails.has(args!.sessionId as string)) throw `Session not found: ${args!.sessionId}`;
    setTimeout(() => onRelease(args!.sessionId as string), 0);
  }
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));

const emitted: { event: string; payload: Record<string, unknown> }[] = [];
const listeners = new Map<string, (e: { payload: unknown }) => void>();
vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn(async (event: string, payload: Record<string, unknown>) => { emitted.push({ event, payload }); }),
  listen: vi.fn(async (event: string, handler: (e: { payload: unknown }) => void) => {
    listeners.set(event, handler);
    return () => listeners.delete(event);
  }),
}));
const closeWindow = vi.fn();
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: closeWindow }) }));
const opened: { label: string; url: string }[] = [];
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: vi.fn(function (label: string, opts: { url: string }) { opened.push({ label, url: opts.url }); }),
}));

import { Terminal } from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';
import { TabManager } from '../src/tab-manager';
import { carriedOptions, carryPane, liveSessions, parkedSessions, parseParked, parseTearOff, serializeForMove } from '../src/tear-off';
import type { TearOffPayload } from '../src/tear-off';
import { SplitViewTree } from '../src/split-view';
import { disposeLeafParts, leafStartup } from '../src/split-view-types';
import { paneExited, hasExited } from '../src/process-exit';
import { exitNotice } from '../src/process-exit';
import { built, fakeLeaf, installFakeTree, made, rowLayout, setUpPage } from './fixtures/tab-harness';
import type { FakeLeaf } from './fixtures/tab-harness';

const still = { rows: 3, still: 'data:image/png;base64,iVBORw0KGgo=' };
const page = { rows: 2, srcdoc: '<p>hi</p>', lifetime: 'f' as const };

function payload(): TearOffPayload {
  return {
    version: 1,
    tab: { shellName: 'pwsh', title: 'work', focusedPane: 'p2', root: rowLayout(3) },
    panes: {
      s1: { paneId: 'p1', scrollback: '\x1b[31mred\x1b[0m', content: [still, page], consent: 'y' },
      s2: { paneId: 'p2', scrollback: 'two', content: [], consent: null },
      s3: { paneId: 'p3', scrollback: 'three', content: [], consent: 'n', exited: { code: 2, notice: exitNotice(2) } },
    },
  };
}

describe('a torn-off tab\'s payload', () => {
  it('round-trips its layout, sessions, history, content, consent and exits', () => {
    const p = payload();
    expect(parseTearOff(JSON.stringify(p))).toEqual(p);
  });

  it("keeps its tab's Maximize Focused Pane", () => {
    const p = payload();
    p.tab = { ...p.tab, maximizeFocusedPane: true };
    expect(parseTearOff(JSON.stringify(p))!.tab.maximizeFocusedPane).toBe(true);
  });

  it('names as live only the sessions still running', () => {
    expect(liveSessions(payload()).sort()).toEqual(['s1', 's2']);
  });

  it('that cannot be used is refused', () => {
    expect(parseTearOff(null)).toBeNull();
    expect(parseTearOff('{not json')).toBeNull();
    expect(parseTearOff(JSON.stringify({ version: 1, tab: payload().tab }))).toBeNull();
    // A pane of the layout that nothing was carried for.
    const p = payload();
    delete p.panes.s2;
    expect(parseTearOff(JSON.stringify(p))).toBeNull();
  });

  it('carries a pane\'s buffer so a fresh terminal shows the same text, color and cursor', async () => {
    const write = (t: Terminal, d: string) => new Promise<void>((r) => t.write(d, r));
    const old = new Terminal({ cols: 30, rows: 4, allowProposedApi: true });
    const serializer = new SerializeAddon();
    old.loadAddon(serializer as never);
    await write(old, 'one\r\ntwo\r\n\x1b[32mgreen\x1b[0m\r\nthree\r\nfour\r\nC:\\> dir\x1b[2D');
    const fresh = new Terminal({ cols: 30, rows: 4, allowProposedApi: true });
    await write(fresh, serializeForMove(serializer)!);
    const text = (t: Terminal) => Array.from({ length: t.buffer.active.length }, (_, i) => t.buffer.active.getLine(i)!.translateToString(true));
    expect(text(fresh)).toEqual(text(old));
    const green = text(fresh).indexOf('green');
    expect(fresh.buffer.active.getLine(green)!.getCell(0)!.getFgColor()).toBe(2);
    expect([fresh.buffer.active.cursorX, fresh.buffer.active.cursorY]).toEqual([old.buffer.active.cursorX, old.buffer.active.cursorY]);
  });

  it('carries a pane\'s size, so its new window parses its buffer at the size its shell had', () => {
    const leaf = {
      paneId: 'p8', sessionId: 'sized-session', terminal: { cols: 64, rows: 40 },
      serializer: { serialize: () => 'buffer' }, lineFeed: { exportState: () => [] }, protocol: { userConsent: () => null, heldOutput: () => null },
    };
    const pane = carryPane(leaf);
    expect(pane.size).toEqual({ cols: 64, rows: 40 });
    const p = payload();
    p.panes.s1.size = { cols: 64, rows: 40 };
    expect(parseTearOff(JSON.stringify(p))!.panes.s1.size).toEqual({ cols: 64, rows: 40 });
    // A size that is not one is dropped, not used.
    const bad = JSON.parse(JSON.stringify(p));
    bad.panes.s1.size = { cols: -3, rows: 'x' };
    expect(parseTearOff(JSON.stringify(bad))!.panes.s1.size).toBeUndefined();
    expect(carriedOptions({ ...pane })).toMatchObject({ carriedScrollback: 'buffer', carriedSize: { cols: 64, rows: 40 } });
  });

  it('carries the output its consent bar held, so the new window asks again and loses none of it (RFC 6.7)', () => {
    const held = new TextEncoder().encode('\x1b]1533;sc;k=AAAAAA\x07\x00\xffafter');
    const leaf = {
      paneId: 'p7', sessionId: 'held-session',
      serializer: { serialize: () => 'buffer' }, lineFeed: { exportState: () => [] }, protocol: { userConsent: () => null, heldOutput: () => held },
    };
    const pane = carryPane(leaf);
    expect(pane.consent).toBeNull();
    const p = payload();
    p.panes.s1.held = pane.held;
    const parsed = parseTearOff(JSON.stringify(p))!.panes.s1;
    const options = carriedOptions(parsed);
    expect(Array.from(atob(options.carriedHeld!), (c) => c.charCodeAt(0))).toEqual(Array.from(held));
    // Nothing held: nothing carried.
    expect(carryPane({ ...leaf, protocol: { userConsent: () => null, heldOutput: () => null } }).held).toBeUndefined();
    const bad = JSON.parse(JSON.stringify(p));
    bad.panes.s1.held = 5;
    expect(parseTearOff(JSON.stringify(bad))!.panes.s1.held).toBeUndefined();
  });

  it('carries the keyboard modes its program and ConPTY asked for: ConPTY asks for win32-input-mode only at its start', () => {
    const keys = { win32: true, modifyOtherKeys: 0, kitty: { normal: [0], alternate: [0, 1] } };
    const leaf = {
      paneId: 'p8', sessionId: 'keys-session',
      serializer: { serialize: () => 'buffer' }, lineFeed: { exportState: () => [] }, protocol: { userConsent: () => null, heldOutput: () => null },
      keyModes: { state: () => keys },
    };
    const pane = carryPane(leaf);
    expect(pane.keys).toEqual(keys);
    const p = payload();
    p.panes.s1.keys = pane.keys;
    expect(carriedOptions(parseTearOff(JSON.stringify(p))!.panes.s1).carriedKeys).toEqual(keys);
    // Modes that are not well formed are dropped, not used.
    const bad = JSON.parse(JSON.stringify(p));
    bad.panes.s1.keys = { win32: 1 };
    expect(parseTearOff(JSON.stringify(bad))!.panes.s1.keys).toBeUndefined();
  });

  it("carries a pane's zoom (Ctrl+wheel, the font size keys): its new window draws it at the same size", () => {
    const leaf = {
      paneId: 'p9', sessionId: 'zoom-session', fontOffset: 3,
      serializer: { serialize: () => 'buffer' }, lineFeed: { exportState: () => [] }, protocol: { userConsent: () => null, heldOutput: () => null },
    };
    expect(carryPane(leaf).fontOffset).toBe(3);
    expect(carryPane({ ...leaf, fontOffset: 0 }).fontOffset).toBeUndefined();
    const p = payload();
    p.panes.s1.fontOffset = -2;
    expect(carriedOptions(parseTearOff(JSON.stringify(p))!.panes.s1).carriedFontOffset).toBe(-2);
    expect(carriedOptions(parseTearOff(JSON.stringify(payload()))!.panes.s1).carriedFontOffset).toBeUndefined();
    // A placeholder keeps it too; one not well formed is dropped.
    expect(carriedOptions({ ...p.panes.s1, failed: { shell: null, error: 'x' } }).carriedFontOffset).toBe(-2);
    for (const bad of [1.5, '2', 1000]) {
      const q = JSON.parse(JSON.stringify(p));
      q.panes.s1.fontOffset = bad;
      expect(parseTearOff(JSON.stringify(q))!.panes.s1.fontOffset).toBeUndefined();
    }
  });

  it('marks a pane kept after a nonzero exit as exited, with its code and notice', () => {
    const leaf = {
      paneId: 'p9', sessionId: 'exited-session',
      serializer: { serialize: () => 'buffer' }, lineFeed: { exportState: () => [still] }, protocol: { userConsent: () => 'n' as const, heldOutput: () => null },
    };
    paneExited({ sessionId: leaf.sessionId, protocol: { processExited: () => {}, afterFeed: (fn: () => void) => fn() }, terminal: { write: (_d: string, cb?: () => void) => cb?.() }, stopReports: () => {} }, 5, () => {});
    expect(carryPane(leaf)).toEqual({ paneId: 'p9', scrollback: 'buffer', content: [still], consent: 'n', exited: { code: 5, notice: exitNotice(5) } });
  });
});

describe("a parked window's payload", () => {
  it('round-trips its tabs, in order, and the tab shown', () => {
    const parked = { version: 1 as const, tabs: [payload(), payload()], activeTab: 1 };
    expect(parseParked(JSON.stringify(parked))).toEqual(parked);
    expect(parkedSessions(parked).sort()).toEqual(['s1', 's1', 's2', 's2']);
  });

  it('that cannot be used is refused, and a tab shown out of range is the first', () => {
    expect(parseParked(null)).toBeNull();
    expect(parseParked('{not json')).toBeNull();
    expect(parseParked(JSON.stringify({ version: 1, tabs: [{ version: 1 }], activeTab: 0 }))).toBeNull();
    expect(parseParked(JSON.stringify({ version: 1, tabs: [payload()], activeTab: 5 }))!.activeTab).toBe(0);
  });
});

describe('a pane whose process exited', () => {
  it('is forgotten as exited once the pane is gone', () => {
    const leaf = fakeLeaf('gone-session');
    paneExited(leaf, 3, () => {});
    expect(hasExited('gone-session')).toBe(true);
    disposeLeafParts(leaf);
    expect(hasExited('gone-session')).toBe(false);
  });
});

describe('a carried pane, opened in its new window', () => {
  it('shows its buffer as it was, then takes its session\'s held and live output', () => {
    expect(leafStartup({ carriedScrollback: 'buf' })).toEqual({ write: ['buf'], startOutput: true });
  });

  it('is parsed at its old size first, when that came with it', () => {
    expect(leafStartup({ carriedScrollback: 'buf', carriedSize: { cols: 64, rows: 40 } })).toEqual({ write: ['buf'], startOutput: true, size: { cols: 64, rows: 40 } });
  });

  it('shows the same text, at the new size, as the pane it was would have after the same resize', async () => {
    const write = (t: Terminal, d: string) => new Promise<void>((r) => t.write(d, r));
    const text = (t: Terminal) => Array.from({ length: t.buffer.active.length }, (_, i) => t.buffer.active.getLine(i)!.translateToString(true)).join('\n').trimEnd();
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i} ${'x'.repeat(50)}`).join('\r\n') + '\r\nC:\\Users\\Sean>';
    const old = new Terminal({ cols: 64, rows: 10, allowProposedApi: true });
    const serializer = new SerializeAddon();
    old.loadAddon(serializer as never);
    await write(old, lines);
    const carried = serializeForMove(serializer)!;
    old.resize(45, 8);
    // Its new window: the old size, the buffer, then the new size, as a live pane resizes.
    const fresh = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    fresh.resize(64, 10);
    await write(fresh, carried);
    fresh.resize(45, 8);
    expect(text(fresh)).toEqual(text(old));
    expect([fresh.buffer.active.cursorX, fresh.buffer.active.cursorY]).toEqual([old.buffer.active.cursorX, old.buffer.active.cursorY]);
  });

  it('kept after a nonzero exit shows its buffer, notice included, and has no output to take', () => {
    expect(leafStartup({ carriedScrollback: 'buf\r\n[Process exited with code 2]', exited: { code: 2, notice: exitNotice(2) } }))
      .toEqual({ write: ['buf\r\n[Process exited with code 2]'], startOutput: false });
    // Its buffer could not be carried: the notice alone.
    expect(leafStartup({ exited: { code: 2, notice: exitNotice(2) } })).toEqual({ write: [exitNotice(2)], startOutput: false });
    // It exited behind the consent bar: the notice comes after the held output, once answered (createLeaf).
    expect(leafStartup({ carriedHeld: 'aGk=', exited: { code: 2, notice: exitNotice(2) } })).toEqual({ write: [], startOutput: false });
  });
});

describe('tearing off a tab', () => {
  let source: TabManager;
  let target: TabManager;

  beforeEach(() => {
    calls.length = 0;
    emitted.length = 0;
    opened.length = 0;
    offers.clear();
    offerFails = false;
    parkFails = false;
    retargetOk = true;
    kwinCursor = null;
    closeWindow.mockClear();
    installFakeTree();
    const { root, bar } = setUpPage();
    source = new TabManager(root, bar);
    const root2 = document.createElement('div');
    const bar2 = document.createElement('div');
    document.body.append(root2, bar2);
    target = new TabManager(root2, bar2);
    onRelease = (id) => source.routeHeld(id);
    releaseFails.clear();
  });

  async function threePaneTab(): Promise<FakeLeaf[]> {
    await source.createTab(null, 'cmd');
    await source.restoreTabs([{ shellName: 'pwsh', focusedPane: 'p2', root: rowLayout(3) }], 0, {}, false);
    const leaves = made.slice(1);
    leaves.forEach((leaf, i) => {
      leaf.history = `history ${i + 1}`;
      leaf.consent = i === 0 ? 'y' : null;
    });
    leaves[0].content = [still];
    return leaves;
  }

  const tabIds = (bar: HTMLElement | Document = document) => Array.from(bar.querySelectorAll<HTMLElement>('.titlebar-tab')).map((el) => el.dataset.tabId!);

  /** Tear off the pwsh tab and have it accepted at once by a window it was dropped on. */
  async function tearOffAccepted(): Promise<string> {
    const tearing = source.tearOffTab(tabIds()[1], 500, 300, { x: 0, y: 0 });
    await vi.waitFor(() => expect(emitted.find((e) => e.event === 'tab-drop')).toBeTruthy());
    const token = emitted.find((e) => e.event === 'tab-drop')!.payload.token as string;
    listeners.get('tab-drop-accepted')?.({ payload: { token } });
    await tearing;
    return token;
  }

  it('with three panes keeps all three shells, closing none', async () => {
    const leaves = await threePaneTab();
    await tearOffAccepted();
    expect(calls.filter((c) => c.cmd === 'close_session')).toEqual([]);
    const released = calls.filter((c) => c.cmd === 'release_session').map((c) => c.args!.sessionId);
    expect(released.sort()).toEqual(leaves.map((l) => l.sessionId).sort());
    // The offer comes after every session is held: no output falls between.
    const cmds = calls.map((c) => c.cmd);
    expect(cmds.lastIndexOf('release_session')).toBeLessThan(cmds.indexOf('offer_tab'));
    expect(source.tabCount).toBe(1);
    expect(opened).toEqual([]);
    // Its panes are gone from this window: each released what it held here, its session kept.
    for (const leaf of leaves) {
      expect(leaf.protocol.dispose).toHaveBeenCalledTimes(1);
      expect(leaf.terminal.dispose).toHaveBeenCalledTimes(1);
      expect(leaf.container.isConnected).toBe(false);
    }
  });

  describe('parking the whole window (a recycle, an app restart)', () => {
    it('releases every live session, each held before the park, and parks every tab in order with the tab shown', async () => {
      const leaves = await threePaneTab();
      source.switchTab(tabIds()[1]);
      expect(await source.parkWindow('win-1')).toBe(true);
      const released = calls.filter((c) => c.cmd === 'release_session').map((c) => c.args!.sessionId);
      expect(released).toHaveLength(4);
      const cmds = calls.map((c) => c.cmd);
      expect(cmds.lastIndexOf('release_session')).toBeLessThan(cmds.indexOf('park_window'));
      const parked = parseParked(offers.get('window:win-1')!.payload)!;
      expect(parked.tabs.map((t) => t.tab.shellName)).toEqual(['cmd', 'pwsh']);
      expect(parked.activeTab).toBe(1);
      expect(offers.get('window:win-1')!.sessions.sort()).toEqual([made[0].sessionId, ...leaves.map((l) => l.sessionId)].sort());
      // No shell ends, and the panes stay until the page goes.
      expect(calls.filter((c) => c.cmd === 'close_session')).toEqual([]);
      expect(source.tabCount).toBe(2);
    });

    it('comes back in the page that claims it: every tab, pane, session and buffer, the same tab shown', async () => {
      const leaves = await threePaneTab();
      source.switchTab(tabIds()[1]);
      await source.parkWindow('win-1');
      made.length = 0;
      const parked = await target.claimParked('win-1');
      expect(parked).not.toBeNull();
      target.openParked(parked!);
      expect(target.tabCount).toBe(2);
      expect(made.slice(1).map((l) => l.sessionId)).toEqual(leaves.map((l) => l.sessionId));
      expect(made.slice(1).map((l) => l.opts.carriedScrollback)).toEqual(['history 1', 'history 2', 'history 3']);
      expect(target.activeTab).toBe(target.tabIds()[1]);
      // Claimed once.
      expect(await target.claimParked('win-1')).toBeNull();
    });

    it('not recycled after all, takes its shells back: each pane takes what was held since', async () => {
      const leaves = await threePaneTab();
      await source.parkWindow('win-1');
      await source.unpark('win-1');
      expect(offers.has('window:win-1')).toBe(false);
      for (const leaf of leaves) expect(leaf.startOutput).toHaveBeenCalled();
    });

    it('that cannot be parked takes its sessions back', async () => {
      const leaves = await threePaneTab();
      parkFails = true;
      vi.spyOn(log, 'warn').mockImplementation(() => {});
      expect(await source.parkWindow('win-1')).toBe(false);
      const adopted = calls.filter((c) => c.cmd === 'adopt_session').map((c) => c.args!.sessionId);
      expect(adopted).toEqual(expect.arrayContaining(leaves.map((l) => l.sessionId)));
    });

    it("checkpoints every tab with each live pane's place, carrying again only panes with output since", async () => {
      const leaves = await threePaneTab();
      leaves[0].outputPlace = () => ({ epoch: 7, parsed: 123 });
      expect(await source.checkpointWindow('win-1')).toBe(true);
      const first = calls.filter((c) => c.cmd === 'checkpoint_window').pop()!.args!;
      expect(first.windowId).toBe('win-1');
      const parked = parseParked(first.payload as string)!;
      expect(parked.tabs).toHaveLength(2);
      expect(parked.tabs[1].panes[leaves[0].sessionId].scrollback).toBe('history 1');
      expect(first.places).toContainEqual({ sessionId: leaves[0].sessionId, epoch: 7, parsed: 123 });
      // No release: nothing is held, the panes keep their output.
      expect(calls.filter((c) => c.cmd === 'release_session')).toEqual([]);
      // Unchanged since: carried as it was, at the place it was then.
      leaves[0].history = 'changed but not marked';
      leaves[0].outputPlace = () => ({ epoch: 7, parsed: 999 });
      await source.checkpointWindow('win-1');
      const second = calls.filter((c) => c.cmd === 'checkpoint_window').pop()!.args!;
      expect(parseParked(second.payload as string)!.tabs[1].panes[leaves[0].sessionId].scrollback).toBe('history 1');
      expect(second.places).toContainEqual({ sessionId: leaves[0].sessionId, epoch: 7, parsed: 123 });
      // With output since, carried again, at its place now.
      leaves[0].outputSinceCheckpoint = true;
      await source.checkpointWindow('win-1');
      const third = calls.filter((c) => c.cmd === 'checkpoint_window').pop()!.args!;
      expect(parseParked(third.payload as string)!.tabs[1].panes[leaves[0].sessionId].scrollback).toBe('changed but not marked');
      expect(third.places).toContainEqual({ sessionId: leaves[0].sessionId, epoch: 7, parsed: 999 });
    });

    it('whose payload cannot be read ends the sessions the page adopted', async () => {
      offers.set('window:win-9', { payload: '{not json', sessions: ['x1'] });
      vi.spyOn(log, 'warn').mockImplementation(() => {});
      expect(await target.claimParked('win-9')).toBeNull();
      expect(calls.filter((c) => c.cmd === 'close_session').map((c) => c.args!.sessionId)).toEqual(['x1']);
    });
  });

  it('closed instead, ends every pane: its parts released and its session closed', async () => {
    const leaves = await threePaneTab();
    await source.closeTab(tabIds()[1]);
    for (const leaf of leaves) {
      expect(leaf.protocol.dispose).toHaveBeenCalledTimes(1);
      expect(leaf.terminal.dispose).toHaveBeenCalledTimes(1);
      expect(leaf.container.isConnected).toBe(false);
    }
    const closed = calls.filter((c) => c.cmd === 'close_session').map((c) => c.args!.sessionId);
    expect(closed.sort()).toEqual(leaves.map((l) => l.sessionId).sort());
    expect(source.tabCount).toBe(1);
  });

  it('opens in the window that claims it with every pane: layout, session, history, content and consent', async () => {
    const leaves = await threePaneTab();
    const token = await tearOffAccepted();
    made.length = 0;
    expect(await target.adoptTab(token)).toBe(true);
    expect(target.tabCount).toBe(1);
    expect(built[built.length - 1].layout).toEqual(rowLayout(3));
    expect(made.map((l) => l.sessionId)).toEqual(leaves.map((l) => l.sessionId));
    expect(made.map((l) => l.opts.carriedScrollback)).toEqual(['history 1', 'history 2', 'history 3']);
    expect(made.map((l) => l.opts.consent)).toEqual(['y', null, null]);
    expect(made[0].restored).toEqual([[still]]);
    expect(made.map((l) => l.paneId)).toEqual(['p1', 'p2', 'p3']);
  });

  it('whose payload the claiming window cannot use ends the sessions it adopted', async () => {
    offers.set('bad', { payload: '{not json', sessions: ['x1', 'x2'] });
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    expect(await target.adoptTab('bad')).toBe(false);
    expect(warn).toHaveBeenCalledWith('tab', 'A claimed tab could not be read; ending its sessions');
    expect(target.tabCount).toBe(0);
    expect(calls.filter((c) => c.cmd === 'close_session').map((c) => c.args!.sessionId)).toEqual(['x1', 'x2']);
  });

  it('is taken by one window only: a second claim gets nothing and opens no tab', async () => {
    await threePaneTab();
    const token = await tearOffAccepted();
    expect(await target.adoptTab(token)).toBe(true);
    const other = new TabManager(document.createElement('div'), document.createElement('div'));
    expect(await other.adoptTab(token)).toBe(false);
    expect(other.tabCount).toBe(0);
  });

  it('keeps a pane whose process exited nonzero as exited, without a session to release', async () => {
    const leaves = await threePaneTab();
    paneExited(leaves[2], 7, () => {});
    leaves[2].history = 'history 3\r\n[Process exited with code 7]';
    const token = await tearOffAccepted();
    expect(calls.filter((c) => c.cmd === 'release_session').map((c) => c.args!.sessionId)).not.toContain(leaves[2].sessionId);
    const offered = calls.find((c) => c.cmd === 'offer_tab')!.args!;
    expect(offered.sessionIds).not.toContain(leaves[2].sessionId);
    made.length = 0;
    await target.adoptTab(token);
    expect(made[2].opts.exited).toEqual({ code: 7, notice: exitNotice(7) });
    expect(made[2].opts.carriedScrollback).toBe('history 3\r\n[Process exited with code 7]');
    expect(made[0].opts.exited).toBeUndefined();
    expect(hasExited(made[2].sessionId)).toBe(true);
  });

  it('dropped on no window opens one for it, which claims it by its token', async () => {
    await threePaneTab();
    await source.tearOffTab(tabIds()[1], 500, 300, { x: 0, y: 0 });
    const token = emitted.find((e) => e.event === 'tab-drop')!.payload.token as string;
    const retarget = calls.find((c) => c.cmd === 'retarget_tab')!.args!;
    expect(retarget.token).toBe(token);
    expect(opened).toHaveLength(1);
    expect(opened[0].label).toBe(retarget.target);
    expect(new URLSearchParams(opened[0].url.split('?')[1]).get('claim')).toBe(token);
  });

  it('dropped on no window under KWin opens one that KWin puts under the pointer, by the grab point', async () => {
    await threePaneTab();
    // KDE on Wayland: the event's screen point is the dragging window's own; KWin's pointer is the truth.
    kwinCursor = { x: 1500.4, y: 700 };
    await source.tearOffTab(tabIds()[1], 500, 300, { x: 40, y: 12 });
    const query = new URLSearchParams(opened[0].url.split('?')[1]);
    expect(query.get('kwinAt')).toBe('1460,688');
    expect(query.get('claim')).toBeTruthy();
  });

  it('dropped on no window without KWin opens one at the drop point, and no kwinAt', async () => {
    await threePaneTab();
    await source.tearOffTab(tabIds()[1], 500, 300, { x: 40, y: 12 });
    expect(new URLSearchParams(opened[0].url.split('?')[1]).get('kwinAt')).toBeNull();
  });

  it('claimed late by a busy window it was dropped on opens no second window', async () => {
    await threePaneTab();
    retargetOk = false;
    await source.tearOffTab(tabIds()[1], 500, 300, { x: 0, y: 0 });
    expect(calls.some((c) => c.cmd === 'retarget_tab')).toBe(true);
    expect(opened).toEqual([]);
  });

  it('that has no layout to offer stays in its window, its sessions taken back', async () => {
    const leaves = await threePaneTab();
    vi.spyOn(SplitViewTree.prototype, 'captureLayout').mockReturnValueOnce(null);
    await source.tearOffTab(tabIds()[1], 500, 300, { x: 0, y: 0 });
    expect(calls.some((c) => c.cmd === 'offer_tab')).toBe(false);
    expect(calls.filter((c) => c.cmd === 'adopt_session').map((c) => c.args!.sessionId).sort()).toEqual(leaves.map((l) => l.sessionId).sort());
    expect(source.tabCount).toBe(2);
  });

  it('that cannot be offered stays in its window, its sessions taken back', async () => {
    const leaves = await threePaneTab();
    offerFails = true;
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    await source.tearOffTab(tabIds()[1], 500, 300, { x: 0, y: 0 });
    expect(warn).toHaveBeenCalledWith('tab', 'Could not tear off the tab:', 'offer failed');
    expect(source.tabCount).toBe(2);
    expect(calls.filter((c) => c.cmd === 'adopt_session').map((c) => c.args!.sessionId).sort()).toEqual(leaves.map((l) => l.sessionId).sort());
    expect(calls.filter((c) => c.cmd === 'close_session')).toEqual([]);
    expect(emitted.some((e) => e.event === 'tab-drop')).toBe(false);
    // Each pane takes its output again, through a channel of its own, what was held first.
    await vi.waitFor(() => expect(leaves.every((l) => vi.mocked(l.startOutput).mock.calls.length === 1)).toBe(true));
  });

  describe("waits until each session's output before the hold has arrived", () => {
    const offered = () => calls.some((c) => c.cmd === 'offer_tab');

    it("before taking the panes' buffers", async () => {
      const leaves = await threePaneTab();
      onRelease = () => {};
      const tearing = source.tearOffTab(tabIds()[1], 500, 300, { x: 0, y: 0 });
      await vi.waitFor(() => expect(calls.filter((c) => c.cmd === 'release_session')).toHaveLength(3));
      await new Promise((r) => setTimeout(r, 50));
      expect(offered()).toBe(false);
      // Output that was on its way arrives, then each session's mark.
      source.routeHeld(leaves[0].sessionId);
      source.routeHeld(leaves[1].sessionId);
      await new Promise((r) => setTimeout(r, 20));
      expect(offered()).toBe(false);
      source.routeHeld(leaves[2].sessionId);
      await vi.waitFor(() => expect(offered()).toBe(true));
      listeners.get('tab-drop-accepted')?.({ payload: { token: emitted.find((e) => e.event === 'tab-drop')?.payload.token } });
      await tearing;
    });

    it('so an exit that came before the mark goes as an exit', async () => {
      const leaves = await threePaneTab();
      onRelease = (id) => {
        if (id === leaves[2].sessionId) {
          leaves[2].history = 'history 3\r\n[Process exited with code 4]';
          source.routeExit(id, 4);
        }
        source.routeHeld(id);
      };
      await tearOffAccepted();
      const offer = calls.find((c) => c.cmd === 'offer_tab')!.args!;
      expect(offer.sessionIds).not.toContain(leaves[2].sessionId);
      const payload = JSON.parse(offer.payload as string);
      expect(payload.panes[leaves[2].sessionId].exited).toEqual({ code: 4, notice: exitNotice(4) });
    });

    it('except one whose session is already gone, which goes as exited without waiting', async () => {
      const leaves = await threePaneTab();
      releaseFails.add(leaves[1].sessionId);
      // Not timed: the wait for its mark is far longer than the test may run (vitest's 5 s), so a tear-off
      // that waited for it would never finish here; and the wait's own warning, which only its running out
      // logs, is never logged.
      source.heldWaitMs = 10 * 60_000;
      const warn = vi.spyOn(log, 'warn');
      await tearOffAccepted();
      expect(warn.mock.calls.filter((c) => String(c[1]).startsWith('No held mark'))).toEqual([]);
      warn.mockRestore();
      const offer = calls.find((c) => c.cmd === 'offer_tab')!.args!;
      expect(offer.sessionIds).not.toContain(leaves[1].sessionId);
      expect(JSON.parse(offer.payload as string).panes[leaves[1].sessionId].exited).toEqual({ code: null, notice: exitNotice(null) });
    });

    it('or, if a mark does not come, goes on after a while and says so', async () => {
      await threePaneTab();
      onRelease = () => {};
      source.heldWaitMs = 30;
      const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
      await tearOffAccepted();
      expect(offered()).toBe(true);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });
});
