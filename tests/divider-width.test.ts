import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { DIVIDER_PX } from '../src/split-view';

describe('a divider', () => {
  it('is as thick in the CSS as the layout counts it', () => {
    const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
    const rule = html.match(/\.split-divider\s*\{[^}]*flex:\s*0 0 (\d+)px/);
    expect(rule, 'a .split-divider rule with a fixed flex basis').not.toBeNull();
    expect(Number(rule![1])).toBe(DIVIDER_PX);
  });
});
