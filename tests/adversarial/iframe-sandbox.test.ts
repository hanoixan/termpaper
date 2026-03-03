import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IframeManager } from '../../src/iframe-manager';
import { SegmentManager } from '../../src/segment-manager';
import { IframeHost } from '../../src/iframe-host';

describe('iframe sandbox security', () => {
  let segmentManager: any;
  let manager: IframeManager;

  beforeEach(() => {
    segmentManager = {
      insertIframe: vi.fn(),
      removeIframe: vi.fn(),
      resizeIframe: vi.fn(),
      getRowHeight: vi.fn().mockReturnValue(17),
    };
    manager = new IframeManager(segmentManager, vi.fn());
  });

  it('CSP meta tag is present in every srcdoc', () => {
    manager.handleAction('s1', { a: 'set', h: '1' }, '<p>Test</p>');

    const iframe = (segmentManager.insertIframe as any).mock.calls[0][1] as HTMLIFrameElement;
    expect(iframe.srcdoc).toContain('Content-Security-Policy');
    expect(iframe.srcdoc).toContain("default-src 'none'");
    expect(iframe.srcdoc).toContain("script-src 'unsafe-inline'");
  });

  it('sandbox attribute is set to allow-scripts only', () => {
    manager.handleAction('s1', { a: 'set', h: '1' }, '<p>Test</p>');

    const iframe = (segmentManager.insertIframe as any).mock.calls[0][1] as HTMLIFrameElement;
    const sandbox = iframe.getAttribute('sandbox');
    expect(sandbox).toBe('allow-scripts');
  });

  it('sandbox does not include allow-same-origin', () => {
    manager.handleAction('s1', { a: 'set', h: '1' }, '<p>Test</p>');

    const iframe = (segmentManager.insertIframe as any).mock.calls[0][1] as HTMLIFrameElement;
    const sandbox = iframe.getAttribute('sandbox')!;
    expect(sandbox).not.toContain('allow-same-origin');
  });

  it('sandbox does not include allow-forms', () => {
    manager.handleAction('s1', { a: 'set', h: '1' }, '<p>Test</p>');

    const iframe = (segmentManager.insertIframe as any).mock.calls[0][1] as HTMLIFrameElement;
    const sandbox = iframe.getAttribute('sandbox')!;
    expect(sandbox).not.toContain('allow-forms');
  });
});

describe('postMessage filtering', () => {
  it('non-termpaper postMessage is ignored', async () => {
    const writeToPty = vi.fn();
    const mockManager = {
      findSessionByWindow: vi.fn().mockReturnValue('s1'),
    } as any;

    const host = new IframeHost(writeToPty, mockManager);

    window.postMessage({ type: 'other', name: 'click', data: {} }, '*');
    await new Promise((r) => setTimeout(r, 10));

    expect(writeToPty).not.toHaveBeenCalled();
    host.dispose();
  });

  it('postMessage with unknown source window is ignored', async () => {
    const writeToPty = vi.fn();
    const mockManager = {
      findSessionByWindow: vi.fn().mockReturnValue(undefined),
    } as any;

    const host = new IframeHost(writeToPty, mockManager);

    window.postMessage(
      { type: 'termpaper', name: 'click', data: {} },
      '*',
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(writeToPty).not.toHaveBeenCalled();
    host.dispose();
  });

  it('_-prefixed messages are not forwarded to PTY', async () => {
    const writeToPty = vi.fn();
    const mockManager = {
      findSessionByWindow: vi.fn().mockReturnValue('s1'),
    } as any;

    const host = new IframeHost(writeToPty, mockManager);

    window.postMessage(
      { type: 'termpaper', name: '_focus_release' },
      '*',
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(writeToPty).not.toHaveBeenCalled();
    host.dispose();
  });
});
