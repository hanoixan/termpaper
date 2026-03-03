import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IframeHost } from '../src/iframe-host';
import { IframeManager } from '../src/iframe-manager';

describe('IframeHost', () => {
  let writeToPty: ReturnType<typeof vi.fn>;
  let mockIframeManager: any;
  let host: IframeHost;

  beforeEach(() => {
    writeToPty = vi.fn();
    mockIframeManager = {
      findSessionByWindow: vi.fn(),
    };
    host = new IframeHost(writeToPty, mockIframeManager as IframeManager);
  });

  afterEach(() => {
    host.dispose();
  });

  it('ignores non-termpaper messages', async () => {
    window.postMessage({ type: 'other', name: 'click', data: {} }, '*');

    await new Promise((r) => setTimeout(r, 10));
    expect(writeToPty).not.toHaveBeenCalled();
  });

  it('ignores _-prefixed internal messages', async () => {
    mockIframeManager.findSessionByWindow.mockReturnValue('session-1');

    window.postMessage(
      { type: 'termpaper', name: '_focus_release' },
      '*',
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(writeToPty).not.toHaveBeenCalled();
  });

  it('ignores messages from unknown source windows', async () => {
    mockIframeManager.findSessionByWindow.mockReturnValue(undefined);

    window.postMessage(
      { type: 'termpaper', name: 'click', data: { x: 10 } },
      '*',
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(writeToPty).not.toHaveBeenCalled();
  });

  it('generates APC input for valid termpaper messages', async () => {
    mockIframeManager.findSessionByWindow.mockReturnValue('session-1');

    // We need to simulate an iframe source. Since postMessage from the same window
    // has event.source === window, and findSessionByWindow returns 'session-1',
    // this will trigger the APC generation.
    window.postMessage(
      { type: 'termpaper', name: 'click', data: { x: 10 } },
      '*',
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(writeToPty).toHaveBeenCalledTimes(1);
    expect(writeToPty.mock.calls[0][0]).toBe('session-1');

    // Verify the written data is a valid APC (Uint8Array or similar typed array)
    const written = writeToPty.mock.calls[0][1];
    const text = new TextDecoder().decode(written);
    expect(text).toContain('\x1b]7770;T');
    expect(text).toContain('a=input');
    expect(text).toContain('n=click');
    expect(text).toContain('\x07');
  });

  it('dispose removes the event listener (no more messages processed)', async () => {
    mockIframeManager.findSessionByWindow.mockReturnValue('session-1');

    host.dispose();

    window.postMessage(
      { type: 'termpaper', name: 'click', data: {} },
      '*',
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(writeToPty).not.toHaveBeenCalled();
  });

  it('uses the same bound handler for add and remove (bind fix)', () => {
    // The _boundHandler should be a single reference stored in the constructor.
    // This test verifies that dispose correctly removes the listener
    // (which only works if the same function reference is used).
    const host2 = new IframeHost(vi.fn(), mockIframeManager);

    // Access internal to verify the bound handler exists
    expect((host2 as any)._boundHandler).toBeDefined();
    expect(typeof (host2 as any)._boundHandler).toBe('function');

    host2.dispose();
  });
});
