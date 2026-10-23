import { describe, it, expect, vi } from 'vitest';

let readResult: () => Promise<string> = async () => '{}';
const writes: string[] = [];
const invoke = vi.fn(async (cmd: string, args?: { data?: string }): Promise<unknown> => {
  if (cmd === 'read_settings') return readResult();
  if (cmd === 'write_settings') writes.push(args!.data!);
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { data?: string }) => invoke(cmd, args) }));

import { getSettings, loadSettings, reloadSettings, saveSettings, updateSetting } from '../src/settings';
import { log } from '../src/log';

describe('settings that could not be read', () => {
  it('are logged, and the defaults in use are never written over settings.json until a read succeeds', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    readResult = async () => { throw new Error('Access is denied. (os error 5)'); };
    await loadSettings();
    expect(warn).toHaveBeenCalledWith('settings', expect.stringContaining('not saved until it can be read'), new Error('Access is denied. (os error 5)'));
    updateSetting('fontSize', 21);
    await saveSettings();
    expect(getSettings().fontSize).toBe(21); // the window still takes the change
    expect(writes).toEqual([]);

    // Readable again (settings.json changed on disk): saving resumes, from what was read.
    readResult = async () => JSON.stringify({ fontSize: 12 });
    await reloadSettings();
    expect(getSettings().fontSize).toBe(12);
    updateSetting('fontSize', 13);
    await saveSettings();
    expect(writes.length).toBeGreaterThan(0);
    expect(JSON.parse(writes[writes.length - 1]).fontSize).toBe(13);
  });

  it('says once that a settings.json that does not parse was ignored, and keeps what is in use', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    readResult = async () => JSON.stringify({ fontSize: 12 });
    await loadSettings();
    readResult = async () => '{ "fontSize": 1';
    await reloadSettings();
    await reloadSettings();
    expect(getSettings().fontSize).toBe(12);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][1]).toContain('does not parse');
  });
});
