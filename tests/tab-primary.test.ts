import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { tearOffSession } from '../src/tab-manager';

describe('the session a torn-off tab takes', () => {
  it('is the one the tab is keyed by while its pane is there', () => {
    expect(tearOffSession('s1', ['s1', 's2'])).toBe('s1');
  });

  it('is its first pane\'s once the pane it was keyed by is gone', () => {
    // A restored placeholder replaced by the default shell (Enter), or a split's first pane closed.
    expect(tearOffSession('failed-x', ['s9'])).toBe('s9');
    expect(tearOffSession('s1', ['s2', 's3'])).toBe('s2');
  });

  it('is none for a tab with no pane', () => {
    expect(tearOffSession('s1', [])).toBeNull();
  });
});
