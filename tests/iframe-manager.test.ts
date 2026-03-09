import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IframeManager } from '../src/iframe-manager';
import { SegmentManager } from '../src/segment-manager';

type MockSegmentManager = { [K in keyof SegmentManager]: ReturnType<typeof vi.fn> };

function createMockSegmentManager(): MockSegmentManager {
  return {
    onBackground: vi.fn(),
    onKill: vi.fn(),
    init: vi.fn(),
    getActiveContainer: vi.fn(),
    insertIframe: vi.fn(),
    removeIframe: vi.fn(),
    freezeIframe: vi.fn(),
    isDetached: vi.fn().mockReturnValue(false),
    focusTerminal: vi.fn(),
    getWindowSize: vi.fn().mockReturnValue({ widthPx: 800, heightPx: 600 }),
    getRowHeight: vi.fn().mockReturnValue(17),
    dispose: vi.fn(),
  };
}

describe('IframeManager', () => {
  let segmentManager: MockSegmentManager;
  let writeToPty: ReturnType<typeof vi.fn>;
  let sendToInputChannel: ReturnType<typeof vi.fn>;
  let manager: IframeManager;

  beforeEach(() => {
    segmentManager = createMockSegmentManager();
    writeToPty = vi.fn();
    sendToInputChannel = vi.fn().mockResolvedValue(undefined);
    manager = new IframeManager(
      segmentManager as unknown as SegmentManager,
      writeToPty,
      sendToInputChannel,
    );
  });

  describe('set action', () => {
    it('creates a new iframe on first set', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hello</p>');

      expect(segmentManager.insertIframe).toHaveBeenCalledWith(
        '0', // iframeId
        expect.any(HTMLIFrameElement),
        10, // default rows
      );
    });

    it('passes rows param to insertIframe', () => {
      manager.handleAction('session-1', { a: 'set', h: '1', r: '15' }, '<p>Hello</p>');

      expect(segmentManager.insertIframe).toHaveBeenCalledWith(
        '0',
        expect.any(HTMLIFrameElement),
        15,
      );
    });

    it('defaults to 10 rows when r param missing', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hello</p>');

      expect(segmentManager.insertIframe).toHaveBeenCalledWith(
        '0',
        expect.any(HTMLIFrameElement),
        10,
      );
    });

    it('iframe has sandbox=allow-scripts', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hello</p>');

      const iframe = (segmentManager.insertIframe as any).mock.calls[0][1] as HTMLIFrameElement;
      expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    });

    it('iframe srcdoc contains CSP meta tag', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hello</p>');

      const iframe = (segmentManager.insertIframe as any).mock.calls[0][1] as HTMLIFrameElement;
      expect(iframe.srcdoc).toContain('Content-Security-Policy');
    });

    it('iframe srcdoc contains termpaper runtime', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hello</p>');

      const iframe = (segmentManager.insertIframe as any).mock.calls[0][1] as HTMLIFrameElement;
      expect(iframe.srcdoc).toContain('window.termpaper');
    });

    it('iframe srcdoc contains user HTML in body', () => {
      manager.handleAction(
        'session-1',
        { a: 'set', h: '1' },
        '<p>Hello</p>',
      );

      const iframe = (segmentManager.insertIframe as any).mock.calls[0][1] as HTMLIFrameElement;
      expect(iframe.srcdoc).toContain('<body><p>Hello</p></body>');
    });

    it('second set freezes old iframe and creates new one', () => {
      manager.handleAction(
        'session-1',
        { a: 'set', h: '1' },
        '<p>First</p>',
      );
      manager.handleAction(
        'session-1',
        { a: 'set', h: '2' },
        '<p>Second</p>',
      );

      // Old iframe frozen, then new one inserted
      expect(segmentManager.freezeIframe).toHaveBeenCalledWith('0');
      expect(segmentManager.insertIframe).toHaveBeenCalledTimes(2);
    });

    it('three consecutive sets freeze two old iframes', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>1</p>');
      manager.handleAction('session-1', { a: 'set', h: '2' }, '<p>2</p>');
      manager.handleAction('session-1', { a: 'set', h: '3' }, '<p>3</p>');

      expect(segmentManager.insertIframe).toHaveBeenCalledTimes(3);
      expect(segmentManager.freezeIframe).toHaveBeenCalledTimes(2);
      expect(segmentManager.freezeIframe).toHaveBeenCalledWith('0');
      expect(segmentManager.freezeIframe).toHaveBeenCalledWith('1');
    });
  });

  describe('close action', () => {
    it('removes iframe via segment manager', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hi</p>');
      manager.handleAction('session-1', { a: 'close' }, null);

      expect(segmentManager.removeIframe).toHaveBeenCalledWith('0', false);
    });

    it('does nothing for unknown session', () => {
      manager.handleAction('unknown', { a: 'close' }, null);
      expect(segmentManager.removeIframe).not.toHaveBeenCalled();
    });

    it('close on no active iframe does nothing', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hi</p>');
      manager.handleAction('session-1', { a: 'close' }, null);
      // Second close — no active iframe
      manager.handleAction('session-1', { a: 'close' }, null);

      expect(segmentManager.removeIframe).toHaveBeenCalledWith('0', false);
      expect(segmentManager.removeIframe).toHaveBeenCalledTimes(1);
    });
  });

  describe('size action', () => {
    it('calls getWindowSize and sends response via TCP input channel', () => {
      // Need an active iframe so the size response can find the clientId
      manager.handleAction('session-1', { a: 'set', h: '1', cid: 'abc123' }, '<p>Hi</p>');
      sendToInputChannel.mockClear();

      manager.handleAction('session-1', { a: 'size', h: '5' }, null);

      expect(segmentManager.getWindowSize).toHaveBeenCalled();
      expect(sendToInputChannel).toHaveBeenCalled();
      expect(sendToInputChannel.mock.calls[0][0]).toBe('session-1');
      expect(sendToInputChannel.mock.calls[0][1]).toBe('abc123');

      const written = new TextDecoder().decode(sendToInputChannel.mock.calls[0][2]);
      expect(written).toContain('a=resp');
      expect(written).toContain('h=5');
      expect(written).toContain('s=ok');

      // TCP format: T<params>;<base64>\n
      expect(written).toMatch(/^T/);
      const semiIdx = written.indexOf(';', written.indexOf('T'));
      const b64 = written.slice(semiIdx + 1, written.indexOf('\n'));
      const payload = JSON.parse(atob(b64));
      expect(payload).toEqual({ widthPx: 800, heightPx: 600 });
    });

    it('does not send response without handle', () => {
      manager.handleAction('session-1', { a: 'size' }, null);

      // getWindowSize is still called but no response sent without handle
      expect(segmentManager.getWindowSize).toHaveBeenCalled();
      expect(sendToInputChannel).not.toHaveBeenCalled();
    });
  });

  describe('event action', () => {
    it('forwards event to iframe via postMessage', () => {
      const root = document.createElement('div');
      document.body.appendChild(root);

      const realSegmentManager = new SegmentManager(root);
      const mockTerminal = {
        options: { fontFamily: 'monospace', fontSize: 14 },
        cols: 80,
        rows: 24,
        write: vi.fn((_data: any, cb?: () => void) => { if (cb) cb(); }),
        focus: vi.fn(),
        scrollToBottom: vi.fn(),
        registerMarker: vi.fn().mockReturnValue({ line: 4, dispose: vi.fn() }),
        buffer: {
          active: { viewportY: 0, baseY: 0, cursorY: 23 },
        },
        parser: {
          registerCsiHandler: vi.fn(() => ({ dispose: vi.fn() })),
        },
        onScroll: vi.fn(() => ({ dispose: vi.fn() })),
        onRender: vi.fn(() => ({ dispose: vi.fn() })),
        _core: {
          _renderService: {
            dimensions: { css: { cell: { height: 17 } } },
          },
        },
      } as any;
      realSegmentManager.init(mockTerminal);

      // insertIframe needs .xterm-screen inside root
      const screen = document.createElement('div');
      screen.className = 'xterm-screen';
      realSegmentManager.getActiveContainer().appendChild(screen);

      const realManager = new IframeManager(realSegmentManager, writeToPty, sendToInputChannel);
      realManager.handleAction(
        'session-1',
        { a: 'set', h: '1', r: '5' },
        '<p>Hi</p>',
      );

      // event forwarding should not throw
      realManager.handleAction(
        'session-1',
        { a: 'event', n: 'update' },
        '{"value":42}',
      );
    });

    it('does not forward events to frozen iframes', () => {
      const root = document.createElement('div');
      document.body.appendChild(root);

      const realSegmentManager = new SegmentManager(root);
      const mockTerminal = {
        options: { fontFamily: 'monospace', fontSize: 14 },
        cols: 80,
        rows: 24,
        write: vi.fn((_data: any, cb?: () => void) => { if (cb) cb(); }),
        focus: vi.fn(),
        scrollToBottom: vi.fn(),
        registerMarker: vi.fn().mockReturnValue({ line: 4, dispose: vi.fn() }),
        buffer: {
          active: { viewportY: 0, baseY: 0, cursorY: 23 },
        },
        parser: {
          registerCsiHandler: vi.fn(() => ({ dispose: vi.fn() })),
        },
        onScroll: vi.fn(() => ({ dispose: vi.fn() })),
        onRender: vi.fn(() => ({ dispose: vi.fn() })),
        _core: {
          _renderService: {
            dimensions: { css: { cell: { height: 17 } } },
          },
        },
      } as any;
      realSegmentManager.init(mockTerminal);

      const screen = document.createElement('div');
      screen.className = 'xterm-screen';
      realSegmentManager.getActiveContainer().appendChild(screen);

      const realManager = new IframeManager(realSegmentManager, writeToPty, sendToInputChannel);

      // Set and close (freezes the iframe)
      realManager.handleAction('session-1', { a: 'set', h: '1', r: '5' }, '<p>Hi</p>');
      realManager.handleAction('session-1', { a: 'close' }, null);

      // Event forwarding should do nothing (no active iframe)
      realManager.handleAction(
        'session-1',
        { a: 'event', n: 'update' },
        '{"value":42}',
      );
      // No error thrown — event silently dropped
    });
  });

  describe('findSessionByWindow', () => {
    it('returns undefined for unknown window', () => {
      expect(manager.findSessionByWindow(window)).toBeUndefined();
    });

    it('does not match frozen iframes', () => {
      const root = document.createElement('div');
      document.body.appendChild(root);

      const realSegmentManager = new SegmentManager(root);
      const mockTerminal = {
        options: { fontFamily: 'monospace', fontSize: 14 },
        cols: 80,
        rows: 24,
        write: vi.fn((_data: any, cb?: () => void) => { if (cb) cb(); }),
        focus: vi.fn(),
        scrollToBottom: vi.fn(),
        registerMarker: vi.fn().mockReturnValue({ line: 4, dispose: vi.fn() }),
        buffer: {
          active: { viewportY: 0, baseY: 0, cursorY: 23 },
        },
        parser: {
          registerCsiHandler: vi.fn(() => ({ dispose: vi.fn() })),
        },
        onScroll: vi.fn(() => ({ dispose: vi.fn() })),
        onRender: vi.fn(() => ({ dispose: vi.fn() })),
        _core: {
          _renderService: {
            dimensions: { css: { cell: { height: 17 } } },
          },
        },
      } as any;
      realSegmentManager.init(mockTerminal);

      const screen = document.createElement('div');
      screen.className = 'xterm-screen';
      realSegmentManager.getActiveContainer().appendChild(screen);

      const realManager = new IframeManager(realSegmentManager, writeToPty, sendToInputChannel);
      realManager.handleAction('session-1', { a: 'set', h: '1', r: '5' }, '<p>Hi</p>');
      realManager.handleAction('session-1', { a: 'close' }, null);

      // After close, findSessionByWindow should not match the frozen iframe
      expect(realManager.findSessionByWindow(window)).toBeUndefined();
    });
  });

  describe('detach/kill callbacks', () => {
    it('onBackground writes Ctrl+C to PTY', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hi</p>');

      segmentManager.onBackground?.('0');

      expect(writeToPty).toHaveBeenCalled();
      const [sid, data] = writeToPty.mock.calls[0];
      expect(sid).toBe('session-1');
      expect(new TextDecoder().decode(data)).toBe('\x03');
    });

    it('onKill writes Ctrl+C to PTY and removes active mapping', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hi</p>');

      segmentManager.onKill?.('0');

      expect(writeToPty).toHaveBeenCalled();
      const [sid, data] = writeToPty.mock.calls[0];
      expect(sid).toBe('session-1');
      expect(new TextDecoder().decode(data)).toBe('\x03');

      // A subsequent close action should not call removeIframe
      manager.handleAction('session-1', { a: 'close' }, null);
      expect(segmentManager.removeIframe).not.toHaveBeenCalled();
    });

    it('OSC close skips remove for detached iframes', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hi</p>');

      // Simulate the iframe being detached
      (segmentManager.isDetached as ReturnType<typeof vi.fn>).mockReturnValue(true);

      manager.handleAction('session-1', { a: 'close' }, null);
      expect(segmentManager.removeIframe).not.toHaveBeenCalled();
    });

    it('OSC close removes non-detached iframes', () => {
      manager.handleAction('session-1', { a: 'set', h: '1' }, '<p>Hi</p>');

      (segmentManager.isDetached as ReturnType<typeof vi.fn>).mockReturnValue(false);

      manager.handleAction('session-1', { a: 'close' }, null);
      expect(segmentManager.removeIframe).toHaveBeenCalledWith('0', false);
    });
  });

  describe('dispose', () => {
    it('removes all iframes including replaced ones', () => {
      manager.handleAction('s1', { a: 'set', h: '1' }, '<p>1</p>');
      manager.handleAction('s1', { a: 'set', h: '2' }, '<p>2</p>'); // freezes '0'
      manager.handleAction('s2', { a: 'set', h: '3' }, '<p>3</p>');

      manager.dispose();

      // '0' frozen during second set; all three removed during dispose
      expect(segmentManager.freezeIframe).toHaveBeenCalledWith('0');
      expect(segmentManager.removeIframe).toHaveBeenCalledWith('0');
      expect(segmentManager.removeIframe).toHaveBeenCalledWith('1');
      expect(segmentManager.removeIframe).toHaveBeenCalledWith('2');
      expect(segmentManager.removeIframe).toHaveBeenCalledTimes(3);
    });
  });
});
