import { describe, expect, it } from 'vitest';
import { afterText } from '../src/selection-cursor';

describe('afterText', () => {
  it('goes just past a row\'s text', () => {
    expect(afterText('ls -la', 80)).toBe(6);
    expect(afterText('', 80)).toBe(0);
  });

  it('stays on the row when its text fills it', () => {
    // A full row used to put the cursor one cell past the last column (End, Left from the next row's start).
    expect(afterText('x'.repeat(80), 80)).toBe(79);
  });
});
