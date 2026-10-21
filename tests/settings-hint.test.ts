import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';

describe('Always allow content from programs (RFC 11)', () => {
  it('says under the checkbox what turning it on lets output do', () => {
    const panel = new SettingsPanel(vi.fn());
    const label = [...panel.element.querySelectorAll('span')].find((s) => s.textContent === 'Always allow content from programs')!;
    const hint = label.closest('div')!.nextElementSibling as HTMLElement;
    expect(hint.textContent).toMatch(/cat/);
    expect(hint.textContent).toMatch(/SSH/);
    expect(hint.textContent).toMatch(/scripts/);
  });
});
