// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { frameVerdict } from '../../src/canvas/self-test/probe';

describe('probeFrameTransport verdict', () => {
  it('passes only when bitmap frames, the path canvas pages use, arrive at display rate with the drawn pixel', () => {
    expect(frameVerdict({ fps: 60, pixel: [100, 200, 40, 255] }).passed).toBe(true);
    expect(frameVerdict({ fps: 30, pixel: [100, 200, 40, 255] }).passed).toBe(false);
    expect(frameVerdict({ fps: 60, pixel: [0, 0, 0, 0] }).passed).toBe(false);
  });

  it('fails, with the error, when the measurement threw', () => {
    const r = frameVerdict({ fps: 0, pixel: [0, 0, 0, 0], error: 'Error: renderer gone' });
    expect(r.passed).toBe(false);
    expect(r.detail).toContain('renderer gone');
  });

  it('measures no transferred canvas, so it cannot pass on a path production does not use', () => {
    expect(frameVerdict({ fps: 60, pixel: [100, 200, 40, 255] }).detail).not.toMatch(/transfer/);
  });
});
