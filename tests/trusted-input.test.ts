/**
 * RFC 11.3, defense in depth: a press made by a script (an edge handle's
 * replay, or any other) never gives a page the keyboard or a press, through
 * the content shield or the canvas input router. Only the user's own do.
 */
import { describe, expect, it, vi } from 'vitest';
import { SegmentManager } from '../src/segment-manager';
import { CanvasRecord } from '../src/canvas/host';
import { InputRouter } from '../src/canvas/input';
import { TextureRegistry } from '../src/canvas/registry';
import { trustedInput } from '../src/trusted';
import { FakePage } from './canvas/fakes';
import { createMockTerminal, createRoot } from './protocol/mock-terminal';

describe('a press made by a script', () => {
  it('is not the user\'s', () => {
    expect(trustedInput(new MouseEvent('pointerdown'))).toBe(false);
  });

  it('on content without the keyboard (its shield): no keyboard and no click for the page, and nothing below hears it', () => {
    const term = createMockTerminal();
    const root = createRoot();
    const segments = new SegmentManager(root);
    segments.init(term);
    const focused = vi.fn();
    segments.onIframeFocused = focused;
    const frame = document.createElement('iframe');
    segments.insertIframe('1', frame, 2);
    const shield = frame.parentElement!.querySelector('[data-termpaper-shield]') as HTMLElement;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const below = vi.fn();
    root.querySelector('.xterm-screen')!.addEventListener('pointerdown', below);
    const e = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 6 });
    shield.dispatchEvent(e);
    expect(focused).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(shield.style.display).not.toBe('none');
    expect(below).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
    root.remove();
  });

  it('on an interactive canvas cell: not delivered to the page, and not xterm\'s either', () => {
    const screen = document.createElement('div');
    document.body.appendChild(screen);
    const terminal = {
      rows: 24, cols: 80, buffer: { active: { viewportY: 0 } },
      cellAt: (x: number, y: number) => ({ line: Math.floor(y / 20), col: Math.floor(x / 10), x: x % 10, y: y % 20, width: 10, height: 20 }),
      getCellBinding: () => [1, 0, 0] as [number, number, number],
      focus: vi.fn(),
    };
    const registry = new TextureRegistry<CanvasRecord>();
    const posted: unknown[] = [];
    const host = { post: (_r: CanvasRecord, m: unknown) => posted.push(m), focus: vi.fn((): HTMLElement | null => null) };
    const router = new InputRouter(terminal, screen, registry, host);
    const record = new CanvasRecord(1, 40, 40, new FakePage('', 40, 40));
    registry.define(1, 1, { canvas: record, rows: 2, cols: 4, interactive: true });
    const e = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, buttons: 1 });
    Object.assign(e, { pointerId: 1, pointerType: 'mouse' });
    screen.dispatchEvent(e);
    expect(posted.filter((m) => (m as { data?: { type?: string } }).data?.type === 'pointerdown')).toEqual([]);
    expect(host.focus).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
    router.dispose();
    screen.remove();
  });
});
