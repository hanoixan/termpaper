import { describe, it, expect, vi } from 'vitest';

/** write_settings calls waiting for the disk, in order. */
const writes: { data: string; done: () => void }[] = [];
const invoke = vi.fn((cmd: string, args?: { data?: string }): Promise<unknown> => {
  if (cmd === 'write_settings') return new Promise<void>((done) => writes.push({ data: args!.data!, done }));
  return Promise.resolve(null);
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { data?: string }) => invoke(cmd, args) }));

import { saveSettings, updateSetting } from '../src/settings';

describe('saving settings', () => {
  it('writes one save after another, so the file ends with the latest', async () => {
    // A slider dragged: settings change faster than the disk takes them.
    updateSetting('fontSize', 15);
    updateSetting('fontSize', 16);
    const last = saveSettings();
    await Promise.resolve();
    expect(writes.length).toBe(1);
    writes[0].done();
    await vi.waitFor(() => expect(writes.length).toBe(2));
    writes[1].done();
    await vi.waitFor(() => expect(writes.length).toBe(3));
    writes[2].done();
    await last;
    expect(JSON.parse(writes[2].data).fontSize).toBe(16);
  });
});
