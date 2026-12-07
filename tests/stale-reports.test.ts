/**
 * Mouse and focus reports a program left on: a program that reads the mouse (tmux, vim, htop, less --mouse)
 * and ends without turning its reports off (killed, crashed, its ssh connection dropped) left them on in the
 * pane's terminal, and every mouse move over the pane then went to the shell as `ESC [ < 35 ; x ; y M`,
 * which the shell showed as text, until the pane was restarted. They stop when the shell has the keyboard
 * again (its prompt mark, its process group back in the foreground) and when the pane's process exits.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ViewLeaf, SplitViewCallbacks } from '../src/split-view';

let nextSession = 0;
const channels = vi.hoisted(() => new Map<string, { onmessage: ((m: unknown) => void) | null }>());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: { sessionId?: string; output?: { onmessage: ((m: unknown) => void) | null } }) => {
    if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
    if (cmd === 'start_session_output' && args?.sessionId && args.output) channels.set(args.sessionId, args.output);
    if (cmd === 'write_to_pty') return { accepted: 1e9, done: 1e9 };
    if (cmd === 'pty_input_progress') return { accepted: 1e9, done: 1e9 };
    return null;
  }),
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));

import { SplitViewTree } from '../src/split-view';
import { paneExited, forgetExited } from '../src/process-exit';

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const callbacks = (): SplitViewCallbacks => ({
  onLeafCreated: () => {}, onLeafRemoved: () => {}, onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
  onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
});

/** What a program that reads the mouse turns on: any-motion tracking, SGR coordinates, focus reports. */
const MOUSE_ON = '\x1b[?1003h\x1b[?1006h\x1b[?1004h';

interface MouseService { triggerMouseEvent(e: object): boolean }
/** The mouse moved over the pane's cell (col, row), as xterm's own mouse listener reports it. */
function moveMouse(leaf: ViewLeaf): boolean {
  const mouse = (leaf.terminal as unknown as { _core: { coreMouseService: MouseService } })._core.coreMouseService;
  return mouse.triggerMouseEvent({ col: 4, row: 2, x: 0, y: 0, button: 3 /* NONE */, action: 32 /* MOVE */, ctrl: false, alt: false, shift: false });
}

describe('mouse and focus reports a program left on', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  });

  async function pane() {
    const { invoke } = await import('@tauri-apps/api/core');
    const calls = vi.mocked(invoke).mock.calls;
    calls.length = 0;
    const root = document.createElement('div');
    document.body.appendChild(root);
    const tree = new SplitViewTree(root, callbacks());
    const sessionId = `stale-${++nextSession}`;
    const leaf = tree.createLeaf(sessionId, root, null);
    await vi.waitFor(() => expect(channels.has(sessionId)).toBe(true));
    const channel = channels.get(sessionId)!;
    /** Output from the pane's session, parsed. */
    const output = async (text: string) => {
      channel.onmessage!(new TextEncoder().encode(text));
      await new Promise<void>((resolve) => leaf.terminal.write('', resolve));
    };
    const message = async (m: object) => {
      channel.onmessage!(m);
      await new Promise<void>((resolve) => leaf.terminal.write('', resolve));
      await new Promise<void>((resolve) => leaf.terminal.write('', resolve));
    };
    /** What the pane wrote to its PTY, as text. */
    const written = () => calls.filter(([cmd]) => cmd === 'write_to_pty').map(([, data]) => new TextDecoder().decode(data as Uint8Array)).join('');
    const done = () => {
      tree.dispose();
      root.remove();
      forgetExited(sessionId);
    };
    return { leaf, output, message, written, calls, done };
  }

  it('reach the shell while the program runs', async () => {
    const p = await pane();
    await p.output(MOUSE_ON);
    expect(moveMouse(p.leaf)).toBe(true);
    await vi.waitFor(() => expect(p.written()).toContain('\x1b[<35;5;3M'));
    p.done();
  });

  it("stop at the shell's prompt mark, on either screen; the screen's text stays", async () => {
    for (const screen of ['', '\x1b[?1049h']) {
      const p = await pane();
      // tmux on the alternate screen, its ssh connection dropped: the shell's prompt comes over what it left.
      await p.output(`${screen}${MOUSE_ON}left by tmux\r\n`);
      await p.output('\x1b]133;A\x07$ ');
      expect(p.leaf.terminal.modes.mouseTrackingMode).toBe('none');
      expect(p.leaf.terminal.modes.sendFocusMode).toBe(false);
      expect(moveMouse(p.leaf)).toBe(false);
      await new Promise((r) => setTimeout(r, 20));
      expect(p.written()).not.toContain('\x1b[<');
      expect(p.leaf.terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('left by tmux');
      p.done();
    }
  });

  it("stop in the mini split's terminal too, which the pane's modes were copied to as it opened", async () => {
    const p = await pane();
    // The strip parses the same output after the pane's terminal: its reset waits for what it has been given.
    const parsed: (() => void)[] = [];
    const strip = { resetReportModes: vi.fn(), write: vi.fn((_d: string, done: () => void) => { parsed.push(done); }) };
    Object.defineProperty(p.leaf.miniSplit, 'terminal', { get: () => strip });
    await p.output(`${MOUSE_ON}\x1b]133;A\x07`);
    expect(strip.resetReportModes).not.toHaveBeenCalled();
    parsed.forEach((done) => done());
    expect(strip.resetReportModes).toHaveBeenCalledTimes(1);
    p.done();
  });

  it("stop at PowerShell's folder report (its prompt, pty.rs's wrapper)", async () => {
    const p = await pane();
    await p.output(MOUSE_ON);
    await p.output('\x1b]9;9;C:\\work\x07');
    expect(p.leaf.terminal.modes.mouseTrackingMode).toBe('none');
    p.done();
  });

  it("stop when the shell's own process group is back in the foreground, on either screen", async () => {
    const p = await pane();
    await p.message({ foreground: 7, shell: false });
    await p.output(`\x1b[?1049h${MOUSE_ON}`);
    // Another program's group: its reports stay.
    await p.message({ foreground: 8, shell: false });
    expect(p.leaf.terminal.modes.mouseTrackingMode).toBe('any');
    await p.message({ foreground: 1, shell: true });
    expect(p.leaf.terminal.modes.mouseTrackingMode).toBe('none');
    expect(p.leaf.terminal.modes.sendFocusMode).toBe(false);
    p.done();
  });

  it('a program that asks for them after the mark keeps them (a shell that reads the mouse itself)', async () => {
    const p = await pane();
    await p.output(`\x1b]133;A\x07$ ${MOUSE_ON}`);
    expect(p.leaf.terminal.modes.mouseTrackingMode).toBe('any');
    expect(p.leaf.terminal.modes.sendFocusMode).toBe(true);
    p.done();
  });

  it("stop when the pane's process exits; the pane keeps its text, the exit notice after it", async () => {
    const p = await pane();
    await p.output(`${MOUSE_ON}last words`);
    paneExited(p.leaf, 1, () => {});
    await new Promise<void>((resolve) => p.leaf.terminal.write('', resolve));
    await new Promise<void>((resolve) => p.leaf.terminal.write('', resolve));
    expect(p.leaf.terminal.modes.mouseTrackingMode).toBe('none');
    expect(p.leaf.terminal.modes.sendFocusMode).toBe(false);
    const text = [0, 1, 2].map((y) => p.leaf.terminal.buffer.active.getLine(y)?.translateToString(true)).join('\n');
    expect(text).toBe('last words\n[Process exited with code 1]\n');
    p.done();
  });
});
