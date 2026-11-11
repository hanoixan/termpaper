import { describe, it, expect, vi, beforeEach } from 'vitest';

let readResult: () => Promise<string> = async () => '{}';
const writes: string[] = [];
const invoke = vi.fn(async (cmd: string, args?: { data?: string }): Promise<unknown> => {
  if (cmd === 'read_settings') return readResult();
  if (cmd === 'write_settings') writes.push(args!.data!);
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { data?: string }) => invoke(cmd, args) }));

import { getSettings, loadSettings, reloadSettings, saveSettings, updateSetting } from '../src/settings';

describe('settings.json changed on disk, read again', () => {
  beforeEach(async () => {
    // The tests before's writes are past waiting for (ECHO_MS).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
    writes.length = 0;
    readResult = async () => '{}';
    await loadSettings();
  });

  it('an echo of this window\'s own older write does not undo a newer change made here', async () => {
    updateSetting('miniSplitRows', 4);
    await saveSettings();
    const older = writes[writes.length - 1]!;
    // A newer change here, then the file's change for the older write is told late: read back as it was.
    updateSetting('miniSplitRows', 0);
    readResult = async () => older;
    await reloadSettings();
    expect(getSettings().miniSplitRows).toBe(0);
  });

  it('a change from elsewhere back to one of this window\'s past writes is taken once its echoes are in', async () => {
    updateSetting('miniSplitRows', 4);
    await saveSettings();
    const on = writes[writes.length - 1]!;
    updateSetting('miniSplitRows', 0);
    await saveSettings();
    const off = writes[writes.length - 1]!;
    // Both writes' echoes.
    readResult = async () => on;
    await reloadSettings();
    readResult = async () => off;
    await reloadSettings();
    expect(getSettings().miniSplitRows).toBe(0);
    // Another window (or a hand edit) puts it back as the first write had it: a change, taken.
    readResult = async () => on;
    await reloadSettings();
    expect(getSettings().miniSplitRows).toBe(4);
  });

  it('a later write\'s echo ends the earlier ones it came after', async () => {
    updateSetting('miniSplitRows', 4);
    await saveSettings();
    const on = writes[writes.length - 1]!;
    updateSetting('miniSplitRows', 0);
    await saveSettings();
    const off = writes[writes.length - 1]!;
    // One change told for both writes: the file as the last left it.
    readResult = async () => off;
    await reloadSettings();
    readResult = async () => on;
    await reloadSettings();
    expect(getSettings().miniSplitRows).toBe(4);
  });

  it('a change from elsewhere (another window, a hand edit) is taken', async () => {
    updateSetting('miniSplitRows', 4);
    await saveSettings();
    readResult = async () => JSON.stringify({ ...JSON.parse(writes[writes.length - 1]!), miniSplitRows: 9 });
    await reloadSettings();
    expect(getSettings().miniSplitRows).toBe(9);
  });
});
