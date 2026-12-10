import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({ muted: true, playingAudio: false })) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));

/** A test pane in which the sound page never appears: no live canvas, no line feed frame. */
const pane = {
  send: vi.fn(async () => {}),
  feed: vi.fn(async () => {}),
  settle: vi.fn(async () => {}),
  canvas: { handler: { host: { liveRecords: () => [] } } },
  terminal: { element: Object.assign(document.createElement('div'), { innerHTML: '<div class="xterm-screen"></div>' }) },
  dispose: vi.fn(),
};
vi.mock('../../src/canvas/self-test/pane', () => ({ KEY: 'AbCdEf', makeTestPane: vi.fn(async () => pane) }));

describe('the sound scenes\' pages', () => {
  it.each(['canvas page', 'line feed content'] as const)('dispose their pane when the %s cannot be set up', async (kind) => {
    const { openSoundPage } = await import('../../src/canvas/self-test/audio');
    pane.dispose.mockClear();
    await expect(openSoundPage(kind, {} as never)).rejects.toThrow(/no live canvas|no line feed content/);
    expect(pane.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('the page scenes\' frame-error count', () => {
  it('counts frame-error replies and skips any reply it cannot decode, rather than throwing', async () => {
    const { frameErrors } = await import('../../src/canvas/self-test/pages');
    const replies = [
      'x;k=1;v=1:' + btoa(JSON.stringify({ name: '@frame-error', data: { name: 'SecurityError', message: 'tainted' } })),
      'x;k=1;v=1:not base64!',
      'x;k=1;v=1',
      'x;k=1;v=1:' + btoa(JSON.stringify({ name: 'score', data: 1 })),
    ];
    expect(frameErrors({ replies } as never)).toHaveLength(1);
  });
});
