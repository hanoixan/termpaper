import { describe, it, expect, vi, beforeEach } from 'vitest';

let readResult: () => Promise<string> = async () => '{}';
const writes: string[] = [];
const calls: string[] = [];
const invoke = vi.fn(async (cmd: string, args?: { data?: string }): Promise<unknown> => {
  calls.push(cmd);
  if (cmd === 'read_settings') return readResult();
  if (cmd === 'write_settings') writes.push(args!.data!);
  if (cmd === 'set_aside_settings') return 'settings.json.bad-1';
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { data?: string }) => invoke(cmd, args) }));

import {
  getSettings, loadSettings, onSettingsUnreadable, parseSettings, reloadSettings, replaceUnreadableSettings, saveSettings,
  settingsUnreadable, updateSetting,
} from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';
import { log } from '../src/log';

const lastWrite = () => JSON.parse(writes[writes.length - 1]);

describe('a settings.json that cannot be read', () => {
  beforeEach(async () => {
    writes.length = 0;
    calls.length = 0;
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    readResult = async () => '{}';
    await loadSettings();
  });

  it('at start: logged once, the defaults in use, and nothing written over it until a read succeeds', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    readResult = async () => { throw new Error('Access is denied. (os error 5)'); };
    await loadSettings();
    expect(settingsUnreadable()).toContain('Access is denied');
    expect(warn).toHaveBeenCalledOnce();
    updateSetting('fontSize', 21);
    await saveSettings();
    expect(getSettings().fontSize).toBe(21); // the window still takes the change
    expect(writes).toEqual([]);

    // Readable again (settings.json changed on disk): saving resumes, from what was read.
    readResult = async () => JSON.stringify({ fontSize: 12 });
    await reloadSettings();
    expect(settingsUnreadable()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2); // and once that it can be read again
    expect(getSettings().fontSize).toBe(12);
    updateSetting('fontSize', 13);
    await saveSettings();
    expect(lastWrite().fontSize).toBe(13);
  });

  it('in a window that read it before (a half-typed hand edit): that window stops writing too', async () => {
    readResult = async () => JSON.stringify({ fontSize: 12 });
    await loadSettings();
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    readResult = async () => '{ "fontSize": 1';
    await reloadSettings();
    await reloadSettings();
    expect(getSettings().fontSize).toBe(12);
    expect(settingsUnreadable()).toContain('does not parse');
    expect(warn).toHaveBeenCalledOnce();
    updateSetting('fontSize', 14);
    await saveSettings();
    expect(writes).toEqual([]);
  });

  it('"Replace it" sets the file aside (never deletes it), then saves the settings in use', async () => {
    readResult = async () => '[1, 2]';
    await loadSettings();
    updateSetting('fontSize', 19);
    const seen: (string | null)[] = [];
    const stop = onSettingsUnreadable((why) => seen.push(why));
    await replaceUnreadableSettings();
    stop();
    expect(calls.filter((c) => c === 'set_aside_settings' || c === 'write_settings')).toEqual(['set_aside_settings', 'write_settings']);
    expect(lastWrite().fontSize).toBe(19);
    expect(settingsUnreadable()).toBeNull();
    expect(seen).toEqual([null]);
  });

  it('reads a file that starts with a byte order mark', () => {
    expect(parseSettings('﻿{"fontSize": 17}').fontSize).toBe(17);
  });

  it('the Settings panel says so, in its own notice, with a button that replaces it; gone once it reads', async () => {
    const panel = new SettingsPanel(vi.fn());
    expect(panel.element.querySelector('.settings-unreadable')).toBeNull();
    readResult = async () => 'not json';
    await reloadSettings();
    const notice = panel.element.querySelector<HTMLElement>('.settings-unreadable')!;
    expect(notice.textContent).toContain('settings.json could not be read — changes here are not saved');
    notice.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(panel.element.querySelector('.settings-unreadable')).toBeNull());
    expect(calls).toContain('set_aside_settings');
  });
});
