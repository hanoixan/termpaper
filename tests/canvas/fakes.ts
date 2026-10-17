import { vi } from 'vitest';
import type { PageFactory, PageHandle } from '../../src/canvas/host';

/** A canvas page without a browser: its window is a real (empty) iframe window, for message routing. */
export class FakePage implements PageHandle {
  readonly window: Window;
  source: TexImageSource | null = null;
  readonly posted: unknown[] = [];
  destroyed = false;

  constructor(readonly html: string, readonly width: number, readonly height: number) {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    this.window = frame.contentWindow!;
  }

  post(message: unknown): void {
    this.posted.push(message);
  }

  frame(data: unknown): void {
    this.source = (data ?? { placeholder: this.html }) as TexImageSource;
  }

  snapshot = vi.fn(() => Promise.resolve({ still: this.html } as unknown as TexImageSource));

  destroy(): void {
    this.destroyed = true;
  }
}

export function fakeFactory(): { factory: PageFactory; pages: FakePage[] } {
  const pages: FakePage[] = [];
  const factory: PageFactory = (html, width, height) => {
    const page = new FakePage(html, width, height);
    pages.push(page);
    return page;
  };
  return { factory, pages };
}

/** A message from a page, as the runtime posts it. */
export function fromPage(page: FakePage, name: string, data?: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name, data }, source: page.window }));
}

export const tick = () => new Promise((r) => setTimeout(r, 0));
