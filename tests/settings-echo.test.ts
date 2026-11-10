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

  it('a change from elsewhere (another window, a hand edit) is taken', async () => {
    updateSetting('miniSplitRows', 4);
    await saveSettings();
    readResult = async () => JSON.stringify({ ...JSON.parse(writes[writes.length - 1]!), miniSplitRows: 9 });
    await reloadSettings();
    expect(getSettings().miniSplitRows).toBe(9);
  });
});
