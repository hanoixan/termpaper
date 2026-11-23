import { describe, it, expect, vi } from 'vitest';
import { Terminal } from '@xterm/headless';
import { OSC52_MAX_BYTES, parseOsc52, wireOsc52 } from '../src/osc52';
import { log } from '../src/log';

const b64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

describe('parseOsc52', () => {
  it('sets the clipboard from base64 text, UTF-8 included', () => {
    expect(parseOsc52(`c;${b64('héllo 中 😀')}`, false)).toEqual({ kind: 'set', text: 'héllo 中 😀', clipboard: true, primary: false });
    // No selection named is the clipboard (xterm's s 0).
    expect(parseOsc52(`;${b64('x')}`, true)).toEqual({ kind: 'set', text: 'x', clipboard: true, primary: false });
  });

  it('refuses a read: the clipboard is never handed to a program', () => {
    expect(parseOsc52('c;?', false)).toEqual({ kind: 'read' });
    expect(parseOsc52('p;?', true)).toEqual({ kind: 'read' });
  });

  it('on Linux, p is the primary selection, c the clipboard, both when both are named', () => {
    expect(parseOsc52(`p;${b64('a')}`, true)).toMatchObject({ clipboard: false, primary: true });
    expect(parseOsc52(`pc;${b64('a')}`, true)).toMatchObject({ clipboard: true, primary: true });
    expect(parseOsc52(`s0;${b64('a')}`, true)).toMatchObject({ clipboard: true, primary: false });
  });

  it('elsewhere, with no primary selection, every target is the clipboard', () => {
    expect(parseOsc52(`p;${b64('a')}`, false)).toMatchObject({ clipboard: true, primary: false });
  });

  it('sets nothing past the size limit, nor from text that is not base64, nor for an unknown selection', () => {
    expect(parseOsc52(`c;${'A'.repeat(Math.ceil(OSC52_MAX_BYTES / 3) * 4 + 8)}`, false)).toMatchObject({ kind: 'refused' });
    expect(parseOsc52(`c;${b64('x'.repeat(OSC52_MAX_BYTES + 1))}`, false)).toMatchObject({ kind: 'refused' });
    expect(parseOsc52(`c;${b64('x'.repeat(OSC52_MAX_BYTES))}`, false)).toMatchObject({ kind: 'set' });
    expect(parseOsc52('c;not base64!', false)).toMatchObject({ kind: 'refused', why: 'not base64' });
    expect(parseOsc52(`z;${b64('a')}`, false)).toMatchObject({ kind: 'refused' });
    expect(parseOsc52('c', false)).toMatchObject({ kind: 'refused' });
  });
});

describe('wireOsc52', () => {
  const write = (t: Terminal, data: string) => new Promise<void>((resolve) => t.write(data, resolve));

  it('sends what a program sets to the clipboard, and to the primary selection where there is one', async () => {
    const t = new Terminal({ allowProposedApi: true });
    const clipboard = vi.fn();
    const primary = vi.fn();
    const wired = wireOsc52(t, { allowed: () => true, clipboard, primary, hasPrimary: () => true });
    await write(t, `\x1b]52;c;${b64('to the clipboard')}\x07\x1b]52;p;${b64('to the primary')}\x1b\\`);
    expect(clipboard.mock.calls).toEqual([['to the clipboard']]);
    expect(primary.mock.calls).toEqual([['to the primary']]);
    wired.dispose();
    await write(t, `\x1b]52;c;${b64('after')}\x07`);
    expect(clipboard).toHaveBeenCalledTimes(1);
  });

  it('answers a read with nothing, and says so in the log', async () => {
    const t = new Terminal({ allowProposedApi: true });
    const replies: string[] = [];
    t.onData((d) => replies.push(d));
    const clipboard = vi.fn();
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    wireOsc52(t, { allowed: () => true, clipboard, primary: vi.fn(), hasPrimary: () => false });
    await write(t, '\x1b]52;c;?\x07');
    expect(replies).toEqual([]);
    expect(clipboard).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('clipboard', expect.stringContaining('refused'));
    warn.mockRestore();
  });
});

describe('wireOsc52 with Settings\' "Programs may set the clipboard" off', () => {
  it('sets nothing, and says so in the log once', async () => {
    const t = new Terminal({ allowProposedApi: true });
    const clipboard = vi.fn();
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    wireOsc52(t, { allowed: () => false, clipboard, primary: vi.fn(), hasPrimary: () => false });
    await new Promise<void>((r) => t.write(`\x1b]52;c;${btoa('a')}\x07\x1b]52;c;${btoa('b')}\x07`, r));
    expect(clipboard).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('clipboard', expect.stringContaining('Programs may set the clipboard'));
    warn.mockRestore();
  });
});
