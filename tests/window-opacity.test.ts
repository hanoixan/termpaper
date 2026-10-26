import { describe, it, expect, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { setWindowOpacitySupported, updateSetting } from '../src/settings';

/** The last opacity sent. */
const sent = () => invoke.mock.calls.filter(([cmd]) => cmd === 'set_window_opacity').map(([, args]) => args).pop();

describe('Window opacity', () => {
  it('is applied where Settings offers it', () => {
    updateSetting('windowOpacity', 40);
    expect(sent()).toEqual({ opacity: 0.4 });
  });

  it('is 1 where Settings does not offer it: a stored value never dims a window it cannot change', () => {
    setWindowOpacitySupported(false);
    updateSetting('windowOpacity', 40);
    expect(sent()).toEqual({ opacity: 1 });
    // Offered again (a compositor came back on another start): the stored value returns.
    setWindowOpacitySupported(true);
    updateSetting('fontSize', 15);
    expect(sent()).toEqual({ opacity: 0.4 });
  });
});
