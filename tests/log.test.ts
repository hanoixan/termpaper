// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));

import { log, MAX_MESSAGE_CHARS, describeError, errorKind, warnWith } from '../src/log';

describe('the frontend log', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(null);
  });

  it('sends a warning to the app log, and says it on the console in a dev build', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    log.warn('tab', 'Could not restore a tab:', new Error('gone'));
    expect(invoke).toHaveBeenCalledWith('log', { level: 'warn', source: 'tab', message: 'Could not restore a tab: Error: gone' });
    expect(warn).toHaveBeenCalledWith('[tab] Could not restore a tab: Error: gone');
  });

  it('sends an error as one', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    log.error('startup', 'no window');
    expect(invoke).toHaveBeenCalledWith('log', { level: 'error', source: 'startup', message: 'no window' });
    expect(error).toHaveBeenCalledWith('[startup] no window');
  });

  it('formats what it is given: strings as they are, errors by name and message, the rest as JSON', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    log.warn('x', 'a', 'session 3 is gone', 42, { code: 7 }, null, undefined, new TypeError('bad'));
    expect(invoke.mock.calls[0][1]).toMatchObject({ message: 'a session 3 is gone 42 {"code":7} null undefined TypeError: bad' });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(describeError(circular)).toBe('[object Object]');
    expect(describeError(Object.assign(new Error(''), { name: 'AbortError' }))).toBe('AbortError');
  });

  it('gives only the kind of a failure a program caused, never its message (which can quote what it sent)', () => {
    let parseError: unknown;
    try {
      JSON.parse('{"secret": oops}');
    } catch (e) {
      parseError = e;
    }
    expect(describeError(parseError)).toContain('oops');
    expect(errorKind(parseError)).toBe('SyntaxError');
    expect(errorKind(new DOMException('bad base64 text', 'InvalidCharacterError'))).toBe('InvalidCharacterError');
    expect(errorKind('a string a program wrote')).toBe('string');
    expect(errorKind(undefined)).toBe('undefined');
  });

  it('makes a catch handler that logs the failure as a warning', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    await Promise.reject(new Error('gone')).catch(warnWith('window', 'minimize failed:'));
    expect(warn).toHaveBeenCalledExactlyOnceWith('window', 'minimize failed:', new Error('gone'));
  });

  it('cuts a long message before sending it', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    log.warn('x', 'y'.repeat(MAX_MESSAGE_CHARS * 3));
    const message = (invoke.mock.calls[0][1] as { message: string }).message;
    expect(message.length).toBe(MAX_MESSAGE_CHARS + 1);
    expect(message.endsWith('…')).toBe(true);
  });

  it('never throws, and drops a failure to log quietly (it has nowhere else to go)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    invoke.mockRejectedValue('not the app\'s window');
    expect(() => log.warn('x', 'y')).not.toThrow();
    invoke.mockImplementation(() => { throw new Error('no Tauri'); });
    expect(() => log.warn('x', 'y')).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });
});
