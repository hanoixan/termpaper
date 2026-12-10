/**
 * Alternate scroll (vendored xterm, patch 33): a wheel over the alternate screen, which has no scrollback, is
 * made into arrow keys for a program that does not read the mouse (less, man), as Windows Terminal, VTE, kitty,
 * Alacritty and Ghostty do. Not for tmux with its default `mouse off`: it turns the mouse off at its start, and
 * it hands every key on to its pane, where a shell at its prompt walked its history and a command reading the
 * terminal line by line had the keys echoed as `^[[A` / `^[OA`. DECSET/DECRST 1007 turn it on and off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { wheelSendsArrows } from 'browser/input/AlternateScroll';

/** What tmux 3.2a writes as it starts (TERM=xterm-256color, `mouse off`), captured from a pty. */
const TMUX_START = '\x1b[?1049h\x1b[22;0;0t\x1b[?1h\x1b=\x1b[H\x1b[2J\x1b[?12l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1005l';
/** ... and as it exits. */
const TMUX_EXIT = '\x1b[1;0r\x1b(B\x1b[m\x1b[?1l\x1b>\x1b[H\x1b[2J\x1b[?12l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1005l\x1b[?7727l\x1b[?1004l\x1b[?1049l\x1b[23;0;0t[exited]\r\n';
/** What less writes as it starts. */
const LESS_START = '\x1b[?1049h\x1b[22;0;0t\x1b[?1h\x1b=\r';

describe('alternate scroll: the wheel as arrow keys (vendored xterm, patch 33)', () => {
  const opened: Terminal[] = [];
  afterEach(() => {
    for (const t of opened.splice(0)) {
      t.element?.parentElement?.remove();
      t.dispose();
    }
    vi.unstubAllGlobals();
  });

  /** A terminal whose rows measure 20 px (so a 100 px wheel is five lines), and what it sends. */
  function terminal(scrollback = 1000): { term: Terminal; sent: string[]; write(data: string): Promise<void>; wheel(deltaY?: number): string } {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    const term = new Terminal({ cols: 20, rows: 4, scrollback });
    const host = document.createElement('div');
    document.body.append(host);
    term.open(host);
    opened.push(term);
    (term as unknown as { _core: { viewport: { _currentRowHeight: number } } })._core.viewport._currentRowHeight = 20;
    const sent: string[] = [];
    term.onData((d) => sent.push(d));
    return {
      term,
      sent,
      write: (data) => new Promise((resolve) => term.write(data, resolve)),
      wheel: (deltaY = -100) => {
        const before = sent.length;
        term.element!.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode: 0, bubbles: true, cancelable: true }));
        return sent.slice(before).join('');
      },
    };
  }

  it('the shell on the normal screen: the wheel scrolls the view and sends nothing', async () => {
    const t = terminal();
    await t.write('$ ');
    expect(t.wheel()).toBe('');
  });

  it('less: arrow keys, in the cursor key mode it asked for', async () => {
    const t = terminal();
    await t.write(LESS_START);
    expect(t.wheel(-100)).toBe('\x1bOA'.repeat(5));
    expect(t.wheel(100)).toBe('\x1bOB'.repeat(5));
    await t.write('\x1b[?1l');
    expect(t.wheel(-100)).toBe('\x1b[A'.repeat(5));
  });

  it('tmux with mouse off: nothing, at its prompt or with a command running in its pane', async () => {
    const t = terminal();
    await t.write(TMUX_START);
    expect(t.term.buffer.active.type).toBe('alternate');
    expect(t.wheel(-100)).toBe('');
    expect(t.wheel(100)).toBe('');
    // tmux passes its pane's bracketed paste on (readline's at the prompt, off while a command runs): no matter.
    await t.write('\x1b[?2004h');
    expect(t.wheel()).toBe('');
    await t.write('\x1b[?2004l');
    expect(t.wheel()).toBe('');
  });

  it('tmux with mouse on: its mouse modes are on, so the wheel goes to it as reports (jsdom lays out no cells to report)', async () => {
    const t = terminal();
    await t.write(TMUX_START + '\x1b[?1006h\x1b[?1000h\x1b[?1002h');
    expect(t.term.modes.mouseTrackingMode).toBe('drag');
  });

  it('after tmux exits, the next pager scrolls by the wheel again', async () => {
    const t = terminal();
    await t.write(TMUX_START);
    await t.write(TMUX_EXIT);
    expect(t.term.buffer.active.type).toBe('normal');
    expect(t.wheel()).toBe('');
    await t.write(LESS_START);
    expect(t.wheel()).toBe('\x1bOA'.repeat(5));
  });

  it('a mouse turned off on the normal screen (a shell, a reset) declines nothing', async () => {
    const t = terminal();
    await t.write('\x1b[?1000l\x1b[?1002l\x1b[?1003l' + LESS_START);
    expect(t.wheel()).toBe('\x1bOA'.repeat(5));
  });

  it('a program that reads the mouse, then turns it off on the alternate screen: nothing after', async () => {
    const t = terminal();
    await t.write(LESS_START + '\x1b[?1000h\x1b[?1006h');
    expect(t.term.modes.mouseTrackingMode).toBe('vt200');
    await t.write('\x1b[?1000l\x1b[?1006l');
    expect(t.wheel()).toBe('');
  });

  it('DECSET 1007 asks for the arrow keys, even after the mouse was turned off; DECRST 1007 turns them off', async () => {
    const t = terminal();
    await t.write(TMUX_START + '\x1b[?1007h');
    expect(t.wheel()).toBe('\x1bOA'.repeat(5));
    await t.write('\x1b[?1007l');
    expect(t.wheel()).toBe('');
    // Off stays off for the next program, as in xterm, until it is set again (or the terminal is reset).
    await t.write('\x1b[?1049l' + LESS_START);
    expect(t.wheel()).toBe('');
    await t.write('\x1b[?1007h');
    expect(t.wheel()).toBe('\x1bOA'.repeat(5));
  });

  it('DECRQM reports 1007: set by default, reset once turned off', async () => {
    const t = terminal();
    await t.write('\x1b[?1007$p');
    expect(t.sent[t.sent.length - 1]).toBe('\x1b[?1007;1$y');
    await t.write('\x1b[?1007l\x1b[?1007$p');
    expect(t.sent[t.sent.length - 1]).toBe('\x1b[?1007;2$y');
  });

  it('a terminal without scrollback (a mini split strip) on the normal screen: arrow keys, as before', async () => {
    const t = terminal(0);
    expect(t.wheel()).toBe('\x1b[A'.repeat(5));
  });

  it('the decision itself', () => {
    expect(wheelSendsArrows({ hasScrollback: true, alternateScroll: true, mouseDeclined: false })).toBe(false);
    expect(wheelSendsArrows({ hasScrollback: false, alternateScroll: true, mouseDeclined: false })).toBe(true);
    expect(wheelSendsArrows({ hasScrollback: false, alternateScroll: true, mouseDeclined: true })).toBe(false);
    expect(wheelSendsArrows({ hasScrollback: false, alternateScroll: false, mouseDeclined: false })).toBe(false);
  });
});
