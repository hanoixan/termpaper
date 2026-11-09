// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ACTIVITY_IDLE_OPACITY, activityOpacity } from '../src/activity';

describe('the activity glyph\'s fade', () => {
  it('is of its opacity, from full to the idle level over 30 s', () => {
    expect(activityOpacity(0)).toEqual({ opacity: 1, fading: true });
    expect(activityOpacity(15000).opacity).toBeCloseTo((1 + ACTIVITY_IDLE_OPACITY) / 2, 1);
    expect(activityOpacity(29999).fading).toBe(true);
    expect(activityOpacity(30000)).toEqual({ opacity: ACTIVITY_IDLE_OPACITY, fading: false });
    expect(activityOpacity(45000)).toEqual({ opacity: ACTIVITY_IDLE_OPACITY, fading: false });
    // Never brighter than full, never dimmer than idle, and down all the way.
    let last = 1;
    for (let ms = 0; ms <= 30000; ms += 250) {
      const { opacity } = activityOpacity(ms);
      expect(opacity).toBeLessThanOrEqual(last);
      last = opacity;
    }
  });
});
