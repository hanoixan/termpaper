import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { DIVIDER_PX } from '../src/split-view-layout';

const style = (file: string) => readFileSync(resolve(__dirname, '../src/styles', file), 'utf8');

describe('a divider', () => {
  it('is as thick in the CSS as the layout counts it', () => {
    const width = style('tokens.css').match(/--tp-divider-width:\s*(\d+)px;/);
    expect(width, 'the --tp-divider-width token').not.toBeNull();
    expect(Number(width![1])).toBe(DIVIDER_PX);
    expect(style('panes.css')).toMatch(/\.split-divider\s*\{\s*flex:\s*0 0 var\(--tp-divider-width\);/);
  });
});
