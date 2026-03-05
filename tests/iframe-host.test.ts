import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IframeHost } from '../src/iframe-host';
import { IframeManager } from '../src/iframe-manager';

describe('IframeHost', () => {
  let sendToInputChannel: ReturnType<typeof vi.fn>;
  let mockIframeManager: any;
  let host: IframeHost;

  beforeEach(() => {
    sendToInputChannel = vi.fn().mockResolvedValue(undefined);
    mockIframeManager = {
      findSessionByWindow: vi.fn(),
    };
    host = new IframeHost(sendToInputChannel, mockIframeManager as IframeManager);
  });

  afterEach(() => {
    host.dispose();
  });

  it('ignores non-termpaper messages', async () => {
    window.postMessage({ type: 'other', name: 'click', data: {} }, '*');

    await new Promise((r) => setTimeout(r, 10));
    expect(sendToInputChannel).not.toHaveBeenCalled();
  });

  it('ignores _-prefixed internal messages', async () => {
    mockIframeManager.findSessionByWindow.mockReturnValue({ sessionId: 'session-1', clientId: 'abc123' });

    window.postMessage(
      { type: 'termpaper', name: '_focus_release' },
      '*',
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(sendToInputChannel).not.toHaveBeenCalled();
  });

  it('ignores messages from unknown source windows', async () => {
    mockIframeManager.findSessionByWindow.mockReturnValue(undefined);

    window.postMessage(
      { type: 'termpaper', name: 'click', data: { x: 10 } },
      '*',
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(sendToInputChannel).not.toHaveBeenCalled();
  });

  it('sends input message via TCP input channel for valid termpaper messages', async () => {
    mockIframeManager.findSessionByWindow.mockReturnValue({ sessionId: 'session-1', clientId: 'abc123' });

    window.postMessage(
      { type: 'termpaper', name: 'click', data: { x: 10 } },
      '*',
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(sendToInputChannel).toHaveBeenCalledTimes(1);
    expect(sendToInputChannel.mock.calls[0][0]).toBe('session-1');
    expect(sendToInputChannel.mock.calls[0][1]).toBe('abc123');

    // Verify the written data uses TCP format (T-prefixed, newline-delimited)
    const written = sendToInputChannel.mock.calls[0][2];
    expect(written).toHaveProperty('byteLength');
    const text = new TextDecoder().decode(written);
    expect(text).toMatch(/^T/);            // starts with T
    expect(text).toContain('a=input');
    expect(text).toContain('n=click');
    expect(text).toMatch(/\n$/);            // ends with newline
    // Should NOT contain SOH or OSC delimiters
    expect(text).not.toContain('\x01');
    expect(text).not.toContain('\x1b');
  });

  it('dispose removes the event listener (no more messages processed)', async () => {
    mockIframeManager.findSessionByWindow.mockReturnValue({ sessionId: 'session-1', clientId: 'abc123' });

    host.dispose();

    window.postMessage(
      { type: 'termpaper', name: 'click', data: {} },
      '*',
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(sendToInputChannel).not.toHaveBeenCalled();
  });

  it('uses the same bound handler for add and remove (bind fix)', () => {
    const host2 = new IframeHost(vi.fn().mockResolvedValue(undefined), mockIframeManager);

    // Access internal to verify the bound handler exists
    expect((host2 as any)._boundHandler).toBeDefined();
    expect(typeof (host2 as any)._boundHandler).toBe('function');

    host2.dispose();
  });
});
