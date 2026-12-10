/** Settings' Default shell list when the shells files change twice in quick succession. */
import { describe, expect, it, vi } from 'vitest';

type Pending = { resolve: (shells: unknown) => void };
const listings: Pending[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === 'list_shells') return new Promise((resolve) => listings.push({ resolve }));
    return Promise.resolve([]);
  }),
}));

import { SettingsPanel } from '../src/settings-panel';
import { shellsChanged } from '../src/shell-picker';

const shell = (name: string) => ({ id: name, name, path: `${name}.exe`, command: `${name}.exe` });

describe("Settings' Default shell list", () => {
  it('keeps the newest listing when an older one settles after it', async () => {
    shellsChanged();
    const panel = new SettingsPanel(vi.fn());
    const select = panel.element.querySelector<HTMLSelectElement>('select[data-setting="defaultShell"]')!;
    await vi.waitFor(() => expect(listings.length).toBeGreaterThan(0));
    // The shells file saved again before the first listing came back.
    shellsChanged();
    await vi.waitFor(() => expect(listings.length).toBe(2));
    listings[1]!.resolve([shell('new')]);
    await vi.waitFor(() => expect([...select.options].map((o) => o.textContent)).toContain('new'));
    listings[0]!.resolve([shell('old')]);
    await new Promise((r) => setTimeout(r, 0));
    const names = [...select.options].map((o) => o.textContent);
    expect(names).toContain('new');
    expect(names).not.toContain('old');
  });
});
