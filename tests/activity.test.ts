// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ACTIVITY_FALLBACK, activityColour, parseRgb } from '../src/activity';

const tokens = readFileSync(resolve(__dirname, '../src/styles/tokens.css'), 'utf8');
const token = (name: string) => parseRgb(tokens.match(new RegExp(`--tp-${name}:\\s*([^;]+);`))?.[1] ?? '');

describe('a tab\'s activity glyph', () => {
  it('has the palette\'s colours where the styles are not loaded', () => {
    expect(ACTIVITY_FALLBACK.bright).toEqual(token('activity-bright'));
    expect(ACTIVITY_FALLBACK.idle).toEqual(token('activity-idle'));
  });

  it('fades from bright to idle over 30 s, as it always did', () => {
    const old = (elapsed: number) => {
      const t = Math.min(elapsed / 30000, 1);
      return `rgb(${Math.round(255 - 128 * t)},${Math.round(255 - 128 * t)},${Math.round(127 + 23 * t)})`;
    };
    for (const ms of [0, 1, 999, 7500, 15000, 22222, 29999, 30000, 45000]) {
      expect(activityColour(ms, ACTIVITY_FALLBACK).colour).toBe(old(ms));
    }
    expect(activityColour(29999, ACTIVITY_FALLBACK).fading).toBe(true);
    expect(activityColour(30000, ACTIVITY_FALLBACK).fading).toBe(false);
  });
});
