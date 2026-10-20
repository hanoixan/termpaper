import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { pageEvents, withConfig } from '../../src/canvas/self-test/examples';

describe("the examples' scenes (spec 7.3)", () => {
  it('send a page as the programs do: window.CONFIG first, compact, keys in order', () => {
    expect(withConfig('<p>', { probe: true, loop: false })).toBe('<script>window.CONFIG={"probe":true,"loop":false};</script>\n<p>');
    expect(withConfig('<p>', { height: 3, style: 'block', cell: [11, 21] }))
      .toBe('<script>window.CONFIG={"height":3,"style":"block","cell":[11,21]};</script>\n<p>');
  });

  it('read the events the pages sent the program', () => {
    const x = (name: string, data: unknown) => `x;k=1;v=1:${btoa(JSON.stringify({ name, data }))}`;
    const replies = [x('size', { width: 3 }), 'hr;k=1;y', x('drawn', {}), 'x;k=1;v=1:bm90IGpzb24=', x('size', { width: 4 })];
    expect(pageEvents({ replies }, 'size')).toEqual([{ width: 3 }, { width: 4 }]);
  });
});
