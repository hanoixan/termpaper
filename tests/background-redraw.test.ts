/**
 * The terminals are drawn again once the window's background shows or goes: a frame drawn before (its renderer
 * turned see-through as Settings changed) stayed opaque on WebKitGTK's screen, the page showing only round the
 * terminal, until the program wrote again (the WSL hand check of update-restore, 20261128-132709Z).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

import { setBackgroundPageShown, setRedrawTerminals, terminalsRedrawnOverBackground } from '../src/settings';

const frame = () => new Promise((r) => requestAnimationFrame(r));

describe('the terminals over the background', () => {
  afterEach(() => setBackgroundPageShown(false));

  it('are drawn again in the next frame once the page shows, and once it goes, once for changes together', async () => {
    const redraw = vi.fn();
    setRedrawTerminals(redraw);
    await frame();
    redraw.mockClear();
    setBackgroundPageShown(true);
    expect(terminalsRedrawnOverBackground()).toBe(false);
    expect(redraw).not.toHaveBeenCalled();
    await frame();
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(terminalsRedrawnOverBackground()).toBe(true);
    setBackgroundPageShown(false);
    setBackgroundPageShown(true);
    await frame();
    expect(redraw).toHaveBeenCalledTimes(2);
    // Nothing changed: nothing drawn.
    setBackgroundPageShown(true);
    await frame();
    expect(redraw).toHaveBeenCalledTimes(2);
  });
});
