import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { paneHistory } from '../src/split-view-types';

const serializer = (text: string) => ({ serialize: vi.fn(() => text) });

describe('the history saved for a pane', () => {
  it('is its buffer', () => {
    const s = serializer('$ dir\r\n');
    expect(paneHistory({ serializer: s })).toBe('$ dir\r\n');
    expect(s.serialize).toHaveBeenCalledWith({ scrollback: 10000, excludeModes: true, excludeAltBuffer: true });
  });

  it('for a placeholder is what it was restored with, without its "Could not start" notice', () => {
    // Its shell is retried at every start: notices would pile up, one per start.
    const s = serializer('old history\r\nCould not start zsh: gone\r\n');
    expect(paneHistory({ serializer: s, keptScrollback: 'old history' })).toBe('old history');
    expect(s.serialize).not.toHaveBeenCalled();
  });

  it('for a placeholder restored with none is none', () => {
    expect(paneHistory({ serializer: serializer('Could not start zsh'), keptScrollback: null })).toBeNull();
  });
});
